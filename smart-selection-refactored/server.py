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
import io, os, sys, threading, urllib.request, time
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
    """No-cache for app JS/CSS/HTML. Long cache for SAM model files."""
    # SAM model files are immutable — give them a long cache life
    if request.path.startswith('/models/sam/'):
        resp.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
        resp.headers.pop('Pragma',  None)
        resp.headers.pop('Expires', None)
        return resp
    resp.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    resp.headers['Pragma']        = 'no-cache'
    resp.headers['Expires']       = '0'
    return resp

@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")

# ─────────────────────────────────────────────────────────────────────────────
# SAM model — local disk storage + download
# ─────────────────────────────────────────────────────────────────────────────
SAM_DIR = BASE / "models" / "sam" / "Xenova" / "sam-vit-base"
SAM_HF_BASE = "https://huggingface.co/Xenova/sam-vit-base/resolve/main"

SAM_FILES = [
    ("config.json",                                          "config.json"),
    ("preprocessor_config.json",                             "preprocessor_config.json"),
    ("onnx/vision_encoder_quantized.onnx",                   "onnx/vision_encoder_quantized.onnx"),
    ("onnx/prompt_encoder_mask_decoder_quantized.onnx",      "onnx/prompt_encoder_mask_decoder_quantized.onnx"),
]

# Download progress state (per-file)
_sam_download_state = {
    "running":   False,
    "progress":  {},   # filename → {"downloaded": int, "total": int, "done": bool, "error": str}
    "done":      False,
    "error":     None,
}

def _sam_all_present():
    for _, rel in SAM_FILES:
        if not (SAM_DIR / rel).exists():
            return False
    return True

def _download_sam_thread():
    global _sam_download_state
    SAM_DIR.mkdir(parents=True, exist_ok=True)
    (SAM_DIR / "onnx").mkdir(parents=True, exist_ok=True)

    try:
        for hf_path, local_rel in SAM_FILES:
            url      = f"{SAM_HF_BASE}/{hf_path}"
            dest     = SAM_DIR / local_rel
            fname    = local_rel

            if dest.exists():
                _sam_download_state["progress"][fname] = {"downloaded": dest.stat().st_size,
                                                          "total": dest.stat().st_size,
                                                          "done": True, "error": None}
                continue

            _sam_download_state["progress"][fname] = {"downloaded": 0, "total": 0,
                                                       "done": False, "error": None}
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=120) as resp:
                total = int(resp.headers.get("Content-Length", 0))
                _sam_download_state["progress"][fname]["total"] = total
                downloaded = 0
                chunk = 1024 * 256  # 256 KB chunks
                with open(dest, "wb") as f:
                    while True:
                        data = resp.read(chunk)
                        if not data:
                            break
                        f.write(data)
                        downloaded += len(data)
                        _sam_download_state["progress"][fname]["downloaded"] = downloaded

            _sam_download_state["progress"][fname]["done"]  = True
            _sam_download_state["progress"][fname]["total"] = downloaded

        _sam_download_state["done"]    = True
        _sam_download_state["running"] = False

    except Exception as e:
        _sam_download_state["error"]   = str(e)
        _sam_download_state["running"] = False


@app.route("/models/sam/status")
def sam_status():
    files = {}
    for _, rel in SAM_FILES:
        p = SAM_DIR / rel
        files[rel] = {"exists": p.exists(), "size": p.stat().st_size if p.exists() else 0}
    return jsonify({
        "all_present":   _sam_all_present(),
        "files":         files,
        "downloading":   _sam_download_state["running"],
        "progress":      _sam_download_state["progress"],
        "done":          _sam_download_state["done"],
        "error":         _sam_download_state["error"],
    })


@app.route("/models/sam/download", methods=["POST"])
def sam_download():
    global _sam_download_state
    if _sam_all_present():
        return jsonify({"status": "already_present"})
    if _sam_download_state["running"]:
        return jsonify({"status": "already_downloading"})

    # Reset state
    _sam_download_state = {"running": True, "progress": {}, "done": False, "error": None}
    t = threading.Thread(target=_download_sam_thread, daemon=True)
    t.start()
    return jsonify({"status": "started"})


@app.route("/models/sam/<path:filename>")
def sam_model_files(filename):
    """Serve SAM model files. Transformers.js requests paths like
    /models/sam/Xenova/sam-vit-base/config.json — we serve from models/sam/
    which contains the Xenova/sam-vit-base/ subdirectory."""
    models_sam_root = BASE / "models" / "sam"
    return send_from_directory(models_sam_root, filename)


# ─────────────────────────────────────────────────────────────────────────────
# SAM — server-side inference via ONNX (fast, no WASM)
# ─────────────────────────────────────────────────────────────────────────────
import numpy as np
from PIL import Image as PILImage

