"""
PhoneTextRelay — System Tray Manager + Companion Widget
- Launches server.py as a subprocess
- Tray icon: speech-bubble shape, color = state
  blue  = running + connected
  grey  = running, no clients
  dark  = stopped
- Widget: borderless always-on-top Tkinter window
"""

import sys, os, subprocess, threading, time, socket, json, webbrowser, urllib.request, urllib.parse
import asyncio, queue as _queue_mod
import tkinter as tk
import tkinter.ttk as ttk
import traceback
from pathlib import Path
from PIL import Image, ImageDraw

# ── Debug log ────────────────────────────────────────────────────────────────
LOG_FILE = Path(__file__).parent / "tray_debug.log"
def _log(msg: str):
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:
        pass

_log("=" * 50)
_log("tray.py starting")

try:
    import pystray
except ImportError:
    subprocess.run([sys.executable, "-m", "pip", "install", "pystray", "--quiet"])
    import pystray

# ── Paths ────────────────────────────────────────────────────────────────────
ROOT   = Path(__file__).parent
PY     = sys.executable
SERVER = ROOT / "server.py"
URL    = "http://localhost:8764/"
WS_PORT  = 8765
HTTP_PORT = 8764

# ── State ────────────────────────────────────────────────────────────────────
_proc: subprocess.Popen | None = None
_lock = threading.Lock()
_widget_win: tk.Tk | None = None
_tray_icon: pystray.Icon | None = None

# Live data pushed from WS polling
_state = {"status": "stopped", "clients": 0, "text": "", "files": 0}

# ── Icon drawing ─────────────────────────────────────────────────────────────
# Speech-bubble shape drawn with PIL

COLORS = {
    "connected":  "#f97316",   # orange
    "running":    "#64748b",   # slate-grey
    "stopped":    "#1e1e2e",   # near-black
}
OUTLINE = {
    "connected":  "#fdba74",
    "running":    "#94a3b8",
    "stopped":    "#44475a",
}

def make_icon(status: str) -> Image.Image:
    size = 64
    img  = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d    = ImageDraw.Draw(img)
    fill = COLORS.get(status, COLORS["stopped"])
    out  = OUTLINE.get(status, OUTLINE["stopped"])

    # Rounded rectangle body
    d.rounded_rectangle([4, 4, 56, 46], radius=10, fill=fill, outline=out, width=2)
    # Tail (triangle bottom-left)
    d.polygon([(10, 44), (4, 58), (22, 44)], fill=fill)
    d.polygon([(10, 44), (4, 60), (22, 44)], outline=out)

    # Three dots (message lines)
    dot_col = "#ffffff" if status != "stopped" else "#44475a"
    for i, x in enumerate([16, 28, 40]):
        y = 18 + i * 0  # same row
    # draw two lines instead
    line_col = "#ffffffaa" if status != "stopped" else "#55557a"
    d.rounded_rectangle([14, 18, 46, 22], radius=2, fill=line_col)
    d.rounded_rectangle([14, 28, 38, 32], radius=2, fill=line_col)

    return img

# ── Process control ──────────────────────────────────────────────────────────

def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False

def start_server():
    global _proc
    with _lock:
        if _proc and _proc.poll() is None:
            return  # already running
        _proc = subprocess.Popen(
            [PY, str(SERVER)],
            cwd=str(ROOT),
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    _state["status"] = "running"
    _refresh_tray()

def stop_server():
    global _proc
    with _lock:
        if _proc:
            _proc.terminate()
            try: _proc.wait(timeout=3)
            except: _proc.kill()
            _proc = None
    _state.update({"status": "stopped", "clients": 0})
    _refresh_tray()

def restart_server():
    stop_server()
    time.sleep(0.8)
    start_server()

def restart_tray():
    """Spawn a fresh tray.py process then exit this one cleanly."""
    _log("Restarting tray — spawning new process")
    import sys
    stop_server()
    time.sleep(0.3)
    subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve())],
        cwd=str(ROOT),
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    time.sleep(0.5)
    # Kill self — brutal but guaranteed clean
    import os, signal
    os.kill(os.getpid(), signal.SIGTERM)

def server_running() -> bool:
    with _lock:
        return _proc is not None and _proc.poll() is None

# ── Tray icon ────────────────────────────────────────────────────────────────

def _refresh_tray():
    global _tray_icon
    if _tray_icon is None:
        return
    status = _state["status"]
    _tray_icon.icon  = make_icon(status)
    label = {"connected": "● Connected", "running": "○ No clients", "stopped": "✕ Stopped"}
    tip   = f"PhoneTextRelay — {label.get(status, status)}"
    if status != "stopped":
        tip += f"  |  {_state['files']} file(s)"
    _tray_icon.title = tip
    _tray_icon.update_menu()

