"""
HP Laptop MCP — System Tray App
- Tray icon: green=up, yellow=starting, red=down (reflected within 10 s)
- Right-click menu: Restart, Stop, Live Tool Viewer, Open Logs, Exit
- Live Tool Viewer:
    • Streams tool calls from agent.log in real time — no truncation
    • Inline live stdout for run_script / run_command
    • Right-click → Copy Selected
    • Click on any tool-call block → copies the full entry to clipboard
    • Auto-scroll toggle, Pin on top, Clear
"""
import sys
import os
import threading
import time
import subprocess
import socket
import logging
import ctypes
import tkinter as tk
from pathlib import Path
import re
import json

# ── Single-instance mutex ─────────────────────────────────────────────────────
# Use a versioned name so a stale handle from an older session doesn't block us.
_mutex = ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\HpLaptopMCP_TrayApp_v2")
if ctypes.windll.kernel32.GetLastError() == 183:
    sys.exit(0)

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
BASE         = Path(__file__).parent
PYTHON       = BASE / ".venv" / "Scripts" / "python.exe"
SERVER_PY    = BASE / "server.py"
NGROK_EXE    = BASE / "ngrok" / "ngrok.exe"
SERVER_LOG   = BASE / "server.log"
AGENT_LOG    = BASE / "agent.log"

# Load tray_config.json if present — allows per-machine overrides without editing this file
_tray_cfg_path = BASE / "tray_config.json"
if _tray_cfg_path.exists():
    import json as _jcfg
    _tray_cfg = _jcfg.loads(_tray_cfg_path.read_text(encoding="utf-8"))
else:
    _tray_cfg = {}

NGROK_TOKEN  = _tray_cfg.get("ngrok_token",  os.environ.get("NGROK_AUTHTOKEN", "3HkdvaWKWXmNyh9KTEC18C5cViA_68HjRPvsBj9cY4YUX5hKG"))
NGROK_DOMAIN = _tray_cfg.get("ngrok_domain", os.environ.get("MCP_NGROK_DOMAIN", "earful-sandal-reoccupy.ngrok-free.dev"))
DEVICE_NAME  = _tray_cfg.get("device_name",  os.environ.get("MCP_DEVICE_NAME",  "HP Laptop"))
PORT         = int(_tray_cfg.get("port",     os.environ.get("MCP_PORT",         8766)))

