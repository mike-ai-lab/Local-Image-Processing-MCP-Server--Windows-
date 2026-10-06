import os,tempfile,subprocess,threading,json,uuid,time,shutil
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from email.parser import BytesParser
from email.policy import default
from urllib.parse import urlparse,parse_qs

ROOT=os.path.dirname(os.path.abspath(__file__))
FFMPEG=r'C:\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffmpeg.exe'
FFPROBE=r'C:\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffprobe.exe'
NO_WINDOW=getattr(subprocess,'CREATE_NO_WINDOW',0)
JOBS={}; LOCK=threading.Lock()
JOB_RETENTION=3600

def cleanup_job(job):
    for f in list(job.get('files', [])):
        p=f.get('path')
        if p and os.path.isfile(p):
            try: os.unlink(p)
            except: pass
    job['files']=[]

def cleanup_old_jobs():
    now=time.time()
    with LOCK:
        old=[jid for jid,j in JOBS.items() if j.get('state')=='done' and j.get('finished_at') and now-j['finished_at']>JOB_RETENTION]
    for jid in old:
        with LOCK: job=JOBS.pop(jid,None)
        if job: cleanup_job(job)

def duration(path):
    try:
        x=subprocess.run([FFPROBE,'-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',path],capture_output=True,text=True,timeout=30,creationflags=NO_WINDOW,startupinfo=hidden_startup())
        return float(x.stdout.strip()) if x.stdout.strip() else 0
    except Exception:
        return 0

def hidden_startup():
    si=subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow=0
    return si

def fmt_time(sec):
    if not sec or sec<0: return '--:--'
    sec=int(sec); h=sec//3600; m=(sec%3600)//60; s=sec%60
    return f'{h:02d}:{m:02d}:{s:02d}' if h else f'{m:02d}:{s:02d}'

def build_args(op,inp,out,v):
    val=lambda k,d='':v.get(k,d)
    if op=='volume':
        gain=val('volgain','10')
        fmt=val('volfmt','mp3')
        br=val('volbr','192k')
        # volume filter: gain in dB using volume= filter
        af=f'volume={gain}dB'
        # codec selection per format
        lossless={'wav','flac','aiff'}
        codec_map={'mp3':['libmp3lame','-b:a',br],'aac':['aac','-b:a',br],'m4a':['aac','-b:a',br],
                   'ogg':['libvorbis','-b:a',br],'opus':['libopus','-b:a',br],
                   'wma':['wmav2','-b:a',br],'wav':['pcm_s16le'],'flac':['flac'],'aiff':['pcm_s16le']}
        codec=codec_map.get(fmt,['libmp3lame','-b:a',br])
        return ['-i',inp,'-vn','-af',af,'-c:a']+codec+[out]
    if op=='trim': return ['-ss',val('start','00:00:00'),'-to',val('end','00:00:10'),'-i',inp,'-c','copy',out]
    if op=='compress': return ['-i',inp,'-c:v','libx264','-crf',val('crf','26'),'-preset','medium','-c:a','aac','-b:a',val('abr','192k'),out]
    if op=='resize':
        size=val('custom') if val('size')=='custom' else val('size','1280:720')
        return ['-i',inp,'-vf',f'scale={size}:force_original_aspect_ratio=decrease','-c:v','libx264','-crf','23','-c:a','aac',out]
    if op=='audio': return ['-i',inp,'-vn',out]
    if op=='gif': return ['-ss',val('gstart','00:00:00'),'-t',val('dur','5'),'-i',inp,'-vf',f"fps=12,scale={val('gw','640')}:-1:flags=lanczos",'-an',out]
    return ['-i',inp,'-c','copy',out]

