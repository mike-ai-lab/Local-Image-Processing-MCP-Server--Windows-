"""
PhoneAudioRelay — System Tray Manager
- Launches server.py via the venv python
- Tray icon: waveform/audio shape, purple tones
  purple  = running + client connected
  grey    = running, no clients
  dark    = stopped
"""

import sys, os, subprocess, threading, time, socket, webbrowser
from pathlib import Path
from PIL import Image, ImageDraw

try:
    import pystray
except ImportError:
    # Try system python's pystray
    sys.path.insert(0, r"C:\Users\Administrator\AppData\Local\Programs\Python\Python313\Lib\site-packages")
    try:
        import pystray
    except ImportError:
        subprocess.run([r"C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe",
                        "-m", "pip", "install", "pystray", "--quiet"])
        import pystray

# ── Paths ────────────────────────────────────────────────────────────────────
ROOT   = Path(__file__).parent
VENV_PY = ROOT / ".venv" / "Scripts" / "python.exe"
PY     = str(VENV_PY) if VENV_PY.exists() else sys.executable
SERVER = ROOT / "server.py"
URL    = "https://127.0.0.1:8080/"
PORT   = 8080

# ── State ────────────────────────────────────────────────────────────────────
_proc: subprocess.Popen | None = None
_lock = threading.Lock()
_tray_icon: pystray.Icon | None = None
_state = {"status": "stopped"}

# ── Icon drawing ─────────────────────────────────────────────────────────────
# Waveform bars icon

COLORS = {
    "connected":  "#a855f7",   # purple
    "running":    "#6b7280",   # grey
    "stopped":    "#1e1e2e",   # near-black
}
OUTLINE = {
    "connected":  "#d8b4fe",
    "running":    "#9ca3af",
    "stopped":    "#44475a",
}

def make_icon(status: str) -> Image.Image:
    size = 64
    img  = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d    = ImageDraw.Draw(img)
    fill = COLORS.get(status, COLORS["stopped"])
    out  = OUTLINE.get(status, OUTLINE["stopped"])

    # Background rounded square
    d.rounded_rectangle([4, 4, 60, 60], radius=12, fill="#1e1e2e", outline=out, width=2)

    if status == "stopped":
        # flat line
        d.line([(16, 32), (48, 32)], fill=out, width=2)
    else:
        # Waveform bars (5 bars, different heights)
        heights = [12, 24, 36, 24, 12]
        cx = 32
        bar_w = 6
        gap = 7
        total = len(heights) * bar_w + (len(heights)-1) * (gap - bar_w)
        x = cx - total // 2
        for h in heights:
            y0 = 32 - h // 2
            y1 = 32 + h // 2
            d.rounded_rectangle([x, y0, x + bar_w - 1, y1], radius=2, fill=fill)
            x += gap

    return img

# ── Process control ──────────────────────────────────────────────────────────

def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False

def server_running() -> bool:
    with _lock:
        return _proc is not None and _proc.poll() is None

def start_server():
    global _proc
    with _lock:
        if _proc and _proc.poll() is None:
            return
        _proc = subprocess.Popen(
            [PY, str(SERVER), "--device", "13"],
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
            try: _proc.wait(timeout=4)
            except: _proc.kill()
            _proc = None
    _state["status"] = "stopped"
    _refresh_tray()

def restart_server():
    stop_server()
    time.sleep(1)
    start_server()

# ── Tray ─────────────────────────────────────────────────────────────────────

def _refresh_tray():
    global _tray_icon
    if _tray_icon is None:
        return
    status = _state["status"]
    _tray_icon.icon  = make_icon(status)
    label = {"connected": "● Connected", "running": "○ No clients", "stopped": "✕ Stopped"}
    _tray_icon.title = f"PhoneAudioRelay — {label.get(status, status)}"
    _tray_icon.update_menu()

def _build_menu():
    status  = _state["status"]
    running = status != "stopped"
    return pystray.Menu(
        pystray.MenuItem("PhoneAudioRelay", None, enabled=False),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem(
            f"{'● Connected' if status=='connected' else '○ Running' if running else '✕ Stopped'}",
            None, enabled=False
        ),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Open in Browser", lambda: webbrowser.open(URL)),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Start",   lambda: threading.Thread(target=start_server,   daemon=True).start(), enabled=not running),
        pystray.MenuItem("Restart", lambda: threading.Thread(target=restart_server, daemon=True).start(), enabled=running),
        pystray.MenuItem("Stop",    lambda: threading.Thread(target=stop_server,    daemon=True).start(), enabled=running),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Exit",    _exit_all),
    )

def _exit_all(icon=None, item=None):
    stop_server()
    if _tray_icon:
        _tray_icon.stop()

# ── Poll ─────────────────────────────────────────────────────────────────────

def _poll_loop():
    while True:
        time.sleep(4)
        if not server_running():
            if _state["status"] != "stopped":
                _state["status"] = "stopped"
                _refresh_tray()
            continue
        alive = _port_open(PORT)
        prev  = _state["status"]
        new   = "running" if alive else prev
        if new != prev:
            _state["status"] = new
            _refresh_tray()

# ── Main ─────────────────────────────────────────────────────────────────────

def main():
    global _tray_icon

    threading.Thread(target=start_server, daemon=True).start()
    threading.Thread(target=_poll_loop,   daemon=True).start()

    icon_img = make_icon("stopped")
    _tray_icon = pystray.Icon(
        name="PhoneAudioRelay",
        icon=icon_img,
        title="PhoneAudioRelay — Starting…",
        menu=pystray.Menu(lambda: _build_menu()),
    )
    _tray_icon.run()


if __name__ == "__main__":
    main()