def _build_menu():
    status = _state["status"]
    running = status != "stopped"
    return pystray.Menu(
        pystray.MenuItem("PhoneTextRelay", None, enabled=False),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(
            f"{'● Connected' if status=='connected' else '○ Running' if running else '✕ Stopped'}",
            None, enabled=False
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Open in Browser",   lambda: webbrowser.open(URL)),
        pystray.MenuItem("Open Widget",        lambda: _open_widget()),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Start",    lambda: threading.Thread(target=start_server,   daemon=True).start(), enabled=not running),
        pystray.MenuItem("Restart",  lambda: threading.Thread(target=restart_tray,   daemon=True).start()),
        pystray.MenuItem("Stop",     lambda: threading.Thread(target=stop_server,    daemon=True).start(), enabled=running),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Exit",     _exit_all),
    )

def _exit_all(icon=None, item=None):
    stop_server()
    if _widget_win:
        try: _widget_win.destroy()
        except: pass
    if _tray_icon:
        _tray_icon.stop()

# ── Status polling ────────────────────────────────────────────────────────────

def _poll_loop():
    """Poll HTTP port to detect server state."""
    while True:
        time.sleep(3)
        if not server_running():
            if _state["status"] != "stopped":
                _state.update({"status": "stopped", "clients": 0})
                _refresh_tray()
                _widget_refresh()
            continue

        alive = _port_open(HTTP_PORT)
        if not alive:
            continue

        # Fetch file count
        try:
            with urllib.request.urlopen(URL, timeout=1) as r:
                pass  # just check it's up
        except Exception:
            pass

        # Determine connected status via client count from WS broadcast
        # We can't easily count from outside; use a simple heuristic:
        # if port is open and proc alive → running; widget will show WS state
        prev = _state["status"]
        new  = "running" if _state["clients"] == 0 else "connected"
        # Don't downgrade "connected" unless we know clients dropped
        if prev == "stopped":
            new = "running"
            _state["status"] = new
            _refresh_tray()
        elif new != prev:
            _state["status"] = new
            _refresh_tray()
        _widget_refresh()

# ── Companion Widget ─────────────────────────────────────────────────────────

_widget_ws_obj = None  # live websocket-client object for sending

class Widget:
    """Borderless always-on-top companion window."""

    C = {
        "bg":        "#1a1a1a",
        "surface":   "#242424",
        "border":    "#fb8b25",
        "accent":    "#fb8b25",
        "accent_dk": "#c2540a",
        "text":      "#f7f7f7",
        "muted":     "#9a9a9a",
        "connected": "#fb8b25",
        "running":   "#6b7280",
        "stopped":   "#ef4444",
        "drag_bg":   "#2a2a2a",
    }
    W, H = 330, 240

    def __init__(self):
        _log("Widget.__init__ start")
        self.root = tk.Toplevel()
        _log("Toplevel created")
        self.root.title("PhoneTextRelay")
        self.root.geometry(f"{self.W}x{self.H}+80+80")
        self.root.resizable(False, False)
        self.root.overrideredirect(True)
        self.root.wm_attributes("-topmost", True)
        self.root.wm_attributes("-alpha", 0.97)
        self.root.configure(bg=self.C["bg"])
        _log("Toplevel configured")

        self._drag_x = 0
        self._drag_y = 0
        self._files_popup: tk.Toplevel | None = None
        self._files_data: list = []
        self._ws_obj = None
        self._send_timer = None
        self._dictating = False
        self._dictation_engine: DictationEngine | None = None
        self._engine_gen = 0   # incremented each start; stale callbacks check this
        self._interim_text = ""
        self._committed_base = ""
        self._interim_after = None
        self._viz_after = None  # visualizer animation handle
        self._viz_level = 0.0   # current audio level 0.0-1.0
        self._viz_peaks = [0.0] * 5  # per-bar peak hold

        _log("calling _build_ui")
        self._build_ui()
        _log("_build_ui done")
        self._start_ws()
        self.root.after(2000, self._tick)
        _log("Widget.__init__ complete")

    # ── UI construction ───────────────────────────────────────────────────────

    def _build_ui(self):
        C = self.C

        # Rounded outer border — use a Canvas to draw a rounded rect background
        self.root.configure(bg=C["bg"])
        outer = tk.Frame(self.root, bg=C["border"], padx=1, pady=1)
        outer.pack(fill="both", expand=True)
        inner = tk.Frame(outer, bg=C["bg"])
        inner.pack(fill="both", expand=True)

        # ── Title bar (drag zone 1) ───────────────────────────────────────────
        bar = tk.Frame(inner, bg=C["surface"], height=36)
        bar.pack(fill="x")
        bar.pack_propagate(False)
        self._bind_drag(bar)

        drag1 = tk.Label(bar, text="⋮⋮", bg=C["surface"], fg=C["muted"],
                         font=("Segoe UI", 10), cursor="fleur", padx=6)
        drag1.pack(side="left")
        self._bind_drag(drag1)

        tk.Label(bar, text="💬", bg=C["surface"], fg=C["accent"],
                 font=("Segoe UI", 10)).pack(side="left", padx=(0, 4))
        tk.Label(bar, text="Text Relay", bg=C["surface"], fg=C["text"],
                 font=("Segoe UI", 9, "bold")).pack(side="left")

        # Pill lives in the bar but only shows dictation state; connection state goes to footer
        self._pill = tk.Label(bar, text="", bg=C["surface"],
                              fg=C["accent"], font=("Segoe UI", 8), padx=4)
        self._pill.pack(side="left", padx=2)

        close_btn = tk.Label(bar, text="✕", bg=C["surface"], fg=C["muted"],
                             font=("Segoe UI", 9), cursor="hand2", padx=10)
        close_btn.pack(side="right")
        close_btn.bind("<Button-1>", lambda e: (self._stop_dictation(), self.root.withdraw()))
        close_btn.bind("<Enter>",    lambda e: close_btn.config(fg="#ef4444"))
        close_btn.bind("<Leave>",    lambda e: close_btn.config(fg=C["muted"]))

        # Mic / visualizer button — canvas that shows bars when recording
        VIZ_W, VIZ_H = 44, 22
        self._viz_canvas = tk.Canvas(bar, width=VIZ_W, height=VIZ_H,
                                     bg=C["surface"], highlightthickness=0,
                                     cursor="hand2")
        self._viz_canvas.pack(side="right", padx=(0, 4))
        self._viz_canvas.bind("<Button-1>", self._toggle_mic)
        self._viz_canvas.bind("<Enter>",    lambda e: self._draw_viz(hover=True))
        self._viz_canvas.bind("<Leave>",    lambda e: self._draw_viz(hover=False))
        self._draw_viz()  # initial idle state

        # ── Footer bar (drag zone 2) — MUST be packed before body (expand) ────
        footer = tk.Frame(inner, bg=C["surface"], height=36)
        footer.pack(fill="x", side="bottom")
        footer.pack_propagate(False)
        self._bind_drag(footer)

        drag2 = tk.Label(footer, text="⋮⋮", bg=C["surface"], fg=C["muted"],
                         font=("Segoe UI", 10), cursor="fleur", padx=6)
        drag2.pack(side="left")
        self._bind_drag(drag2)

        # Connection status (footer, won't fight the dictation pill)
        self._conn_label = tk.Label(footer, text="◌", bg=C["surface"],
                                    fg=C["muted"], font=("Segoe UI", 8), padx=4)
        self._conn_label.pack(side="left", padx=(2, 0))

        # Files button
        self._files_btn = tk.Label(footer, text="0 files ▼", bg=C["surface"],
                                   fg=C["accent"], font=("Segoe UI", 8, "bold"),
                                   cursor="hand2", padx=6, pady=8)
        self._files_btn.pack(side="left", padx=2)
        self._files_btn.bind("<Button-1>", self._toggle_files_popup)
        self._files_btn.bind("<Enter>",    lambda e: self._files_btn.config(fg=C["text"]))
        self._files_btn.bind("<Leave>",    lambda e: self._files_btn.config(fg=C["accent"]))

        # Copy button
        copy_btn = tk.Label(footer, text="Copy", bg=C["accent"], fg="#fff",
                            font=("Segoe UI", 8, "bold"), cursor="hand2",
                            padx=10, pady=6)
        copy_btn.pack(side="right", padx=(4, 6))
        copy_btn.bind("<Button-1>", self._copy_text)
        copy_btn.bind("<Enter>",    lambda e: copy_btn.config(bg=C["accent_dk"]))
        copy_btn.bind("<Leave>",    lambda e: copy_btn.config(bg=C["accent"]))

        # Clear button
        clr_btn = tk.Label(footer, text="Clear", bg=C["surface"], fg=C["muted"],
                           font=("Segoe UI", 8), cursor="hand2", padx=8, pady=6)
        clr_btn.pack(side="right")
        clr_btn.bind("<Button-1>", self._clear_text)
        clr_btn.bind("<Enter>",    lambda e: clr_btn.config(fg=C["text"]))
        clr_btn.bind("<Leave>",    lambda e: clr_btn.config(fg=C["muted"]))

        # Open browser button
        open_btn = tk.Label(footer, text="Open ↗", bg=C["surface"], fg=C["muted"],
                            font=("Segoe UI", 8), cursor="hand2", padx=6, pady=6)
        open_btn.pack(side="right")
        open_btn.bind("<Button-1>", lambda e: webbrowser.open(URL))
        open_btn.bind("<Enter>",    lambda e: open_btn.config(fg=C["text"]))
        open_btn.bind("<Leave>",    lambda e: open_btn.config(fg=C["muted"]))

        # ── Text body ─────────────────────────────────────────────────────────
        body = tk.Frame(inner, bg=C["bg"], padx=10, pady=6)
        body.pack(fill="both", expand=True)

        txt_frame = tk.Frame(body, bg=C["border"], padx=1, pady=1)
        txt_frame.pack(fill="both", expand=True)

        txt_inner = tk.Frame(txt_frame, bg="#222222")
        txt_inner.pack(fill="both", expand=True)

        self._text_box = tk.Text(
            txt_inner,
            bg="#222222", fg=C["text"],
            font=("Segoe UI", 10),
            relief="flat", bd=0,
            wrap="word",
            undo=True, maxundo=50,
            insertbackground=C["accent"],
            selectbackground="#3a1a00",
            padx=8, pady=6,
            height=4,
        )
        self._text_box.pack(fill="both", expand=True)
        self._text_box.bind("<KeyRelease>", self._on_text_edit)
        self._text_box.bind("<Button-3>", self._show_context_menu)
        self._send_timer = None
        self.root.update_idletasks()

    # ── Drag ─────────────────────────────────────────────────────────────────

    def _bind_drag(self, widget):
        widget.bind("<ButtonPress-1>",  self._drag_start)
        widget.bind("<B1-Motion>",      self._drag_move)

    def _drag_start(self, e):
        self._drag_x = e.x_root - self.root.winfo_x()
        self._drag_y = e.y_root - self.root.winfo_y()

    def _drag_move(self, e):
        self.root.geometry(f"+{e.x_root - self._drag_x}+{e.y_root - self._drag_y}")
        # Move popup with widget if open
        if self._files_popup and self._files_popup.winfo_exists():
            self._reposition_popup()

    # ── Text sync ─────────────────────────────────────────────────────────────

    def _on_text_edit(self, e=None):
        """Debounce: send to relay 400 ms after last keypress."""
        if self._send_timer:
            self.root.after_cancel(self._send_timer)
        self._send_timer = self.root.after(400, self._send_text)

    def _send_text(self):
        txt = self._text_box.get("1.0", "end-1c")
        _state["text"] = txt
        # Send via WS
        if self._ws_obj:
            try:
                self._ws_obj.send(json.dumps({"text": txt}))
            except Exception:
                pass

    def _copy_text(self, e=None):
        txt = self._text_box.get("1.0", "end-1c")
        self.root.clipboard_clear()
        self.root.clipboard_append(txt)

    def _clear_text(self, e=None):
        self._text_box.delete("1.0", "end")
        _state["text"] = ""
        if self._ws_obj:
            try: self._ws_obj.send(json.dumps({"text": ""}))
            except: pass

    # ── Dictation ─────────────────────────────────────────────────────────────

    # ── Visualizer ────────────────────────────────────────────────────────────

    def _draw_viz(self, hover=False):
        """Draw mic icon (idle) or animated bars (recording) on the canvas."""
        C = self.C
        cv = self._viz_canvas
        cv.delete("all")
        w, h = 44, 22
        if not self._dictating:
            col = C["text"] if hover else C["muted"]
            cv.create_text(w // 2, h // 2, text="🎤", font=("Segoe UI", 11), fill=col)
        else:
            n = 5
            bar_w = 4
            gap = 3
            total = n * bar_w + (n - 1) * gap
            x0 = (w - total) // 2
            # Middle bar tallest; outer bars shorter
            envelope = [0.45, 0.72, 1.0, 0.72, 0.45]
            level = self._viz_level
            peaks = self._viz_peaks
            for i in range(n):
                max_h = (h - 4) * envelope[i]
                # Bar height: minimum 20% so something is always visible
                bh = max(max_h * 0.20, max_h * level)
                ph = peaks[i]
                x = x0 + i * (bar_w + gap)
                y_mid = h // 2
                # Bar
                cv.create_rectangle(x, y_mid - bh / 2, x + bar_w, y_mid + bh / 2,
                                    fill=C["accent"], outline="")
                # Peak dot (1px line at top of peak)
                if ph > bh + 1:
                    py = y_mid - ph / 2
                    cv.create_line(x, py, x + bar_w, py, fill=C["accent"])

    def _viz_tick(self):
        """Animate visualizer — called every 60ms while recording."""
        if not self._dictating:
            self._viz_after = None
            self._draw_viz()
            return
        level = self._viz_level
        peaks = self._viz_peaks
        envelope = [0.45, 0.72, 1.0, 0.72, 0.45]
        h = 22 - 4
        for i in range(len(peaks)):
            max_h = h * envelope[i]
            bh = max(max_h * 0.20, max_h * level)
            if bh >= peaks[i]:
                peaks[i] = bh          # new peak
            else:
                peaks[i] *= 0.88       # slow decay
        # Level decays faster between audio chunks
        self._viz_level = max(0.0, self._viz_level * 0.75)
        self._draw_viz()
        self._viz_after = self.root.after(60, self._viz_tick)

    # ── Dictation ─────────────────────────────────────────────────────────────

    def _toggle_mic(self, e=None):
        if self._dictating:
            self._stop_dictation()
        else:
            self._start_dictation()

    def _start_dictation(self):
        C = self.C
        # Stop any existing engine first (handles rapid clicks / stale sessions)
        if self._dictation_engine:
            self._dictation_engine.stop()
            self._dictation_engine = None

        self._engine_gen += 1
        gen = self._engine_gen

        self._dictating = True
        self._interim_text = ""
        self._committed_base = self._text_box.get("1.0", "end-1c")
        self._interim_after = None
        self._pill.config(text="🎤 Listening…", fg=C["accent"])
        _log("Dictation started")

        # Start visualizer animation
        if self._viz_after:
            self.root.after_cancel(self._viz_after)
        self._viz_level = 0.0
        self._viz_peaks = [0.0] * 5
        self._viz_after = self.root.after(80, self._viz_tick)

        def _on_interim(t):
            if self._engine_gen == gen:
                self.root.after(0, self._on_interim, t)

        def _on_final(t):
            if self._engine_gen == gen:
                self.root.after(0, self._on_final, t)

        def _on_state(s):
            if self._engine_gen == gen:
                self.root.after(0, self._on_dictation_state, s)

        def _on_level(lvl):
            if self._engine_gen == gen:
                self._viz_level = lvl  # thread-safe float write

        self._dictation_engine = DictationEngine(
            on_interim=_on_interim,
            on_final=_on_final,
            on_state=_on_state,
            on_level=_on_level,
        )
        self._dictation_engine.start()

    def _stop_dictation(self):
        _log("Dictation stopped by user")
        # Bump generation — all callbacks from the current engine are now ignored
        self._engine_gen += 1
        self._dictating = False
        self._interim_text = ""
        self._viz_level = 0.0
        self._viz_peaks = [0.0] * 5
        # Clean up any greyed interim text
        try:
            ranges = self._text_box.tag_ranges("interim")
            if ranges:
                self._text_box.delete(ranges[0], ranges[-1])
            self._text_box.tag_remove("interim", "1.0", "end")
        except Exception:
            pass
        if self._dictation_engine:
            self._dictation_engine.stop()
            self._dictation_engine = None
        self._pill.config(text="", fg=self.C["muted"])
        self._draw_viz()  # back to idle mic icon
        self._update_ui()

    def _on_interim(self, text: str):
        """Replace interim region with live preview. Only renders latest queued value."""
        if not self._dictating:
            return
        self._interim_text = text  # always store latest
        # Cancel any pending interim render and schedule fresh one
        if hasattr(self, "_interim_after") and self._interim_after:
            try: self.root.after_cancel(self._interim_after)
            except: pass
        self._interim_after = self.root.after(30, self._render_interim)

    def _render_interim(self):
        """Actually render the latest interim text."""
        self._interim_after = None
        if not self._dictating or not self._interim_text:
            return
        text = self._interim_text
        ranges = self._text_box.tag_ranges("interim")
        if ranges:
            self._text_box.delete(ranges[0], ranges[-1])
        sep = " " if self._committed_base and not self._committed_base.endswith(" ") else ""
        self._text_box.insert("end", sep + text, "interim")
        self._text_box.tag_config("interim", foreground="#888888")
        self._text_box.see("end")

    def _on_final(self, text: str):
        """Commit final text, replacing any interim display."""
        _log(f"Dictation final: {repr(text[:80])}")
        # Cancel any pending interim render
        if hasattr(self, "_interim_after") and self._interim_after:
            try: self.root.after_cancel(self._interim_after)
            except: pass
            self._interim_after = None
        # Remove interim display
        ranges = self._text_box.tag_ranges("interim")
        if ranges:
            self._text_box.delete(ranges[0], ranges[-1])
        # Each final is an independent sentence — just append it
        new_part = text.strip()
        if not new_part:
            return
        sep = " " if self._committed_base and not self._committed_base.endswith(" ") else ""
        self._committed_base = self._committed_base + sep + new_part + " "
        self._text_box.delete("1.0", "end")
        self._text_box.insert("1.0", self._committed_base)
        self._text_box.see("end")
        self._interim_text = ""
        # Sync to relay
        _state["text"] = self._committed_base
        if self._ws_obj:
            try: self._ws_obj.send(json.dumps({"text": self._committed_base}))
            except: pass

    def _on_dictation_state(self, state: str):
        C = self.C
        if state == "idle":
            # Engine finished naturally (e.g. GoAway) — reconnect if still dictating
            if self._dictating:
                _log("Dictation session ended (GoAway/timeout) — reconnecting")
                self._dictating = False  # _start_dictation will re-set it
                self._start_dictation()
            else:
                self._draw_viz()
                self._update_ui()
        elif state == "recording":
            # Engine confirmed audio is flowing — update pill only (viz already running)
            self._pill.config(text="🎤 Listening…", fg=C["accent"])
        elif state.startswith("error:"):
            err = state[6:]
            _log(f"Dictation error: {err}")
            self._dictating = False
            self._viz_level = 0.0
            self._draw_viz()
            self._pill.config(text=f"⚠ {err[:30]}", fg="#ef4444")

    def _show_context_menu(self, e):
        C = self.C
        menu = tk.Menu(self.root, tearoff=0,
                       bg=C["surface"], fg=C["text"],
                       activebackground=C["accent"], activeforeground="#fff",
                       relief="flat", bd=1,
                       font=("Segoe UI", 9))

        has_sel = False
        try:
            self._text_box.index("sel.first")
            has_sel = True
        except tk.TclError:
            pass

        def _cut():
            try: self._text_box.event_generate("<<Cut>>")
            except: pass
            self.root.after(100, self._on_text_edit)

        def _copy():
            try: self._text_box.event_generate("<<Copy>>")
            except: pass

        def _paste():
            try: self._text_box.event_generate("<<Paste>>")
            except: pass
            self.root.after(100, self._on_text_edit)

        def _select_all():
            self._text_box.tag_add("sel", "1.0", "end")

        def _undo():
            try: self._text_box.edit_undo()
            except: pass
            self.root.after(100, self._on_text_edit)

        def _redo():
            try: self._text_box.edit_redo()
            except: pass
            self.root.after(100, self._on_text_edit)

        menu.add_command(label="Cut",        command=_cut,        state="normal" if has_sel else "disabled")
        menu.add_command(label="Copy",       command=_copy,       state="normal" if has_sel else "disabled")
        menu.add_command(label="Paste",      command=_paste)
        menu.add_separator()
        menu.add_command(label="Select All", command=_select_all)
        menu.add_separator()
        menu.add_command(label="Undo",       command=_undo)
        menu.add_command(label="Redo",       command=_redo)
        menu.add_separator()
        menu.add_command(label="Clear All",  command=self._clear_text)

        try:
            menu.tk_popup(e.x_root, e.y_root)
        finally:
            menu.grab_release()

    # ── Files popup ───────────────────────────────────────────────────────────

    def _toggle_files_popup(self, e=None):
        if self._files_popup and self._files_popup.winfo_exists():
            self._close_files_popup()
        else:
            self._open_files_popup()

    def _reposition_popup(self):
        if not (self._files_popup and self._files_popup.winfo_exists()):
            return
        wx = self.root.winfo_x()
        wy = self.root.winfo_y()
        pw = self._files_popup.winfo_width() or 310
        ph = self._files_popup.winfo_height() or 260
        self._files_popup.geometry(f"+{wx}+{wy - ph - 4}")

    def _open_files_popup(self):
        C = self.C
        import tkinter.ttk as ttk

        popup = tk.Toplevel(self.root)
        popup.overrideredirect(True)
        popup.wm_attributes("-topmost", True)
        popup.configure(bg=C["border"])
        self._files_popup = popup

        self.root.bind("<Button-1>", lambda e: self._close_files_popup(), add="+")

        inner = tk.Frame(popup, bg=C["bg"], padx=1, pady=1)
        inner.pack(fill="both", expand=True, padx=1, pady=1)

        # Header
        hdr = tk.Frame(inner, bg=C["surface"], height=28)
        hdr.pack(fill="x")
        hdr.pack_propagate(False)
        tk.Label(hdr, text=f"Files ({len(self._files_data)})",
                 bg=C["surface"], fg=C["accent"],
                 font=("Segoe UI", 8, "bold"), padx=10).pack(side="left")
        close_x = tk.Label(hdr, text="✕", bg=C["surface"], fg=C["muted"],
                           font=("Segoe UI", 8), cursor="hand2", padx=8)
        close_x.pack(side="right")
        close_x.bind("<Button-1>", lambda e: self._close_files_popup())

        # Styled dark scrollbar via ttk
        style = ttk.Style(popup)
        style.theme_use("default")
        style.configure("Dark.Vertical.TScrollbar",
                        background=C["surface"],
                        troughcolor=C["bg"],
                        arrowcolor=C["muted"],
                        bordercolor=C["bg"],
                        lightcolor=C["surface"],
                        darkcolor=C["surface"],
                        relief="flat")
        style.map("Dark.Vertical.TScrollbar",
                  background=[("active", C["accent"])])

        list_frame = tk.Frame(inner, bg=C["bg"])
        list_frame.pack(fill="both", expand=True)

        canvas = tk.Canvas(list_frame, bg=C["bg"], highlightthickness=0,
                           width=308, height=220)
        sb = ttk.Scrollbar(list_frame, orient="vertical",
                           command=canvas.yview,
                           style="Dark.Vertical.TScrollbar")
        canvas.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)

        scroll_inner = tk.Frame(canvas, bg=C["bg"])
        win_id = canvas.create_window((0, 0), window=scroll_inner, anchor="nw")

        def _on_configure(e):
            canvas.configure(scrollregion=canvas.bbox("all"))
        scroll_inner.bind("<Configure>", _on_configure)
        canvas.bind("<Configure>", lambda e: canvas.itemconfig(win_id, width=e.width))

        # Mousewheel scroll — bind to canvas and all children
        def _on_wheel(e):
            canvas.yview_scroll(int(-1 * (e.delta / 120)), "units")

        canvas.bind("<MouseWheel>", _on_wheel)
        scroll_inner.bind("<MouseWheel>", _on_wheel)
        popup.bind("<MouseWheel>", _on_wheel)

        files = self._files_data
        if not files:
            tk.Label(scroll_inner, text="No files yet", bg=C["bg"], fg=C["muted"],
                     font=("Segoe UI", 9), pady=20).pack()
        else:
            for f in files:
                self._add_file_row(scroll_inner, f, _on_wheel)

        popup.update_idletasks()
        self._reposition_popup()
        popup.focus_set()

    def _add_file_row(self, parent, f, on_wheel=None):
        C = self.C
        name = f.get("name", "?")
        size = f.get("size", 0)
        size_str = (f"{size/1048576:.1f} MB" if size >= 1048576
                    else f"{size/1024:.1f} KB" if size >= 1024 else f"{size} B")

        row = tk.Frame(parent, bg=C["bg"], pady=4, padx=8)
        row.pack(fill="x")
        if on_wheel:
            row.bind("<MouseWheel>", on_wheel)

        info = tk.Frame(row, bg=C["bg"])
        info.pack(side="left", fill="x", expand=True)
        if on_wheel:
            info.bind("<MouseWheel>", on_wheel)

        name_lbl = tk.Label(info, text=name[:34] + ("…" if len(name) > 34 else ""),
                 bg=C["bg"], fg=C["text"], font=("Segoe UI", 8), anchor="w")
        name_lbl.pack(anchor="w")
        if on_wheel: name_lbl.bind("<MouseWheel>", on_wheel)

        size_lbl = tk.Label(info, text=size_str, bg=C["bg"], fg=C["muted"],
                 font=("Segoe UI", 7), anchor="w")
        size_lbl.pack(anchor="w")
        if on_wheel: size_lbl.bind("<MouseWheel>", on_wheel)

        btns = tk.Frame(row, bg=C["bg"])
        btns.pack(side="right")
        if on_wheel: btns.bind("<MouseWheel>", on_wheel)

        dl_btn = tk.Label(btns, text="↓", bg=C["bg"], fg=C["accent"],
                          font=("Segoe UI", 12, "bold"), cursor="hand2", padx=6)
        dl_btn.pack(side="left")
        dl_btn.bind("<Button-1>", lambda e, n=name: self._download_file(n))
        dl_btn.bind("<Enter>",    lambda e: dl_btn.config(fg="#fff"))
        dl_btn.bind("<Leave>",    lambda e: dl_btn.config(fg=C["accent"]))
        if on_wheel: dl_btn.bind("<MouseWheel>", on_wheel)

        del_btn = tk.Label(btns, text="✕", bg=C["bg"], fg=C["muted"],
                           font=("Segoe UI", 9), cursor="hand2", padx=4)
        del_btn.pack(side="left")
        del_btn.bind("<Button-1>", lambda e, n=name, r=row: self._delete_file(n, r))
        del_btn.bind("<Enter>",    lambda e: del_btn.config(fg="#ef4444"))
        del_btn.bind("<Leave>",    lambda e: del_btn.config(fg=C["muted"]))
        if on_wheel: del_btn.bind("<MouseWheel>", on_wheel)

        sep = tk.Frame(parent, bg="#333333", height=1)
        sep.pack(fill="x", padx=6)
        if on_wheel: sep.bind("<MouseWheel>", on_wheel)

    def _close_files_popup(self):
        try:
            self.root.unbind("<Button-1>")
        except Exception:
            pass
        if self._files_popup:
            try: self._files_popup.destroy()
            except: pass
            self._files_popup = None

    def _download_file(self, name):
        url = f"http://localhost:{HTTP_PORT}/download/{urllib.parse.quote(name)}"
        webbrowser.open(url)

    def _delete_file(self, name, row_widget):
        def _do():
            try:
                import ssl as _ssl
                _ctx = _ssl.create_default_context()
                _ctx.check_hostname = False
                _ctx.verify_mode = _ssl.CERT_NONE
                req = urllib.request.Request(
                    f"http://localhost:{HTTP_PORT}/delete/{urllib.parse.quote(name)}",
                    method="DELETE"
                )
                urllib.request.urlopen(req, timeout=3)
            except Exception:
                pass
        threading.Thread(target=_do, daemon=True).start()
        try: row_widget.destroy()
        except: pass

    # ── WebSocket ─────────────────────────────────────────────────────────────

    def _start_ws(self):
        threading.Thread(target=self._ws_loop, daemon=True).start()

    def _ws_loop(self):
        import ssl as _ssl
        _ssl_ctx = _ssl.create_default_context()
        _ssl_ctx.check_hostname = False
        _ssl_ctx.verify_mode = _ssl.CERT_NONE
        while True:
            time.sleep(2)
            if not _port_open(WS_PORT):
                self._ws_obj = None
                continue
            try:
                import websocket
                ws = websocket.WebSocketApp(
                    f"ws://127.0.0.1:{WS_PORT}",
                    on_message=self._on_ws_msg,
                    on_open=self._on_ws_open,
                    on_close=self._on_ws_close,
                    on_error=lambda ws, e: None,
                )
                self._ws_obj = ws
                ws.run_forever(ping_interval=10, ping_timeout=5)
            except Exception:
                pass
            self._ws_obj = None
            time.sleep(3)

    def _on_ws_open(self, ws):
        _state["status"] = "connected"
        _refresh_tray()

    def _on_ws_close(self, ws, code, msg):
        self._ws_obj = None
        _state["status"] = "running" if server_running() else "stopped"
        _refresh_tray()

    def _on_ws_msg(self, ws, raw):
        try:
            o = json.loads(raw)
            if "text" in o:
                _state["text"] = o["text"]
                # Update the text box without triggering send
                self.root.after(0, self._sync_textbox, o["text"])
            if "files" in o:
                _state["files"] = len(o["files"])
                self._files_data = o["files"]
            if "file" in o:
                _state["files"] = _state.get("files", 0) + 1
                self._files_data.append(o["file"])
            if "deleted" in o:
                name = o["deleted"]
                _state["files"] = max(0, _state.get("files", 0) - 1)
                self._files_data = [f for f in self._files_data if f.get("name") != name]
        except Exception:
            pass

    def _sync_textbox(self, text: str):
        """Update textbox from remote without firing the send debounce.
        Skipped during active dictation to prevent overwriting live transcript."""
        if self._dictating:
            return
        current = self._text_box.get("1.0", "end-1c")
        if current != text:
            if self._send_timer:
                self.root.after_cancel(self._send_timer)
                self._send_timer = None
            self._text_box.delete("1.0", "end")
            self._text_box.insert("1.0", text)

    # ── Tick ──────────────────────────────────────────────────────────────────

    def _tick(self):
        try:
            self._update_ui()
        except Exception:
            pass
        self.root.after(2000, self._tick)

    def _update_ui(self):
        C = self.C
        status = _state.get("status", "stopped")
        col = C.get(status, C["muted"])
        labels = {"connected": "● Connected", "running": "○ No clients", "stopped": "✕ Stopped"}
        # Footer connection label always reflects actual status
        try:
            self._conn_label.config(text=labels.get(status, status), fg=col)
        except Exception:
            pass
        # Pill in title bar: only show dictation state — don't stomp "🎤 Listening…"
        if not self._dictating:
            try: self._pill.config(text="", fg=C["muted"])
            except: pass

        fc = _state.get("files", 0)
        arrow = "▲" if (self._files_popup and self._files_popup.winfo_exists()) else "▼"
        self._files_btn.config(text=f"{fc} file{'s' if fc != 1 else ''} {arrow}")



_widget_instance: Widget | None = None
_widget_lock = threading.Lock()

# ── Dictation Engine ─────────────────────────────────────────────────────────

class DictationEngine:
    """Realtime speech-to-text using Gemini Live transcription API.
    Streams mic audio and delivers interim + final text via callbacks."""

    MODEL    = "gemini-3.5-transcribe-live"
    RATE_IN  = 44100
    RATE_OUT = 16000
    BLOCK    = 2205  # ~50ms at 44100

    def __init__(self, on_interim, on_final, on_state, on_level=None):
        self._on_interim = on_interim
        self._on_final   = on_final
        self._on_state   = on_state
        self._on_level   = on_level  # callback(float 0.0-1.0), optional
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._recording = False
        self._stream = None  # pyaudio stream, closed on stop()

    @property
    def recording(self):
        return self._recording

    def start(self):
        if self._recording:
            return
        api_key = os.environ.get("GEMINI_API_KEY", "")
        if not api_key:
            try:
                import winreg
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                                    r"Environment") as k:
                    api_key, _ = winreg.QueryValueEx(k, "GEMINI_API_KEY")
            except Exception:
                pass
        if not api_key:
            self._on_state("error:NO_API_KEY")
            return
        self._api_key = api_key
        self._stop_event.clear()
        self._recording = True
        self._on_state("recording")
        self._thread = threading.Thread(target=self._run_thread, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop_event.set()
        self._recording = False
        # Close stream immediately to unblock stream.read() in _send()
        s = self._stream
        if s:
            self._stream = None
            try: s.stop_stream(); s.close()
            except: pass

    def _run_thread(self):
        try:
            self._loop = asyncio.new_event_loop()
            asyncio.set_event_loop(self._loop)
            self._loop.run_until_complete(self._session())
        except Exception as ex:
            _log(f"DictationEngine thread error: {ex}")
            self._on_state(f"error:{ex}")
        finally:
            self._recording = False
            self._on_state("idle")

    async def _session(self):
        try:
            from google import genai
            from google.genai import types
            import pyaudio
            from scipy.signal import resample_poly
        except ImportError as e:
            self._on_state(f"error:missing dep {e}")
            return

        client = genai.Client(api_key=self._api_key)
        cfg = types.LiveConnectConfig(
            response_modalities=["TEXT"],
            input_audio_transcription=types.AudioTranscriptionConfig(
                language_codes=[]  # auto-detect
            ),
        )

        pa = pyaudio.PyAudio()
        stream = None
        try:
            stream = pa.open(
                format=pyaudio.paInt16,
                channels=1,
                rate=self.RATE_IN,
                input=True,
                frames_per_buffer=self.BLOCK,
            )
            self._stream = stream  # expose for stop() to close immediately

            async with client.aio.live.connect(model=self.MODEL, config=cfg) as session:
                _log("Dictation: Gemini connected")

                async def _send():
                    import numpy as np
                    try:
                        while not self._stop_event.is_set():
                            raw = stream.read(self.BLOCK, exception_on_overflow=False)
                            arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
                            # Emit RMS level for visualizer (0.0-1.0, clamped)
                            if self._on_level:
                                rms = float(np.sqrt(np.mean(arr ** 2)))
                                # sqrt curve: boosts mid-low levels, caps at 1.0
                                self._on_level(min(1.0, (rms / 1200.0) ** 0.6))
                            arr = resample_poly(arr, self.RATE_OUT, self.RATE_IN)
                            pcm = arr.astype(np.int16).tobytes()
                            await session.send_realtime_input(
                                audio=types.Blob(data=pcm, mime_type="audio/pcm;rate=16000")
                            )
                            await asyncio.sleep(0)
                    except Exception as ex:
                        if not self._stop_event.is_set():
                            _log(f"Dictation _send error: {ex}")
                    finally:
                        try:
                            await session.send_realtime_input(audio_stream_end=True)
                        except Exception:
                            pass

                async def _recv():
                    _last_final = ""
                    try:
                        async for response in session.receive():
                            sc = getattr(response, "server_content", None)
                            if sc is None:
                                continue
                            interim = getattr(sc, "interim_input_transcription", None)
                            if interim and getattr(interim, "text", None):
                                self._on_interim(str(interim.text).strip())
                            final = getattr(sc, "input_transcription", None)
                            if final and getattr(final, "text", None):
                                txt = str(final.text).strip()
                                # Deduplicate: Gemini sometimes fires two responses
                                # with identical or near-identical final text
                                if txt and txt != _last_final:
                                    _last_final = txt
                                    _log(f"Dictation FINAL: {repr(txt[:80])}")
                                    self._on_final(txt)
                    except Exception as ex:
                        if not self._stop_event.is_set():
                            _log(f"Dictation _recv error: {ex}\n{traceback.format_exc()}")

                send_task = asyncio.create_task(_send())
                await _recv()
                await send_task

        except Exception as ex:
            _log(f"Dictation session error: {ex}\n{traceback.format_exc()}")
        finally:
            self._stream = None
            if stream:
                try: stream.stop_stream(); stream.close()
                except: pass
            pa.terminate()

# Queue used to signal the Tkinter main thread
import queue as _queue
_tk_queue: _queue.Queue = _queue.Queue()
_tk_root: tk.Tk | None = None   # hidden anchor Tk root on main thread


def _open_widget():
    """Signal the main thread to open/show the widget."""
    _log("_open_widget called")
    _tk_queue.put("open_widget")


def _widget_refresh():
    if _widget_instance:
        try:
            _widget_instance.root.after(0, _widget_instance._update_ui)
        except Exception:
            pass


def _exit_all(icon=None, item=None):
    stop_server()
    _log("_exit_all called")
    if _widget_instance:
        try: _widget_instance.root.destroy()
        except: pass
    if _tray_icon:
        _tray_icon.stop()
    if _tk_root:
        try: _tk_root.after(0, _tk_root.destroy)
        except: pass


def _tk_main():
    """Runs on the main thread. Owns Tkinter. Processes queue signals."""
    global _tk_root, _widget_instance

    _log("_tk_main started on main thread")

    # Hidden anchor root — keeps Tkinter alive without showing a window
    _tk_root = tk.Tk()
    _tk_root.withdraw()

    def _check_queue():
        global _widget_instance
        try:
            while True:
                msg = _tk_queue.get_nowait()
                _log(f"queue msg: {msg}")
                if msg == "open_widget":
                    with _widget_lock:
                        if _widget_instance is not None:
                            try:
                                _widget_instance.root.deiconify()
                                _widget_instance.root.lift()
                                _log("widget deiconified")
                                continue
                            except Exception as ex:
                                _log(f"deiconify failed: {ex}")
                                _widget_instance = None
                        _log("about to call Widget()")
                        try:
                            w = Widget()
                            _widget_instance = w
                            _log("Widget created OK")
                        except Exception as ex:
                            _log(f"Widget() FAILED: {ex}\n{traceback.format_exc()}")
        except _queue.Empty:
            pass
        _tk_root.after(100, _check_queue)

    _check_queue()
    _log("_tk_root.mainloop() starting")
    _tk_root.mainloop()
    _log("_tk_root.mainloop() exited")


# ── Main ─────────────────────────────────────────────────────────────────────

def main():
    global _tray_icon

    _log("main() entered")

    # Auto-start server
    threading.Thread(target=start_server, daemon=True).start()

    # Poll loop
    threading.Thread(target=_poll_loop, daemon=True).start()

    # Run pystray in background thread — Tkinter needs the main thread
    def _run_tray():
        global _tray_icon
        _log("pystray thread started")
        try:
            icon_img = make_icon("stopped")
            _tray_icon = pystray.Icon(
                name="PhoneTextRelay",
                icon=icon_img,
                title="PhoneTextRelay — Starting…",
                menu=pystray.Menu(lambda: _build_menu()),
            )
            _log("pystray icon created, calling run()")
            _tray_icon.run()
            _log("pystray run() returned")
        except Exception as ex:
            _log(f"pystray FAILED: {ex}\n{traceback.format_exc()}")

    tray_thread = threading.Thread(target=_run_tray, daemon=True)
    tray_thread.start()
    _log("pystray thread launched, entering _tk_main()")

    # Tkinter owns the main thread
    _tk_main()
    _log("_tk_main returned, exiting")


if __name__ == "__main__":
    try:
        main()
    except Exception as ex:
        _log(f"UNHANDLED in main: {ex}\n{traceback.format_exc()}")