logging.basicConfig(filename=str(BASE / "tray_app.log"), level=logging.INFO,
                    format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("tray")

server_proc    = None
ngrok_proc     = None
tray_icon      = None
start_lock     = threading.Lock()
_current_status = "red"

# ── Icon helpers ──────────────────────────────────────────────────────────────
def make_icon(color: str) -> Image.Image:
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d   = ImageDraw.Draw(img)
    d.ellipse([8, 8, 56, 56], fill=color)
    return img

ICON_GREEN  = make_icon("#22c55e")
ICON_YELLOW = make_icon("#f59e0b")
ICON_RED    = make_icon("#ef4444")

def set_status(status: str):
    global _current_status
    if tray_icon is None:
        return
    _current_status = status
    tray_icon.icon  = {"green": ICON_GREEN, "yellow": ICON_YELLOW, "red": ICON_RED}.get(status, ICON_RED)
    tray_icon.title = {
        "green":  f"{DEVICE_NAME} MCP ● Running",
        "yellow": f"{DEVICE_NAME} MCP ⟳ Starting…",
        "red":    f"{DEVICE_NAME} MCP ✖ Stopped",
    }.get(status, f"{DEVICE_NAME} MCP")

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
        r = subprocess.run("netstat -ano", shell=True, capture_output=True, text=True)
        for line in r.stdout.splitlines():
            if f":{port} " in line and "LISTENING" in line:
                parts = line.strip().split()
                pid   = parts[-1]
                if pid.isdigit():
                    subprocess.run(f"taskkill /F /PID {pid}", shell=True, capture_output=True)
    except Exception as e:
        log.warning(f"kill_port error: {e}")

# ── Server management ─────────────────────────────────────────────────────────
def _start_server_locked():
    global server_proc, ngrok_proc
    set_status("yellow")
    log.info("Starting server…")
    kill_port(PORT)
    time.sleep(1)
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
    for _ in range(25):
        if is_port_open(PORT):
            break
        time.sleep(1)
    else:
        log.error("Server did not start in time")
        set_status("red")
        return
    log.info("Server is up")
    try:
        subprocess.run(["taskkill", "/F", "/IM", "ngrok.exe"],
                       capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    except Exception:
        pass
    try:
        subprocess.run([str(NGROK_EXE), "config", "add-authtoken", NGROK_TOKEN],
                       capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    except Exception:
        pass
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


def start_server():
    if not start_lock.acquire(blocking=False):
        return
    try:
        _start_server_locked()
    finally:
        start_lock.release()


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
    log.info("Restarting…")
    stop_server()
    time.sleep(1)
    threading.Thread(target=start_server, daemon=True).start()


# ── Watchdog ──────────────────────────────────────────────────────────────────
def watchdog():
    while True:
        time.sleep(10)
        if start_lock.locked():
            continue
        port_up = is_port_open(PORT)
        if not port_up and _current_status == "green":
            log.warning("Watchdog: port closed → red")
            set_status("red")
            update_menu()
            time.sleep(3)
            log.warning("Watchdog: auto-restarting")
            threading.Thread(target=start_server, daemon=True).start()
        elif port_up and _current_status == "red":
            set_status("green")
            update_menu()


# ═══════════════════════════════════════════════════════════════════════════════
# Live Tool Viewer
# ═══════════════════════════════════════════════════════════════════════════════

_viewer_window = None
_viewer_lock   = threading.Lock()

# ── Colour palette ────────────────────────────────────────────────────────────
BG       = "#0d1117"
FG       = "#e6edf3"
ACCENT   = "#58a6ff"
SUCCESS  = "#3fb950"
ERROR    = "#f85149"
WARN     = "#d29922"
MUTED    = "#8b949e"
ENTRY_BG = "#161b22"
OUT_FG   = "#b1bac4"   # stdout lines
OUT_BG   = "#0d1117"

# ── Log-line patterns ─────────────────────────────────────────────────────────
TIMESTAMP_RE    = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})")
TOOL_CALL_RE    = re.compile(r"\[TOOL_CALL\]\s+(\S+)\s+(.*)",    re.DOTALL)
TOOL_RESULT_RE  = re.compile(r"\[TOOL_RESULT\]\s+(\S+)\s+(\S+)\s+(.*)", re.DOTALL)
TOOL_ERROR_RE   = re.compile(r"\[TOOL_ERROR\]\s+(\S+)\s+(.*)",   re.DOTALL)
TOOL_STDOUT_RE  = re.compile(r"\[TOOL_STDOUT\]\s+(\S+)\s+(.*)",  re.DOTALL)


# ── Pretty-format helpers ─────────────────────────────────────────────────────
def _fmt_args(raw: str) -> list[tuple[str, str]]:
    """Return list of (text, tag) pairs for args — full content, no truncation."""
    try:
        obj = json.loads(raw)
    except Exception:
        return [(raw + "\n", "args_val")]

    if not isinstance(obj, dict):
        return [(str(obj) + "\n", "args_val")]

    parts = []
    for k, v in obj.items():
        vs = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
        # Indent multiline values
        if "\n" in vs:
            parts.append((f"  {k}:\n", "args_key"))
            for sub in vs.splitlines():
                parts.append((f"    {sub}\n", "args_val"))
        else:
            parts.append((f"  {k}: ", "args_key"))
            parts.append((vs + "\n", "args_val"))
    return parts if parts else [("  (no args)\n", "args_val")]


def _fmt_result(raw: str) -> list[tuple[str, str]]:
    """Return list of (text, tag) for result — full content."""
    try:
        obj = json.loads(raw)
    except Exception:
        # plain text (e.g. already-formatted string)
        lines = raw.strip().splitlines()
        out = []
        for ln in lines:
            out.append(("  " + ln + "\n", "result_val"))
        return out if out else [("  (empty)\n", "result_val")]

    if not isinstance(obj, dict):
        return [("  " + str(obj) + "\n", "result_val")]

    parts = []
    for k, v in obj.items():
        vs = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, indent=None)
        if "\n" in vs:
            parts.append((f"  {k}:\n", "result_key"))
            for sub in vs.splitlines():
                parts.append((f"    {sub}\n", "result_val"))
        else:
            parts.append((f"  {k}: ", "result_key"))
            parts.append((vs + "\n", "result_val"))
    return parts if parts else [("  {}\n", "result_val")]


