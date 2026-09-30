"""
LaptopMCP System Tray App
- Shows tray icon with status indicator
- Auto-starts server + ngrok on launch
- Right-click menu: Restart Server, Open Logs, Exit
- Monitors server health every 30s, auto-restarts if down
"""
import sys
import os
import threading
import time
import subprocess
import socket
import logging
from pathlib import Path

# ── Deps check ────────────────────────────────────────────────────────────────
try:
    import pystray
    from pystray import MenuItem as item
    from PIL import Image, ImageDraw
except ImportError:
    subprocess.run([sys.executable, "-m", "pip", "install", "pystray", "pillow", "-q"])
    import pystray
    from pystray import MenuItem as item
    from PIL import Image, ImageDraw

# ── Config ────────────────────────────────────────────────────────────────────
BASE        = Path(__file__).parent
PYTHON      = BASE / ".venv" / "Scripts" / "python.exe"
SERVER_PY   = BASE / "server.py"
NGROK_EXE   = BASE / "ngrok" / "ngrok.exe"  # resolves to correct path relative to tray_app.py
NGROK_TOKEN = "3HkdvaWKWXmNyh9KTEC18C5cViA_68HjRPvsBj9cY4YUX5hKG"
NGROK_DOMAIN= "earful-sandal-reoccupy.ngrok-free.dev"
PORT        = 8766
SERVER_LOG  = BASE / "server.log"
AGENT_LOG   = BASE / "agent.log"

logging.basicConfig(filename=str(BASE / "tray_app.log"), level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("tray")

server_proc = None
ngrok_proc  = None
tray_icon   = None

# ── Icon drawing ──────────────────────────────────────────────────────────────
def make_icon(color: str) -> Image.Image:
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([8, 8, 56, 56], fill=color)
    return img

ICON_GREEN  = make_icon("#22c55e")
ICON_YELLOW = make_icon("#f59e0b")
ICON_RED    = make_icon("#ef4444")

def set_status(status: str):
    if tray_icon is None:
        return
    icons = {"green": ICON_GREEN, "yellow": ICON_YELLOW, "red": ICON_RED}
    tray_icon.icon = icons.get(status, ICON_RED)

# ── Port check ────────────────────────────────────────────────────────────────
def is_port_open(port: int, timeout: float = 1.0) -> bool:
    try:
        s = socket.create_connection(("127.0.0.1", port), timeout=timeout)
        s.close()
        return True
    except Exception:
        return False

def kill_port(port: int):
    try:
        result = subprocess.run(f"netstat -ano", shell=True, capture_output=True, text=True)
        for line in result.stdout.splitlines():
            if f":{port} " in line and "LISTENING" in line:
                parts = line.strip().split()
                pid = parts[-1]
                if pid.isdigit():
                    subprocess.run(f"taskkill /F /PID {pid}", shell=True, capture_output=True)
    except Exception as e:
        log.warning(f"kill_port error: {e}")

# ── Server management ─────────────────────────────────────────────────────────
def start_server():
    global server_proc, ngrok_proc
    set_status("yellow")
    log.info("Starting server...")

    kill_port(PORT)
    time.sleep(1)

    # Start Python MCP server
    try:
        server_proc = subprocess.Popen(
            [str(PYTHON), str(SERVER_PY)],
            stdout=open(str(SERVER_LOG), "a"),
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        log.info(f"Server PID: {server_proc.pid}")
    except Exception as e:
        log.error(f"Failed to start server: {e}")
        set_status("red")
        return

    # Wait for port
    for _ in range(25):
        if is_port_open(PORT):
            break
        time.sleep(1)
    else:
        log.error("Server did not start in time")
        set_status("red")
        return

    log.info("Server is up")

    # Auth ngrok
    try:
        subprocess.run([str(NGROK_EXE), "config", "add-authtoken", NGROK_TOKEN],
                       capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    except Exception:
        pass

    # Start ngrok
    try:
        ngrok_proc = subprocess.Popen(
            [str(NGROK_EXE), "http", str(PORT), f"--domain={NGROK_DOMAIN}",
             "--request-header-add=ngrok-skip-browser-warning:true"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        log.info(f"ngrok PID: {ngrok_proc.pid}")
    except Exception as e:
        log.warning(f"ngrok failed: {e}")

    set_status("green")
    update_menu()


def stop_server():
    global server_proc, ngrok_proc
    set_status("yellow")
    for proc in [server_proc, ngrok_proc]:
        if proc:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
    server_proc = None
    ngrok_proc  = None
    kill_port(PORT)
    set_status("red")
    update_menu()


def restart_server():
    log.info("Restarting...")
    stop_server()
    time.sleep(1)
    threading.Thread(target=start_server, daemon=True).start()


# ── Watchdog ──────────────────────────────────────────────────────────────────
def watchdog():
    while True:
        time.sleep(30)
        if not is_port_open(PORT):
            log.warning("Watchdog: server down, restarting")
            threading.Thread(target=restart_server, daemon=True).start()


# ── Tray menu ─────────────────────────────────────────────────────────────────
def open_log(log_path):
    subprocess.Popen(["notepad.exe", str(log_path)],
                     creationflags=subprocess.CREATE_NO_WINDOW)

def get_status_text():
    if is_port_open(PORT):
        return "● Running — https://" + NGROK_DOMAIN + "/mcp"
    return "● Stopped"

def update_menu():
    if tray_icon:
        tray_icon.menu = build_menu()

def build_menu():
    return pystray.Menu(
        item(get_status_text(), lambda: None, enabled=False),
        pystray.Menu.SEPARATOR,
        item("Restart Server", lambda: threading.Thread(target=restart_server, daemon=True).start()),
        item("Stop Server",    lambda: threading.Thread(target=stop_server,    daemon=True).start()),
        pystray.Menu.SEPARATOR,
        item("Open Server Log", lambda: open_log(SERVER_LOG)),
        item("Open Agent Log",  lambda: open_log(AGENT_LOG)),
        pystray.Menu.SEPARATOR,
        item("Exit", on_exit),
    )

def on_exit(icon, item):
    stop_server()
    icon.stop()


# ── Main ──────────────────────────────────────────────────────────────────────
def main():
    global tray_icon
    tray_icon = pystray.Icon(
        name="LaptopMCP",
        icon=ICON_RED,
        title="LaptopMCP",
        menu=build_menu(),
    )
    # Start server in background
    threading.Thread(target=start_server, daemon=True).start()
    # Start watchdog
    threading.Thread(target=watchdog, daemon=True).start()
    # Run tray (blocking)
    tray_icon.run()

if __name__ == "__main__":
    main()
