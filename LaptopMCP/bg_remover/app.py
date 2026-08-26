"""Background Remover — standalone Flask app, completely independent of LaptopMCP."""
import io, os, sys, threading, webbrowser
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

@app.route("/remove", methods=["POST"])
def remove():
    if "image" not in request.files:
        return jsonify({"error": "No image uploaded"}), 400
    f = request.files["image"]
    model = request.form.get("model", "u2net")
    try:
        from rembg import remove, new_session
        session = new_session(model)
        data = f.read()
        result = remove(data, session=session)
        return send_file(io.BytesIO(result), mimetype="image/png",
                         as_attachment=False, download_name="no-bg.png")
    except Exception as e:
        return jsonify({"error": str(e)}), 500

def open_browser():
    webbrowser.open("http://127.0.0.1:7788")

if __name__ == "__main__":
    threading.Timer(1.5, open_browser).start()
    app.run(port=7788, debug=False, use_reloader=False)