# ── Viewer window ─────────────────────────────────────────────────────────────
def open_tool_viewer():
    global _viewer_window
    with _viewer_lock:
        if _viewer_window is not None:
            try:
                _viewer_window.lift()
                _viewer_window.focus_force()
                return
            except tk.TclError:
                _viewer_window = None

    def _build():
        global _viewer_window

        root = tk.Tk()
        root.title(f"{DEVICE_NAME} MCP — Live Tool Viewer")
        root.geometry("980x640")
        root.configure(bg=BG)
        root.resizable(True, True)

        # ── Header ────────────────────────────────────────────────────────────
        hdr = tk.Frame(root, bg=ENTRY_BG, pady=6)
        hdr.pack(fill="x")

        status_dot = tk.Label(hdr, text="●", fg=SUCCESS, bg=ENTRY_BG, font=("Segoe UI", 10))
        status_dot.pack(side="left", padx=(12, 4))

        tk.Label(hdr, text="Live Tool Viewer", fg=FG, bg=ENTRY_BG,
                 font=("Segoe UI", 11, "bold")).pack(side="left")
        tk.Label(hdr, text="agent.log stream", fg=MUTED, bg=ENTRY_BG,
                 font=("Segoe UI", 9)).pack(side="left", padx=10)

        pin_var = tk.BooleanVar(value=False)
        def _toggle_pin():
            root.attributes("-topmost", pin_var.get())
        tk.Checkbutton(hdr, text="Pin on top", variable=pin_var, command=_toggle_pin,
                       bg=ENTRY_BG, fg=MUTED, selectcolor=ENTRY_BG,
                       activebackground=ENTRY_BG, activeforeground=FG,
                       font=("Segoe UI", 9), relief="flat", cursor="hand2").pack(side="right", padx=6)

        clear_btn = tk.Button(hdr, text="Clear", bg="#21262d", fg=MUTED,
                              activebackground="#30363d", activeforeground=FG,
                              relief="flat", padx=10, pady=2, cursor="hand2",
                              font=("Segoe UI", 9))
        clear_btn.pack(side="right", padx=6)

        # ── Stats bar ─────────────────────────────────────────────────────────
        stats = tk.Frame(root, bg=BG, pady=3)
        stats.pack(fill="x", padx=12)

        call_var  = tk.StringVar(value="Calls: 0")
        err_var   = tk.StringVar(value="Errors: 0")
        last_var  = tk.StringVar(value="Last: —")
        hint_var  = tk.StringVar(value="Click an entry to copy  |  Right-click for menu")

        tk.Label(stats, textvariable=call_var,  fg=ACCENT,  bg=BG, font=("Consolas", 9)).pack(side="left", padx=(0,14))
        tk.Label(stats, textvariable=err_var,   fg=ERROR,   bg=BG, font=("Consolas", 9)).pack(side="left", padx=(0,14))
        tk.Label(stats, textvariable=last_var,  fg=MUTED,   bg=BG, font=("Consolas", 9)).pack(side="left")
        tk.Label(stats, textvariable=hint_var,  fg="#444c56", bg=BG, font=("Segoe UI", 8)).pack(side="right")

        # ── Text widget ───────────────────────────────────────────────────────
        tf = tk.Frame(root, bg=BG)
        tf.pack(fill="both", expand=True)

        vsb = tk.Scrollbar(tf, bg="#21262d", troughcolor=BG, activebackground="#30363d")
        vsb.pack(side="right", fill="y")
        hsb = tk.Scrollbar(tf, orient="horizontal", bg="#21262d",
                           troughcolor=BG, activebackground="#30363d")
        hsb.pack(side="bottom", fill="x")

        txt = tk.Text(
            tf,
            bg=BG, fg=FG,
            font=("Consolas", 10),
            wrap="none",          # no word-wrap → full lines, horizontal scroll for wide content
            state="disabled",
            relief="flat",
            padx=12, pady=8,
            yscrollcommand=vsb.set,
            xscrollcommand=hsb.set,
            selectbackground="#264f78",
            insertbackground=FG,
            spacing1=1, spacing3=3,
        )
        txt.pack(fill="both", expand=True)
        vsb.config(command=txt.yview)
        hsb.config(command=txt.xview)

        # ── Tags ──────────────────────────────────────────────────────────────
        txt.tag_configure("ts",         foreground=MUTED,     font=("Consolas", 9))
        txt.tag_configure("tool_name",  foreground=ACCENT,    font=("Consolas", 11, "bold"))
        txt.tag_configure("arrow",      foreground="#444c56",  font=("Consolas", 10))
        txt.tag_configure("args_key",   foreground="#79c0ff",  font=("Consolas", 10))
        txt.tag_configure("args_val",   foreground=FG,         font=("Consolas", 10))
        txt.tag_configure("ok",         foreground=SUCCESS,    font=("Consolas", 10, "bold"))
        txt.tag_configure("err_lbl",    foreground=ERROR,      font=("Consolas", 10, "bold"))
        txt.tag_configure("err_msg",    foreground=ERROR,      font=("Consolas", 10))
        txt.tag_configure("result_key", foreground="#a5d6ff",  font=("Consolas", 10))
        txt.tag_configure("result_val", foreground=OUT_FG,     font=("Consolas", 10))
        txt.tag_configure("stdout_hdr", foreground=WARN,       font=("Consolas", 9, "italic"))
        txt.tag_configure("stdout_ln",  foreground="#c9d1d9",  font=("Consolas", 10))
        txt.tag_configure("separator",  foreground="#21262d",  font=("Consolas", 7))
        # Tag used to mark entire entry regions for click-to-copy
        # (each entry gets a unique tag like "entry_1", "entry_2", …)

        # ── State ─────────────────────────────────────────────────────────────
        call_count  = [0]
        err_count   = [0]
        auto_scroll = [True]
        entry_texts: dict[str, str] = {}   # tag → plain text of that entry
        entry_idx   = [0]
        # For appending stdout to the last open entry
        last_entry_tag = [None]
        last_entry_has_stdout = [False]

        # ── Helpers ───────────────────────────────────────────────────────────
        def _scroll_cb(*args):
            vsb.set(*args)
            # Pause auto-scroll when user scrolls up
            top, bot = float(args[0]), float(args[1])
            auto_scroll[0] = (bot >= 0.999)

        txt.configure(yscrollcommand=_scroll_cb)

        def _append(parts: list[tuple[str, str]], entry_tag: str | None = None):
            """Insert (text, tag) pairs. If entry_tag given, also adds that tag to the range."""
            txt.configure(state="normal")
            start = txt.index("end-1c")
            for text, tag in parts:
                if tag:
                    txt.insert("end", text, tag)
                else:
                    txt.insert("end", text)
            if entry_tag:
                txt.tag_add(entry_tag, start, "end-1c")
            if auto_scroll[0]:
                txt.see("end")
            txt.configure(state="disabled")

        def _append_to_entry(parts: list[tuple[str, str]], entry_tag: str):
            """Insert content AND extend the named entry tag to cover it."""
            txt.configure(state="normal")
            start = txt.index("end-1c")
            for text, tag in parts:
                if tag:
                    txt.insert("end", text, tag)
                else:
                    txt.insert("end", text)
            txt.tag_add(entry_tag, start, "end-1c")
            if auto_scroll[0]:
                txt.see("end")
            txt.configure(state="disabled")

        def _new_entry_tag() -> str:
            entry_idx[0] += 1
            tag = f"entry_{entry_idx[0]}"
            # Clicking anywhere in the entry copies it
            txt.tag_bind(tag, "<Button-1>", lambda e, t=tag: _copy_entry(t))
            txt.tag_configure(tag, background=BG)   # subtle hover handled below
            txt.tag_bind(tag, "<Enter>", lambda e, t=tag: txt.tag_configure(t, background="#161b22"))
            txt.tag_bind(tag, "<Leave>", lambda e, t=tag: txt.tag_configure(t, background=BG))
            return tag

        def _copy_entry(tag: str):
            text = entry_texts.get(tag, "")
            if text:
                root.clipboard_clear()
                root.clipboard_append(text)
                # Flash feedback in hint bar
                hint_var.set("✔ Copied to clipboard!")
                root.after(1800, lambda: hint_var.set("Click an entry to copy  |  Right-click for menu"))

        def _copy_selection():
            try:
                sel = txt.get(tk.SEL_FIRST, tk.SEL_LAST)
                root.clipboard_clear()
                root.clipboard_append(sel)
                hint_var.set("✔ Selection copied!")
                root.after(1800, lambda: hint_var.set("Click an entry to copy  |  Right-click for menu"))
            except tk.TclError:
                pass   # nothing selected

        def clear_view():
            txt.configure(state="normal")
            txt.delete("1.0", "end")
            txt.configure(state="disabled")
            call_count[0] = 0
            err_count[0]  = 0
            entry_texts.clear()
            entry_idx[0] = 0
            last_entry_tag[0] = None
            call_var.set("Calls: 0")
            err_var.set("Errors: 0")
            last_var.set("Last: —")

        clear_btn.configure(command=clear_view)

        # ── Right-click context menu ───────────────────────────────────────────
        ctx = tk.Menu(root, tearoff=0, bg="#21262d", fg=FG, activebackground="#264f78",
                      activeforeground=FG, relief="flat", bd=1)
        ctx.add_command(label="Copy Selected",    command=_copy_selection)
        ctx.add_command(label="Copy All",         command=lambda: (
            root.clipboard_clear(),
            root.clipboard_append(txt.get("1.0", "end")),
            hint_var.set("✔ All copied!"),
            root.after(1800, lambda: hint_var.set("Click an entry to copy  |  Right-click for menu")),
        ))
        ctx.add_separator()
        ctx.add_command(label="Clear",            command=clear_view)

        def _show_ctx(event):
            try:
                ctx.tk_popup(event.x_root, event.y_root)
            finally:
                ctx.grab_release()

        txt.bind("<Button-3>", _show_ctx)
        # Also support Ctrl+C
        txt.bind("<Control-c>", lambda e: _copy_selection())

        # ── Log tail thread ───────────────────────────────────────────────────
        def _tail():
            try:
                fpos = AGENT_LOG.stat().st_size
            except Exception:
                fpos = 0
            pending = ""

            while True:
                try:
                    if not AGENT_LOG.exists():
                        time.sleep(1)
                        continue
                    sz = AGENT_LOG.stat().st_size
                    if sz < fpos:
                        fpos = 0
                    if sz > fpos:
                        with open(str(AGENT_LOG), "r", encoding="utf-8", errors="replace") as f:
                            f.seek(fpos)
                            pending += f.read()
                            fpos = f.tell()
                        lines = pending.split("\n")
                        pending = lines[-1]
                        for ln in lines[:-1]:
                            root.after(0, lambda l=ln.rstrip(): _process(l))
                except Exception:
                    pass
                time.sleep(0.3)

        # ── Line processor ────────────────────────────────────────────────────
        def _process(line: str):
            if not line.strip():
                return

            ts_m = TIMESTAMP_RE.match(line)
            ts   = ts_m.group(1)[11:] if ts_m else ""

            # ── TOOL_CALL ──────────────────────────────────────────────
            if "[TOOL_CALL]" in line:
                idx     = line.index("[TOOL_CALL]")
                m       = TOOL_CALL_RE.match(line[idx:])
                if not m:
                    return
                tname   = m.group(1)
                args_js = m.group(2).strip()

                call_count[0] += 1
                call_var.set(f"Calls: {call_count[0]}")
                last_var.set(f"Last: {tname}")

                etag = _new_entry_tag()
                last_entry_tag[0]       = etag
                last_entry_has_stdout[0] = False

                # Build plain-text copy buffer
                try:
                    args_obj = json.loads(args_js)
                    args_pretty = json.dumps(args_obj, indent=2, ensure_ascii=False)
                except Exception:
                    args_pretty = args_js
                plain = f"▶ {tname}\n{args_pretty}\n"
                entry_texts[etag] = plain

                parts = [("─" * 72 + "\n", "separator")]
                parts += [(f"{ts}  ", "ts"), ("▶ ", "arrow"), (tname + "\n", "tool_name")]
                parts += _fmt_args(args_js)
                _append(parts, etag)
                return

            # ── TOOL_STDOUT ────────────────────────────────────────────
            if "[TOOL_STDOUT]" in line:
                idx = line.index("[TOOL_STDOUT]")
                m   = TOOL_STDOUT_RE.match(line[idx:])
                if not m:
                    return
                # tname = m.group(1)
                out_line = m.group(2)

                etag = last_entry_tag[0]
                if etag is None:
                    return

                # Print a "stdout" header once per entry
                if not last_entry_has_stdout[0]:
                    last_entry_has_stdout[0] = True
                    hdr_parts = [("  ┄ stdout ┄\n", "stdout_hdr")]
                    _append_to_entry(hdr_parts, etag)
                    entry_texts[etag] += "  ┄ stdout ┄\n"

                out_parts = [("  │ ", "stdout_hdr"), (out_line + "\n", "stdout_ln")]
                _append_to_entry(out_parts, etag)
                entry_texts[etag] += f"  │ {out_line}\n"
                return

            # ── TOOL_RESULT ────────────────────────────────────────────
            if "[TOOL_RESULT]" in line:
                idx = line.index("[TOOL_RESULT]")
                m   = TOOL_RESULT_RE.match(line[idx:])
                if not m:
                    return
                tname      = m.group(1)
                status_str = m.group(2)
                result_js  = m.group(3).strip()

                # Strip the trailing  (Xs) timing token from result_js
                result_js = re.sub(r"\s+\(\d+\.\d+s\)\s*$", "", result_js)

                etag = last_entry_tag[0]

                # Build plain copy text
                try:
                    res_obj    = json.loads(result_js)
                    res_pretty = json.dumps(res_obj, indent=2, ensure_ascii=False)
                except Exception:
                    res_pretty = result_js

                # Extract elapsed from original line
                elapsed_m = re.search(r"\((\d+\.\d+)s\)", line)
                elapsed_s = elapsed_m.group(0) if elapsed_m else ""

                if status_str == "ok":
                    hdr_parts = [(f"{ts}  ", "ts"), ("✔ OK ", "ok"),
                                 (f" {elapsed_s}\n", "ts")]
                    plain_hdr = f"✔ OK {elapsed_s}\n"
                else:
                    hdr_parts = [(f"{ts}  ", "ts"), ("✖ ERR ", "err_lbl"),
                                 (f" {elapsed_s}\n", "ts")]
                    plain_hdr = f"✖ ERR {elapsed_s}\n"

                res_fmt = _fmt_result(result_js)
                plain_res = "".join(t for t, _ in res_fmt)

                if etag:
                    _append_to_entry(hdr_parts + res_fmt, etag)
                    entry_texts[etag] += plain_hdr + plain_res
                else:
                    _append(hdr_parts + res_fmt)

                last_entry_tag[0] = None   # entry closed
                return

            # ── TOOL_ERROR ─────────────────────────────────────────────
            if "[TOOL_ERROR]" in line:
                idx = line.index("[TOOL_ERROR]")
                m   = TOOL_ERROR_RE.match(line[idx:])
                if not m:
                    return
                tname   = m.group(1)
                err_msg = m.group(2).strip()
                err_count[0] += 1
                err_var.set(f"Errors: {err_count[0]}")

                etag  = last_entry_tag[0]
                parts = [(f"{ts}  ", "ts"), ("✖ ERROR  ", "err_lbl"),
                         (f"{tname}: ", "tool_name"), (err_msg + "\n", "err_msg")]
                if etag:
                    _append_to_entry(parts, etag)
                    entry_texts[etag] += f"✖ ERROR {tname}: {err_msg}\n"
                else:
                    _append(parts)

                last_entry_tag[0] = None
                return

            # ── Server lifecycle lines ─────────────────────────────────
            if "LaptopMCP starting" in line or "session manager" in line.lower():
                suffix = line[20:].strip()
                _append([(f"\n{ts}  ℹ {suffix}\n", "args_key")])

        # ── Status dot refresh ────────────────────────────────────────────────
        def _refresh_dot():
            status_dot.configure(fg=SUCCESS if is_port_open(PORT) else ERROR)
            root.after(3000, _refresh_dot)

        # ── Bottom bar ────────────────────────────────────────────────────────
        bot = tk.Frame(root, bg=ENTRY_BG, pady=4)
        bot.pack(fill="x")
        tk.Label(bot, text=f"port {PORT}  |  F5 = clear  |  Ctrl+C = copy selection",
                 fg=MUTED, bg=ENTRY_BG, font=("Segoe UI", 8)).pack(side="left", padx=12)

        asc_var = tk.BooleanVar(value=True)
        def _toggle_asc():
            auto_scroll[0] = asc_var.get()
        tk.Checkbutton(bot, text="Auto-scroll", variable=asc_var, command=_toggle_asc,
                       bg=ENTRY_BG, fg=MUTED, selectcolor=ENTRY_BG,
                       activebackground=ENTRY_BG, activeforeground=FG,
                       font=("Segoe UI", 8), relief="flat").pack(side="right", padx=8)

        root.bind("<F5>", lambda e: clear_view())

        def _on_close():
            global _viewer_window
            with _viewer_lock:
                _viewer_window = None
            root.destroy()

        root.protocol("WM_DELETE_WINDOW", _on_close)

        threading.Thread(target=_tail, daemon=True).start()
        _refresh_dot()

        with _viewer_lock:
            _viewer_window = root

        root.mainloop()

        with _viewer_lock:
            _viewer_window = None

    threading.Thread(target=_build, daemon=True).start()