def worker(job,files,v):
    total=len(files)
    with LOCK:
        job['state']='running'; job['started_at']=time.time(); job['message']='Starting FFmpeg...'
    for idx,item in enumerate(files):
        filename=item['filename']; data=item['data']
        inp=out=None; proc=None
        try:
            with LOCK:
                job['current']=idx+1; job['progress']=0; job['message']=f'Preparing file {idx+1} of {total}...'; job['speed']=''; job['eta']='--:--'; job['elapsed']='00:00'
            fd,inp=tempfile.mkstemp(suffix=os.path.splitext(filename)[1] or '.bin'); os.close(fd)
            with open(inp,'wb') as fh: fh.write(data)
            base=os.path.splitext(os.path.basename(filename))[0]
            op=v.get('op','convert')
            ext={'volume':v.get('volfmt','mp3'),'convert':v.get('fmt','mp4'),'compress':'mp4','trim':os.path.splitext(filename)[1].lstrip('.') or 'mp4','resize':'mp4','audio':v.get('afmt','mp3'),'gif':'gif'}.get(op,'mp4')
            out=os.path.join(tempfile.gettempdir(),base+'_ffmpeg_'+next(tempfile._get_candidate_names())+'.'+ext)
            dur=duration(inp)
            args=[FFMPEG,'-y','-hide_banner','-loglevel','error','-nostats','-progress','pipe:1']+build_args(op,inp,out,v)
            with LOCK:
                job['message']=f'Encoding file {idx+1} of {total}...'
                job['duration']=dur
                job['pid']=None
            proc=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1,creationflags=NO_WINDOW,startupinfo=hidden_startup())
            with LOCK: job['pid']=proc.pid
            last_time=0.0; last_tick=time.time(); start_tick=time.time(); speed=''
            while True:
                line=proc.stdout.readline()
                if not line:
                    break
                line=line.strip()
                now=time.time()
                with LOCK:
                    job['last_update']=now
                    job['elapsed']=fmt_time(now-start_tick)
                if line.startswith('out_time_ms='):
                    try: last_time=float(line.split('=',1)[1])/1000000
                    except: pass
                elif line.startswith('speed='):
                    speed=line.split('=',1)[1].strip()
                elif line.startswith('progress=end'):
                    last_time=dur if dur else last_time
                with LOCK:
                    pct=min(99,int((last_time/dur)*100)) if dur and last_time>=0 else job['progress']
                    eta=((dur-last_time)/float(speed[:-1])) if dur and last_time>0 and speed.endswith('x') and speed[:-1].replace('.','',1).isdigit() and float(speed[:-1])>0 else 0
                    job['progress']=max(0,min(99,pct)); job['elapsed']=fmt_time(now-start_tick); job['speed']=speed; job['eta']=fmt_time(eta); job['output_size']=os.path.getsize(out) if out and os.path.exists(out) else 0
                    job['message']=('Finalizing encoded file...' if job['progress']>=99 else f'Encoding file {idx+1} of {total}...')
            err=proc.stderr.read().strip(); rc=proc.wait()
            if rc or not out or not os.path.exists(out):
                raise RuntimeError((err[-4000:] if err else '') or f'FFmpeg exited with code {rc}.')
            final=(v.get('name','').strip() if total==1 else '') or base+'_ffmpeg.'+ext
            dest=os.path.join(tempfile.gettempdir(),job['id']+'_'+final); shutil.move(out,dest)
            with LOCK:
                job['files'].append({'name':final,'path':dest,'size':os.path.getsize(dest)})
                job['progress']=100; job['message']=f'Finished file {idx+1} of {total}.'; job['speed']=''; job['eta']='00:00'
        except Exception as e:
            with LOCK:
                job['errors'].append(filename+': '+str(e)); job['progress']=100; job['message']=f'Failed file {idx+1} of {total}.'
        finally:
            for x in (inp,out):
                if x:
                    try: os.unlink(x)
                    except: pass
            with LOCK: job['pid']=None
    with LOCK:
        job['state']='done'; job['current']=total; job['progress']=100; job['finished_at']=time.time(); job['message']=f'Finished {len(job["files"])} of {total} file(s).'