_sam_encoder_session  = None
_sam_decoder_session  = None
_sam_embedding_cache  = None   # { 'key': str, 'embedding': np.ndarray, 'orig_hw': (h,w) }

SAM_TARGET_SIZE = 1024   # SAM input resolution

def _load_sam_sessions():
    global _sam_encoder_session, _sam_decoder_session
    if _sam_encoder_session and _sam_decoder_session:
        return True
    try:
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 4
        opts.intra_op_num_threads = 4
        enc_path = SAM_DIR / "onnx" / "vision_encoder_quantized.onnx"
        dec_path = SAM_DIR / "onnx" / "prompt_encoder_mask_decoder_quantized.onnx"
        _sam_encoder_session = ort.InferenceSession(str(enc_path), sess_options=opts)
        _sam_decoder_session = ort.InferenceSession(str(dec_path), sess_options=opts)
        return True
    except Exception as e:
        print(f"[SAM] Failed to load ONNX sessions: {e}")
        return False

def _sam_preprocess(img_pil):
    """Resize image to SAM_TARGET_SIZE keeping aspect ratio, pad to square, normalize."""
    w, h = img_pil.size
    scale = SAM_TARGET_SIZE / max(h, w)
    new_h, new_w = int(round(h * scale)), int(round(w * scale))
    img_resized = img_pil.resize((new_w, new_h), PILImage.BILINEAR)

    # Pad to 1024x1024
    padded = PILImage.new("RGB", (SAM_TARGET_SIZE, SAM_TARGET_SIZE), (0, 0, 0))
    padded.paste(img_resized, (0, 0))

    # Normalize with SAM mean/std
    arr = np.array(padded).astype(np.float32)
    mean = np.array([123.675, 116.28,  103.53],  dtype=np.float32)
    std  = np.array([58.395,  57.12,   57.375],  dtype=np.float32)
    arr  = (arr - mean) / std
    # HWC → CHW → NCHW
    arr  = arr.transpose(2, 0, 1)[np.newaxis]
    return arr, scale, (h, w)


@app.route("/sam/encode", methods=["POST"])
def sam_encode():
    """Encode an image and cache the embedding. Returns a cache key."""
    if not _sam_all_present():
        return jsonify({"error": "SAM models not on disk"}), 503
    if not _load_sam_sessions():
        return jsonify({"error": "Failed to load SAM ONNX sessions"}), 500

    if "image" not in request.files:
        return jsonify({"error": "No image file"}), 400

    f = request.files["image"]
    try:
        img = PILImage.open(io.BytesIO(f.read())).convert("RGB")
    except Exception as e:
        return jsonify({"error": str(e)}), 400

    cache_key = f"{img.width}x{img.height}_{int(time.time()*1000)}"

    global _sam_embedding_cache
    if _sam_embedding_cache and _sam_embedding_cache["key"] == cache_key:
        return jsonify({"key": cache_key, "cached": True,
                        "orig_w": img.width, "orig_h": img.height})

    pixel_values, scale, orig_hw = _sam_preprocess(img)
    # Encoder outputs: image_embeddings, image_positional_embeddings
    enc_out = _sam_encoder_session.run(None, {"pixel_values": pixel_values})
    image_embeddings             = enc_out[0].astype(np.float32)
    image_positional_embeddings  = enc_out[1].astype(np.float32)

    _sam_embedding_cache = {
        "key":                          cache_key,
        "image_embeddings":             image_embeddings,
        "image_positional_embeddings":  image_positional_embeddings,
        "scale":                        scale,
        "orig_hw":                      orig_hw,
    }
    return jsonify({"key": cache_key, "cached": False,
                    "orig_w": img.width, "orig_h": img.height})


