import ctypes, json, os, re, subprocess, sys, time, threading
import tkinter as tk
from tkinter import simpledialog, messagebox
from pathlib import Path

APP=Path(__file__).resolve().parent
CFG=APP/'settings.json'

def load():
    try: return json.loads(CFG.read_text(encoding='utf-8'))
    except: return {'limit_gb': None, 'interval': 1.0, 'widget': True}
def save(c): CFG.write_text(json.dumps(c,indent=2),encoding='utf-8')
C=load()

# Windows network counters: cumulative bytes since adapter/session start.
def counters():
    ps='Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,SentBytes | ConvertTo-Json -Compress'
    try:
        x=subprocess.check_output(['powershell','-NoProfile','-Command',ps],creationflags=0x08000000,text=True,timeout=3)
        d=json.loads(x)
        if isinstance(d,dict): d=[d]
        total=sum(int(a.get('ReceivedBytes',0))+int(a.get('SentBytes',0)) for a in d)
        return total
    except: return None

def wifi():
    try:
        s=subprocess.check_output(['netsh','wlan','show','interfaces'],creationflags=0x08000000,text=True,encoding='utf-8',errors='ignore',timeout=3)
        m=re.search(r'^\s*State\s*:\s*(.+)$',s,re.M|re.I); state=m.group(1).strip().lower() if m else ''
        m=re.search(r'^\s*SSID\s*:\s*(.+)$',s,re.M|re.I); ssid=m.group(1).strip() if m else ''
        return state=='connected',ssid
    except: return False,''

def gb(n): return n/1_000_000_000

class App:
    def __init__(self):
        self.root=tk.Tk(); self.root.withdraw(); self.root.title('Hotspot Usage Monitor')
        self.win=None; self.running=True; self.base=None; self.last=None; self.last_refresh=None; self.last_connected=False
        self.manual=False; self.create_menu(); self.refresh(); self.root.after(1000,self.tick)
    def create_menu(self):
        self.menu=tk.Menu(self.root,tearoff=0)
        self.menu.add_command(label='Refresh now',command=self.refresh)
        self.menu.add_command(label='Set usage limitâ€¦',command=self.set_limit)
        self.menu.add_command(label='Reset usage counter',command=self.reset)
        self.menu.add_separator(); self.menu.add_command(label='Show / hide widget',command=self.toggle)
        self.menu.add_command(label='Exit',command=self.quit)
        # hidden tray icon fallback: use a tiny top-level notification-style window as tray control
        self.tray=tk.Toplevel(self.root); self.tray.overrideredirect(True); self.tray.geometry('1x1+0+0'); self.tray.withdraw()
        self.tray.bind('<Button-3>',self.popup); self.root.bind_all('<Button-3>',self.popup)
    def popup(self,e): self.menu.tk_popup(e.x_root,e.y_root)
    def make_widget(self):
        if self.win and self.win.winfo_exists(): return
        w=tk.Toplevel(self.root); self.win=w; w.overrideredirect(True); w.attributes('-topmost',True); w.attributes('-toolwindow',True); w.geometry('285x42+700+50'); w.configure(bg='white')
        f=tk.Frame(w,bg='white',bd=1,relief='solid'); f.pack(fill='both',expand=True)
        self.label=tk.Label(f,text='',font=('Segoe UI',10),bg='white',fg='#111'); self.label.pack(side='left',padx=(12,4))
        self.time=tk.Label(f,text='',font=('Segoe UI',8),bg='white',fg='#777'); self.time.pack(side='left',padx=4)
        self.close=tk.Label(f,text='Ã—',font=('Segoe UI',14),bg='white',fg='#777',cursor='hand2'); self.close.pack(side='right',padx=(2,7)); self.close.bind('<Button-1>',lambda e:self.toggle())
        self._drag=[0,0]
        for x in (w,f,self.label,self.time):
            x.bind('<ButtonPress-1>',self.drag_start); x.bind('<B1-Motion>',self.drag)
    def drag_start(self,e): self._drag=[e.x_root-self.win.winfo_x(),e.y_root-self.win.winfo_y()]
    def drag(self,e): self.win.geometry(f'+{e.x_root-self._drag[0]}+{e.y_root-self._drag[1]}')
    def toggle(self):
        self.make_widget()
        if self.win.state()=='withdrawn': self.win.deiconify()
        else: self.win.withdraw()
    def set_limit(self):
        v=simpledialog.askstring('Usage limit','Limit in GB (blank = usage only):',initialvalue='' if C.get('limit_gb') is None else str(C['limit_gb']),parent=self.root)
        if v is None:return
        try: C['limit_gb']=None if not v.strip() else float(v); save(C); self.update_label()
        except: messagebox.showerror('Invalid limit','Enter a number in GB or leave blank.',parent=self.root)
    def reset(self): self.base=self.c; self.last=self.c; self.last_refresh=time.time(); self.update_label()
    def refresh(self):
        c=counters(); connected,ssid=wifi(); now=time.time()
        if c is not None:
            if self.base is None or (connected and not self.last_connected): self.base=c
            self.c=c; self.last=c; self.last_refresh=now
        self.last_connected=connected; self.connected=connected; self.ssid=ssid
        self.update_label()
    def update_label(self):
        if not self.win or not self.win.winfo_exists(): return
        if not getattr(self,'connected',False):
            self.label.config(text='Wi-Fi: disconnected'); self.time.config(text=self.fresh()); return
        used=max(0,(getattr(self,'last',0)-getattr(self,'base',0)))/1e9; lim=C.get('limit_gb')
        txt=f'Usage: {used:.2f} GB'
        if lim is not None: txt+=f'  |  Remaining: {max(0,lim-used):.2f} GB'
        self.label.config(text=txt); self.time.config(text=self.fresh())
    def fresh(self):
        if not self.last_refresh:return 'âŒšâ€”'
        s=int(max(0,time.time()-self.last_refresh)); return f'âŒš{s}s'
    def tick(self):
        if not self.running:return
        c=counters(); connected,ssid=wifi(); now=time.time()
        if c is not None:
            if self.base is None or (connected and not self.last_connected): self.base=c
            self.c=c; self.last=c; self.last_refresh=now
        self.connected=connected; self.ssid=ssid; self.last_connected=connected; self.update_label(); self.root.after(1000,self.tick)
    def quit(self): self.running=False; self.root.destroy()

if __name__=='__main__': App().root.mainloop()