def form_data(h):
    ctype=h.headers.get('Content-Type','')
    if 'multipart/form-data' not in ctype: return {}
    raw=h.rfile.read(int(h.headers.get('Content-Length','0')))
    msg=BytesParser(policy=default).parsebytes(b'Content-Type: '+ctype.encode()+b'\r\nMIME-Version: 1.0\r\n\r\n'+raw)
    out={}
    for p in msg.iter_parts():
        name=p.get_param('name',header='content-disposition')
        if not name: continue
        fn=p.get_filename()
        if fn is not None:
            item={'filename':fn,'data':p.get_payload(decode=True) or b''}
            out.setdefault(name,[]).append(item)
        else: out[name]=p.get_payload(decode=True).decode('utf-8','replace')
    return out

class H(BaseHTTPRequestHandler):
    def log_message(self,*a): pass
    def sendb(self,c,b,ct='text/plain',heads=None):
        self.send_response(c); self.send_header('Content-Type',ct); self.send_header('Content-Length',str(len(b))); self.send_header('Cache-Control','no-store')
        for k,v in (heads or {}).items(): self.send_header(k,v)
        self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u=urlparse(self.path)
        if u.path=='/health': self.sendb(200,b'{"ok":true}','application/json'); return
        if u.path=='/':
            try: self.sendb(200,open(os.path.join(ROOT,'index.html'),'rb').read(),'text/html; charset=utf-8')
            except Exception as e: self.sendb(500,json.dumps({'error':str(e)}).encode(),'application/json')
            return
        if u.path=='/status':
            jid=parse_qs(u.query).get('id',[''])[0]
            with LOCK: j=JOBS.get(jid)
            if not j: self.sendb(404,json.dumps({'error':'Unknown job'}).encode(),'application/json'); return
            with LOCK:
                x={k:j.get(k) for k in ('state','progress','current','total','files','errors','message','speed','eta','elapsed','output_size','duration','last_update','pid','started_at','finished_at')}
            self.sendb(200,json.dumps(x).encode(),'application/json'); return
        if u.path=='/download':
            q=parse_qs(u.query); jid=q.get('id',[''])[0]
            try: i=int(q.get('i',['0'])[0])
            except: i=-1
            with LOCK: j=JOBS.get(jid)
            if not j or i<0 or i>=len(j['files']): self.sendb(404,json.dumps({'error':'Output file not found'}).encode(),'application/json'); return
            f=j['files'][i];
            try:
                data=open(f['path'],'rb').read(); self.sendb(200,data,'application/octet-stream',{'Content-Disposition':f'attachment; filename="{f["name"]}"'})
            except Exception as e: self.sendb(500,json.dumps({'error':str(e)}).encode(),'application/json')
            return
        self.sendb(404,b'Not found')
    def do_POST(self):
        if urlparse(self.path).path!=' /process'.strip(): self.sendb(404,b'Not found'); return
        try:
            f=form_data(self); files=f.get('file',[]); files=files if isinstance(files,list) else [files]
            if not files: raise RuntimeError('No file selected.')
            v={k:x for k,x in f.items() if k!='file'}; jid=uuid.uuid4().hex[:12]
            job={'id':jid,'state':'queued','progress':0,'current':0,'total':len(files),'files':[],'errors':[],'message':'Queued...','speed':'','eta':'--:--','elapsed':'00:00','output_size':0,'duration':0,'last_update':time.time(),'pid':None,'started_at':None,'finished_at':None}
            with LOCK: JOBS[jid]=job
            threading.Thread(target=worker,args=(job,files,v),daemon=True).start(); self.sendb(200,json.dumps({'id':jid,'total':len(files)}).encode(),'application/json')
        except Exception as e: self.sendb(500,json.dumps({'error':str(e)}).encode(),'application/json')

if __name__=='__main__':
    print('FFmpeg Studio running on http://127.0.0.1:8765')
    ThreadingHTTPServer(('127.0.0.1',8765),H).serve_forever()



