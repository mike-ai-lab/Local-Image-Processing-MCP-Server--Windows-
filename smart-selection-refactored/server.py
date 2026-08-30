"""
server.py — All-in-one server for Selection Studio.
  - Serves the app static files (index.html, css/, js/)
  - Provides /remove  — background removal via rembg
  - Provides /health  — status ping
  - Provides /models/status — which models are cached on disk

Run:  python server.py
Open: http://127.0.0.1:7788

Uses rembg models already cached at ~/.rembg/models — no re-download.
"""
from __future__ import annotations
import io, os, sys
from pathlib import Path

# ── Point rembg at the existing model cache ───────────────────────────────────
# rembg looks for models at: $REMBG_HOME/models/<model_name>/
# The existing cache is at ~/.rembg  (models are in ~/.rembg/models/<name>/)
os.environ.setdefault("REMBG_HOME", str(Path.home() / ".rembg"))

from flask import Flask, request, send_file, jsonify, send_from_directory

try:
    from flask_cors import CORS
    _has_cors = True
except ImportError:
    _has_cors = False

BASE = Path(__file__).parent
app  = Flask(__name__, static_folder=str(BASE), static_url_path="")
if _has_cors:
    CORS(app)

# ─────────────────────────────────────────────────────────────────────────────
# Static files — serve the app itself
# ─────────────────────────────────────────────────────────────────────────────
@app.after_request
def no_cache(resp):
    """Send no-cache headers on every response so the browser always fetches
    fresh JS modules, CSS, and HTML. This prevents the ES module cache from
    serving stale code after updates."""
    resp.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    resp.headers['Pragma']        = 'no-cache'
    resp.headers['Expires']       = '0'
    return resp

@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")

@app.route("/<path:filename>")
def static_files(filename):
    return send_from_directory(BASE, filename)

# ─────────────────────────────────────────────────────────────────────────────
# Health
# ─────────────────────────────────────────────────────────────────────────────
@app.route("/health")
def health():
    return jsonify({"status": "ok"})

# start-bgserver is a no-op when already running as the combined server
@app.route("/start-bgserver", methods=["POST"])
def start_bgserver():
    return jsonify({"status": "already_running"})

# ─────────────────────────────────────────────────────────────────────────────
# Model availability
# ─────────────────────────────────────────────────────────────────────────────
KNOWN_MODELS = {
    "u2net":             "General",
    "isnet-general-use": "Quality",
    "u2net_human_seg":   "Portrait",
}

@app.route("/models/status")
def models_status():
    # Models live at $REMBG_HOME/models/<model_id>/<model_id>.onnx
    rembg_home = Path(os.environ.get("REMBG_HOME", str(Path.home() / ".rembg")))
    result = {}
    for model_id, label in KNOWN_MODELS.items():
        model_dir  = rembg_home / "models" / model_id
        has_onnx   = model_dir.exists() and any(model_dir.glob("*.onnx"))
        result[model_id] = {"label": label, "available": has_onnx}
    return jsonify(result)

# ─────────────────────────────────────────────────────────────────────────────
# Background removal
# ─────────────────────────────────────────────────────────────────────────────
@app.route("/remove", methods=["POST"])
def remove_bg():
    if "image" not in request.files:
        return jsonify({"error": "No image uploaded"}), 400

    f     = request.files["image"]
    model = request.form.get("model", "u2net")

    try:
        from rembg import remove, new_session
        session = new_session(model)
        result  = remove(f.read(), session=session)
        return send_file(
            io.BytesIO(result),
            mimetype="image/png",
            as_attachment=False,
            download_name="no-bg.png",
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 500

# ─────────────────────────────────────────────────────────────────────────────
# Generative Fill  (proxies to FLUX.1-Fill-dev running on this machine)
# ─────────────────────────────────────────────────────────────────────────────
@app.route("/inpaint", methods=["POST"])
def inpaint():
    """
    Accepts multipart form:
        image    — PNG/JPEG  (active layer pixels, full layer size)
        mask     — PNG       (white = fill region, black = keep)
        prompt   — str       (what to generate; blank = content-aware)
        steps    — int       (default 28)
        guidance — float     (default 30)
        seed     — int       (-1 = random)
    Returns the result as image/png.
    """
    import random

    image_file = request.files.get("image")
    mask_file  = request.files.get("mask")
    prompt     = request.form.get("prompt", "").strip()
    steps      = int(request.form.get("steps",    28))
    guidance   = float(request.form.get("guidance", 30))
    seed_val   = int(request.form.get("seed",     -1))

    if not image_file or not mask_file:
        return jsonify({"error": "image and mask files required"}), 400
    if seed_val == -1:
        seed_val = random.randint(0, 2**32 - 1)

    try:
        from PIL import Image
        import torch, sys

        img  = Image.open(io.BytesIO(image_file.read())).convert("RGB")
        mask = Image.open(io.BytesIO(mask_file.read())).convert("L")

        w, h  = img.size
        rw    = max(16, min(1024, (w // 16) * 16))
        rh    = max(16, min(1024, (h // 16) * 16))
        img_r  = img.resize((rw, rh),  Image.LANCZOS)
        mask_r = mask.resize((rw, rh), Image.NEAREST)

        # Reuse the pipeline cached in the Gradio process if available,
        # otherwise load it fresh (first call only).
        gradio_dir = str(BASE)
        if gradio_dir not in sys.path:
            sys.path.insert(0, gradio_dir)

        try:
            from gradio_app import _get_flux_fill
            pipe = _get_flux_fill()
        except Exception:
            FLUX_FILL = r"C:\Users\PC\.cache\huggingface\flux-fill-dev"
            from diffusers import FluxFillPipeline, PipelineQuantizationConfig
            qcfg = PipelineQuantizationConfig(
                quant_backend="bitsandbytes_4bit",
                quant_kwargs={"load_in_4bit": True, "bnb_4bit_quant_type": "nf4",
                              "bnb_4bit_compute_dtype": "bfloat16"},
                components_to_quantize=["transformer"],
            )
            pipe = FluxFillPipeline.from_pretrained(
                FLUX_FILL, quantization_config=qcfg, torch_dtype=torch.bfloat16
            )
            pipe.enable_model_cpu_offload()

        result_img = pipe(
            prompt=prompt or "seamlessly fill the masked region to match the surroundings",
            image=img_r,
            mask_image=mask_r,
            height=rh, width=rw,
            num_inference_steps=steps,
            guidance_scale=guidance,
            generator=torch.Generator("cuda").manual_seed(seed_val),
        ).images[0]

        # Composite result back at original resolution
        out = img.copy()
        out.paste(result_img.resize((w, h), Image.LANCZOS), (0, 0))

        buf = io.BytesIO()
        out.save(buf, format="PNG")
        buf.seek(0)
        return send_file(buf, mimetype="image/png", download_name="fill_result.png")

    except Exception as e:
        import traceback
        return jsonify({"error": str(e), "trace": traceback.format_exc()[-800:]}), 500

# ─────────────────────────────────────────────────────────────────────────────
# Entry point
# ─────────────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    print("=" * 54)
    print("  Selection Studio — BG Remove Server")
    print(f"  REMBG_HOME  : {os.environ['REMBG_HOME']}")
    print("  URL         : http://127.0.0.1:7790")
    print("  Press Ctrl+C to stop.")
    print("=" * 54)
    app.run(host="127.0.0.1", port=7790, debug=False, use_reloader=False)