@app.route("/sam/decode", methods=["POST"])
def sam_decode():
    """Run SAM decoder with point prompts. Requires /sam/encode first."""
    global _sam_embedding_cache
    if not _sam_embedding_cache:
        return jsonify({"error": "No embedding cached. Call /sam/encode first."}), 400
    if not _load_sam_sessions():
        return jsonify({"error": "SAM sessions not loaded"}), 500

    data   = request.get_json(force=True)
    points = data.get("points", [])   # [{"x": px, "y": py, "label": 1|0}, ...]
    if not points:
        return jsonify({"error": "No points provided"}), 400

    cache   = _sam_embedding_cache
    scale   = cache["scale"]
    orig_h, orig_w = cache["orig_hw"]

    # Scale click coords from original image space → SAM 1024px input space
    # Shape: [batch=1, point_batch=1, N, 2]
    pt_coords = np.array(
        [[[ [p["x"] * scale, p["y"] * scale] for p in points ]]],
        dtype=np.float32
    )
    # Shape: [1, 1, N]
    pt_labels = np.array(
        [[[ p["label"] for p in points ]]],
        dtype=np.int64
    )

    iou_preds, low_res_masks = _sam_decoder_session.run(None, {
        "image_embeddings":             cache["image_embeddings"],
        "image_positional_embeddings":  cache["image_positional_embeddings"],
        "input_points":                 pt_coords,
        "input_labels":                 pt_labels,
    })

    # iou_preds: [1, 1, 3] — pick best mask
    best = int(np.argmax(iou_preds[0, 0]))
    mask = low_res_masks[0, 0, best]   # (256, 256) float logits

    print(f"[SAM decode] pts={[(p['x'],p['y']) for p in points]} scale={scale:.4f} "
          f"scaled_pts={[round(p['x']*scale,1) for p in points]} "
          f"iou={iou_preds[0,0].tolist()} best={best} "
          f"mask_shape={mask.shape} pos={(mask>0).sum()}", flush=True)

    # Resize mask: 256 → 1024 → crop to scaled region → resize to original
    mask_img   = PILImage.fromarray(mask, mode='F')
    mask_1024  = mask_img.resize((SAM_TARGET_SIZE, SAM_TARGET_SIZE), PILImage.BILINEAR)

    # Crop to actual image region (before padding)
    scaled_h = int(round(orig_h * scale))
    scaled_w = int(round(orig_w * scale))
    mask_crop = mask_1024.crop((0, 0, scaled_w, scaled_h))

    # Resize to original image dimensions
    mask_orig = mask_crop.resize((orig_w, orig_h), PILImage.BILINEAR)
    binary    = (np.array(mask_orig) > 0).astype(np.uint8)

    return jsonify({
        "mask":   binary.flatten().tolist(),
        "width":  orig_w,
        "height": orig_h,
        "iou":    float(iou_preds[0, 0, best]),
    })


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
# AI Object Removal — MI-GAN ONNX (fast, local CPU)
# ─────────────────────────────────────────────────────────────────────────────
_MIGAN_MODEL_PATH = r"C:\Users\Administrator\AppData\Roaming\Eagle\Plugins\ai-eraser\modules\ai-eraser\bin\migan_pipeline_v2.onnx"
_MIGAN_DILATE_PX  = 5
_migan_sess       = None

def _load_migan():
    global _migan_sess
    if _migan_sess:
        return _migan_sess
    try:
        import onnxruntime as ort
        _migan_sess = ort.InferenceSession(
            _MIGAN_MODEL_PATH,
            providers=["CUDAExecutionProvider", "CPUExecutionProvider"]
        )
        print(f"[MI-GAN] Loaded. Providers: {_migan_sess.get_providers()}")
        return _migan_sess
    except Exception as e:
        print(f"[MI-GAN] Failed to load: {e}")
        return None

# ─────────────────────────────────────────────────────────────────────────────
# AI Object Removal — LaMa (high quality, arbitrary sizes)
# ─────────────────────────────────────────────────────────────────────────────
_lama_model = None

def _load_lama():
    global _lama_model
    if _lama_model:
        return _lama_model
    try:
        from simple_lama_inpainting import SimpleLama
        _lama_model = SimpleLama()
        print("[LaMa] Model loaded.")
        return _lama_model
    except Exception as e:
        print(f"[LaMa] Failed to load: {e}")
        return None

def _run_migan(image_pil, mask_pil):
    from PIL import ImageFilter
    sess = _load_migan()
    if sess is None:
        raise RuntimeError("MI-GAN ONNX not available. Check model path.")

    img_arr    = np.array(image_pil, dtype=np.uint8)
    img_tensor = img_arr.transpose(2, 0, 1)[np.newaxis]

    mask_arr = np.array(mask_pil, dtype=np.uint8)
    dilated  = PILImage.fromarray((mask_arr > 10).astype(np.uint8) * 255, "L")
    dilated  = dilated.filter(ImageFilter.MaxFilter(size=_MIGAN_DILATE_PX * 2 + 1))
    model_mask  = (np.array(dilated, dtype=np.uint8) <= 10).astype(np.uint8) * 255
    mask_tensor = model_mask[np.newaxis, np.newaxis]

    print(f"[MI-GAN] {image_pil.width}×{image_pil.height}px, fill px: {(model_mask == 0).sum()}")
    result = sess.run(["result"], {"image": img_tensor, "mask": mask_tensor})[0]
    return PILImage.fromarray(result[0].transpose(1, 2, 0).astype(np.uint8), "RGB")

