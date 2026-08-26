import marshal, sys, os
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

src_pycache = r"C:\Users\Administrator\Local Image Processing MCP Server (Windows)\LaptopMCP\src\__pycache__"

files = [
    "tools.cpython-313.pyc",
    "file_tools.cpython-313.pyc",
    "system_tools.cpython-313.pyc",
    "screen_tools.cpython-313.pyc",
    "gemini_tools.cpython-313.pyc",
    "vision_tools.cpython-313.pyc",
    "git_tools.cpython-313.pyc",
    "video_tools.cpython-313.pyc",
    "validation.cpython-313.pyc",
    "config.cpython-313.pyc",
    "log_setup.cpython-313.pyc",
    "max_bridge.cpython-313.pyc",
    "process.cpython-313.pyc",
    "imagemagick.cpython-313.pyc",
    "ffmpeg.cpython-313.pyc",
    "image_vision.cpython-313.pyc",
]

def dump_code(co, indent=0):
    prefix = "  " * indent
    print(prefix + "=== " + co.co_name + " ===")
    strs = [c for c in co.co_consts if isinstance(c, str) and len(c) < 500]
    print(prefix + "CONSTS: " + repr(strs[:20]))
    print(prefix + "NAMES: " + repr(list(co.co_names[:30])))
    for c in co.co_consts:
        if hasattr(c, "co_name"):
            dump_code(c, indent+1)

for fname in files:
    fpath = os.path.join(src_pycache, fname)
    if not os.path.exists(fpath):
        print(f"\n### MISSING: {fname}")
        continue
    print(f"\n{'='*60}")
    print(f"### FILE: {fname}")
    print(f"{'='*60}")
    with open(fpath, "rb") as f:
        f.read(16)
        code = marshal.loads(f.read())
    dump_code(code)
