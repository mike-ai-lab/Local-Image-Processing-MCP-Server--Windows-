import marshal, sys

pyc_path = r"C:\Users\Administrator\Local Image Processing MCP Server (Windows)\LaptopMCP\__pycache__\server.cpython-313.pyc"

with open(pyc_path, "rb") as f:
    f.read(16)
    code = marshal.loads(f.read())

def dump_code(co, indent=0):
    prefix = "  " * indent
    print(prefix + "=== " + co.co_name + " ===")
    strs = [c for c in co.co_consts if isinstance(c, str) and len(c) < 400]
    print(prefix + "CONSTS: " + repr(strs[:15]))
    print(prefix + "NAMES: " + repr(list(co.co_names[:30])))
    for c in co.co_consts:
        if hasattr(c, "co_name"):
            dump_code(c, indent+1)

dump_code(code)