# ── Tray menu ─────────────────────────────────────────────────────────────────
def open_log(p):
    subprocess.Popen(["notepad.exe", str(p)], creationflags=subprocess.CREATE_NO_WINDOW)

def get_status_text():
    if is_port_open(PORT):
        return f"{DEVICE_NAME} MCP ● Running — https://{NGROK_DOMAIN}/mcp"
    return f"{DEVICE_NAME} MCP ✖ Stopped — click Restart Server"

def update_menu():
    if tray_icon:
        tray_icon.menu = build_menu()

def build_menu():
    return pystray.Menu(
        item(get_status_text(), lambda: None, enabled=False),
        pystray.Menu.SEPARATOR,
        item("▶  Restart Server",    lambda: threading.Thread(target=restart_server, daemon=True).start()),
        item("■  Stop Server",       lambda: threading.Thread(target=stop_server,    daemon=True).start()),
        pystray.Menu.SEPARATOR,
        item("🔍  Live Tool Viewer",  lambda icon, it: open_tool_viewer()),
        pystray.Menu.SEPARATOR,
        item("Open Server Log",      lambda: open_log(SERVER_LOG)),
        item("Open Agent Log",       lambda: open_log(AGENT_LOG)),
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
        name=f"{DEVICE_NAME.replace(' ', '')}MCP",
        icon=ICON_RED,
        title=f"{DEVICE_NAME} MCP ✖ Stopped",
        menu=build_menu(),
    )
    threading.Thread(target=start_server, daemon=True).start()
    threading.Thread(target=watchdog,     daemon=True).start()
    tray_icon.run()

if __name__ == "__main__":
    main()