def _run_lama(image_pil, mask_pil):
    model = _load_lama()
    if model is None:
        raise RuntimeError("LaMa not available. Run: pip install simple-lama-inpainting")
    # Ensure mask matches image size — use NEAREST to keep clean binary edges
    if mask_pil.size != image_pil.size:
        mask_pil = mask_pil.resize(image_pil.size, PILImage.NEAREST)
    # Binarize cleanly — no dilation, LaMa handles its own edge blending internally
    mask_arr = np.array(mask_pil)
    mask_pil = PILImage.fromarray((mask_arr > 10).astype(np.uint8) * 255, "L")
    print(f"[LaMa] {image_pil.width}×{image_pil.height}px, mask px: {(mask_arr > 10).sum()}")
    return model(image_pil, mask_pil)

@app.route("/remove-object", methods=["POST"])
def remove_object():
    """
    AI Object Remover — supports 'model' form field: 'migan' (default) or 'lama'.
    Accepts multipart: image (PNG/JPG) + mask (PNG, white=remove).
    Returns inpainted PNG.
    """
    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "Both 'image' and 'mask' files required"}), 400

    model_name = request.form.get("model", "migan").lower().strip()

    try:
        t0        = time.time()
        image_pil = PILImage.open(io.BytesIO(request.files["image"].read())).convert("RGB")
        mask_pil  = PILImage.open(io.BytesIO(request.files["mask"].read())).convert("L")

        if model_name == "lama":
            out_pil = _run_lama(image_pil, mask_pil)
        else:
            out_pil = _run_migan(image_pil, mask_pil)

        elapsed = round(time.time() - t0, 2)
        print(f"[remove-object/{model_name}] Done in {elapsed}s")

        buf = io.BytesIO()
        out_pil.save(buf, format="PNG")
        buf.seek(0)
        resp = send_file(buf, mimetype="image/png", as_attachment=False, download_name="removed.png")
        resp.headers["X-Elapsed"]   = str(elapsed)
        resp.headers["X-Model"]     = model_name
        return resp

    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500

# ─────────────────────────────────────────────────────────────────────────────
# Generative Fill — proxies to NVIDIA machine (FLUX.1-Fill-dev)
# ─────────────────────────────────────────────────────────────────────────────
NVIDIA_INPAINT = "https://maternal-wolf-trophy.ngrok-free.dev/api/inpaint"

@app.route("/inpaint", methods=["POST"])
def inpaint():
    """
    Proxy to NVIDIA machine's FLUX inpaint API.
    Accepts same multipart form as the NVIDIA endpoint.
    Returns image/png from NVIDIA directly.
    """
    import urllib.request as _ur
    import urllib.parse

    image_file = request.files.get("image")
    mask_file  = request.files.get("mask")
    prompt     = request.form.get("prompt", "").strip()
    steps      = request.form.get("steps",    "28")
    guidance   = request.form.get("guidance", "30")
    seed       = request.form.get("seed",     "-1")

    if not image_file or not mask_file:
        return jsonify({"error": "image and mask files required"}), 400

    print(f"[/inpaint proxy] prompt={prompt[:60]} steps={steps} guid={guidance} seed={seed}", flush=True)

    try:
        # Re-encode as multipart to forward to NVIDIA
        import requests as req_lib
        files = {
            "image":    (image_file.filename or "image.png", image_file.read(), image_file.content_type or "image/png"),
            "mask":     (mask_file.filename  or "mask.png",  mask_file.read(),  mask_file.content_type  or "image/png"),
        }
        data = { "prompt": prompt, "steps": steps, "guidance": guidance, "seed": seed }

        print(f"[/inpaint proxy] → {NVIDIA_INPAINT}", flush=True)
        resp = req_lib.post(NVIDIA_INPAINT, files=files, data=data, timeout=300)
        print(f"[/inpaint proxy] ← status={resp.status_code} size={len(resp.content)}", flush=True)

        if resp.status_code != 200:
            try:    err = resp.json()
            except: err = {"error": f"NVIDIA server returned {resp.status_code}"}
            return jsonify(err), resp.status_code

        return send_file(
            io.BytesIO(resp.content),
            mimetype="image/png",
            download_name="fill_result.png",
        )

    except Exception as e:
        import traceback
        print(f"[/inpaint proxy] ERROR: {e}", flush=True)
        return jsonify({"error": str(e), "trace": traceback.format_exc()[-400:]}), 500

# ─────────────────────────────────────────────────────────────────────────────
# Static files — catch-all MUST be last so specific routes above take priority
# ─────────────────────────────────────────────────────────────────────────────
@app.route("/<path:filename>")
def static_files(filename):
    return send_from_directory(BASE, filename)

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
