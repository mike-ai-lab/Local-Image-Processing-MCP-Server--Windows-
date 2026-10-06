"""
ImageMagick GUI Studio - Flask Backend
"""
import os, re, uuid, mimetypes, subprocess
from pathlib import Path
from flask import Flask, request, jsonify, send_file, send_from_directory

app = Flask(__name__, static_folder=".", static_url_path="")

UPLOAD_DIR = Path("./uploads")
OUTPUT_DIR = Path("./output")
UPLOAD_DIR.mkdir(exist_ok=True)
OUTPUT_DIR.mkdir(exist_ok=True)


def magick(*args):
    cmd = ["magick"] + [str(a) for a in args]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r.returncode == 0, r.stdout.strip(), r.stderr.strip()


def tmp_out(ext):
    return OUTPUT_DIR / f"{uuid.uuid4().hex}.{ext.lstrip('.')}"


def parse_identify(verbose):
    info = {}
    patterns = {
        "geometry":     r"Geometry:\s+(\S+)",
        "colorspace":   r"Colorspace:\s+(\S+)",
        "depth":        r"Depth:\s+(\S+)",
        "filesize":     r"Filesize:\s+(.+)",
        "format":       r"Format:\s+(\S+)",
        "resolution":   r"Resolution:\s+(\S+)",
        "camera_make":  r"exif:Make=(.+)",
        "camera_model": r"exif:Model=(.+)",
        "focal_length": r"exif:FocalLength=(.+)",
        "iso":          r"exif:ISOSpeedRatings=(.+)",
        "aperture":     r"exif:FNumber=(.+)",
        "exposure":     r"exif:ExposureTime=(.+)",
        "datetime":     r"exif:DateTime(?:Original)?=(.+)",
        "gps_lat":      r"exif:GPSLatitude=(.+)",
        "gps_lon":      r"exif:GPSLongitude=(.+)",
    }
    for key, pat in patterns.items():
        m = re.search(pat, verbose, re.IGNORECASE)
        if m:
            info[key] = m.group(1).strip()
    if "geometry" in info:
        gm = re.match(r"(\d+)x(\d+)", info["geometry"])
        if gm:
            info["width"]    = int(gm.group(1))
            info["height"]   = int(gm.group(2))
            info["geometry"] = f"{gm.group(1)}×{gm.group(2)}"  # strip +0+0 offset
    return info


def build_magick_args(src, ops, out):
    """Build the magick argument list from ops dict."""
    args = [src]

    w = ops.get("resize_w")
    h = ops.get("resize_h")
    if w or h:
        lock = ops.get("aspect_lock", True)
        if w and h and not lock:
            args += ["-resize", f"{w}x{h}!"]
        elif w and h:
            args += ["-resize", f"{w}x{h}"]
        elif w:
            args += ["-resize", str(w)]
        else:
            args += ["-resize", f"x{h}"]

    if ops.get("rotate"):
        args += ["-rotate", str(ops["rotate"])]

    flip = ops.get("flip")
    if flip == "h":
        args += ["-flop"]
    elif flip == "v":
        args += ["-flip"]

    bri = ops.get("brightness", 100)
    sat = ops.get("saturation", 100)
    hue = int(float(ops.get("hue", 0))) + 100
    if bri != 100 or sat != 100 or hue != 100:
        args += ["-modulate", f"{bri},{sat},{hue}"]

    con = ops.get("contrast", 100)
    if con != 100:
        factor = (con - 100) / 10
        if factor > 0:
            args += ["-sigmoidal-contrast", f"{factor}x50%"]
        else:
            args += ["+sigmoidal-contrast", f"{abs(factor)}x50%"]

    gamma = float(ops.get("gamma", 1.0))
    if gamma != 1.0:
        args += ["-gamma", str(gamma)]

    if ops.get("sharpen"):
        args += ["-sharpen", "0x1"]
    if ops.get("blur"):
        args += ["-blur", "0x2"]
    if ops.get("denoise"):
        args += ["-enhance", "-enhance"]
    if ops.get("autolevel"):
        args += ["-auto-level"]
    if ops.get("grayscale"):
        args += ["-colorspace", "Gray"]
    if ops.get("sepia"):
        args += ["-sepia-tone", "80%"]
    if ops.get("invert"):
        args += ["-negate"]

    args += ["-quality", str(ops.get("quality", 85))]
    args += [out]
    return args


# ── Routes ─────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return send_from_directory(".", "index.html")


