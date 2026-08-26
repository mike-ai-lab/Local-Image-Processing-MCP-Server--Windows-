"""Background Studio — standalone Flask app."""
import io, os, sys, threading, webbrowser, zipfile
from pathlib import Path
from flask import Flask, request, send_file, jsonify, send_from_directory

BASE = Path(__file__).parent
app = Flask(__name__, static_folder=str(BASE), static_url_path="")


@app.route("/health")
def health():
    return jsonify({"status": "ok"})


@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")


def _do_remove(data: bytes, model: str) -> bytes:
    from rembg import remove, new_session
    session = new_session(model)
    return remove(data, session=session)


@app.route("/remove", methods=["POST"])
def remove_bg():
    if "image" not in request.files:
        return jsonify({"error": "No image uploaded"}), 400
    f = request.files["image"]
    model = request.form.get("model", "u2net")
    try:
        result = _do_remove(f.read(), model)
        return send_file(io.BytesIO(result), mimetype="image/png",
                         as_attachment=False, download_name="no-bg.png")
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/batch", methods=["POST"])
def batch():
    images = request.files.getlist("images")
    if not images:
        return jsonify({"error": "No images uploaded"}), 400
    model = request.form.get("model", "u2net")
    try:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for f in images:
                result = _do_remove(f.read(), model)
                name = Path(f.filename).stem + "-no-bg.png"
                zf.writestr(name, result)
        buf.seek(0)
        return send_file(buf, mimetype="application/zip",
                         as_attachment=True, download_name="results.zip")
    except Exception as e:
        return jsonify({"error": str(e)}), 500


def open_browser():
    webbrowser.open("http://127.0.0.1:7788")


if __name__ == "__main__":
    threading.Timer(1.5, open_browser).start()
    app.run(port=7788, debug=False, use_reloader=False)