@app.route("/upload", methods=["POST"])
def upload():
    if "file" not in request.files:
        return jsonify(error="No file provided"), 400
    f = request.files["file"]
    uid = uuid.uuid4().hex
    ext = Path(f.filename).suffix
    dest = UPLOAD_DIR / f"{uid}{ext}"
    f.save(dest)
    ok, out, _ = magick("identify", "-verbose", dest)
    info = parse_identify(out) if ok else {}
    info["filename"] = f.filename
    info["uid"] = uid
    info["path"] = str(dest)
    return jsonify(info)


@app.route("/process", methods=["POST"])
def process():
    data = request.json
    src = Path(data.get("path", ""))
    if not src.exists():
        return jsonify(error="Source file not found"), 404
    fmt = data.get("format", "jpg")
    out = tmp_out(fmt)
    ops = data.get("ops", {})
    args = build_magick_args(src, ops, out)
    ok, _, err = magick(*args)
    if not ok:
        return jsonify(error=err), 500
    ok2, ident, _ = magick("identify", "-verbose", out)
    info = parse_identify(ident) if ok2 else {}
    info["result_path"] = str(out)
    info["result_name"] = out.name
    return jsonify(info)


@app.route("/annotate", methods=["POST"])
def annotate():
    data = request.json
    src = Path(data["path"])
    fmt = src.suffix.lstrip(".")
    out = tmp_out(fmt)
    ok, _, err = magick(
        src,
        "-gravity", data.get("position", "SouthEast"),
        "-fill", data.get("color", "white"),
        "-font", data.get("font", "Arial"),
        "-pointsize", str(data.get("size", 32)),
        "-annotate", "+10+10", data.get("text", ""),
        out
    )
    if not ok:
        return jsonify(error=err), 500
    return jsonify(result_path=str(out), result_name=out.name)


@app.route("/strip-meta", methods=["POST"])
def strip_meta():
    src = Path(request.json["path"])
    fmt = src.suffix.lstrip(".")
    out = tmp_out(fmt)
    ok, _, err = magick(src, "-strip", out)
    if not ok:
        return jsonify(error=err), 500
    return jsonify(result_path=str(out), result_name=out.name)


@app.route("/metadata", methods=["POST"])
def metadata():
    src = Path(request.json["path"])
    ok, out, err = magick("identify", "-verbose", src)
    if not ok:
        return jsonify(error=err), 500
    return jsonify(raw=out, parsed=parse_identify(out))


@app.route("/to-pdf", methods=["POST"])
def to_pdf():
    paths = [Path(p) for p in request.json.get("paths", [])]
    if not paths:
        return jsonify(error="No files provided"), 400
    out = tmp_out("pdf")
    ok, _, err = magick(*paths, out)
    if not ok:
        return jsonify(error=err), 500
    return jsonify(result_path=str(out), result_name=out.name)


@app.route("/from-pdf", methods=["POST"])
def from_pdf():
    src = Path(request.json["path"])
    dpi = request.json.get("dpi", 150)
    fmt = request.json.get("format", "png")
    stem = uuid.uuid4().hex
    out_pattern = OUTPUT_DIR / f"{stem}-%04d.{fmt}"
    ok, _, err = magick("-density", str(dpi), src, "-quality", "90", out_pattern)
    if not ok:
        return jsonify(error=err), 500
    results = sorted(OUTPUT_DIR.glob(f"{stem}-*.{fmt}"))
    return jsonify(files=[r.name for r in results], count=len(results))


@app.route("/batch", methods=["POST"])
def batch():
    data = request.json
    paths = data.get("paths", [])
    ops = data.get("ops", {})
    fmt = data.get("format", "jpg")
    results = []
    errors = []
    for p in paths:
        src = Path(p)
        if not src.exists():
            errors.append({"path": p, "error": "File not found"})
            continue
        out = tmp_out(fmt)
        args = build_magick_args(src, ops, out)
        ok, _, err = magick(*args)
        if ok:
            results.append({"result_path": str(out), "result_name": out.name})
        else:
            errors.append({"path": p, "error": err})
    return jsonify(processed=len(results), errors=errors, results=results)


@app.route("/download/<filename>")
def download(filename):
    safe = Path(filename).name
    path = OUTPUT_DIR / safe
    if not path.exists():
        return "Not found", 404
    return send_file(path, as_attachment=True)


@app.route("/preview/<filename>")
def preview(filename):
    safe = Path(filename).name
    for base in [OUTPUT_DIR, UPLOAD_DIR]:
        p = base / safe
        if p.exists():
            mime = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
            return send_file(p, mimetype=mime)
    return "Not found", 404


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 7890))
    print(f"\n  ImageMagick GUI Studio  →  http://localhost:{port}\n")
    app.run(host="0.0.0.0", port=port, debug=False)
