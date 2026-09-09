"""
inpaint_demo/server_demo.py
Standalone demo server — test multiple inpainting models side-by-side.
Run: python server_demo.py
Open: http://127.0.0.1:7791
"""
from __future__ import annotations
import io, os, sys, threading, time, json
from pathlib import Path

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

# ── MI-GAN (existing ONNX) ───────────────────────────────────────────────────
_MIGAN_PATH = r"C:\Users\Administrator\AppData\Roaming\Eagle\Plugins\ai-eraser\modules\ai-eraser\bin\migan_pipeline_v2.onnx"
_migan_sess = None

def _load_migan():
    global _migan_sess
    if _migan_sess:
        return _migan_sess
    try:
        import onnxruntime as ort
        _migan_sess = ort.InferenceSession(
            _MIGAN_PATH,
            providers=["CUDAExecutionProvider", "CPUExecutionProvider"]
        )
        print(f"[MI-GAN] Loaded. Providers: {_migan_sess.get_providers()}")
        return _migan_sess
    except Exception as e:
        print(f"[MI-GAN] Failed: {e}")
        return None

# ── LaMa (via simple_lama_inpainting or iopaint) ────────────────────────────
_lama_model = None

def _load_lama():
    global _lama_model
    if _lama_model:
        return _lama_model
    try:
        from simple_lama_inpainting import SimpleLama
        _lama_model = SimpleLama()
        print("[LaMa] Loaded via simple_lama_inpainting")
        return _lama_model
    except ImportError:
        pass
    try:
        # Fallback: iopaint model loader
        from iopaint.model import ModelManager
        _lama_model = ModelManager(name="lama", device="cpu")
        print("[LaMa] Loaded via iopaint")
        return _lama_model
    except ImportError:
        pass
    print("[LaMa] Not available — install: pip install simple-lama-inpainting")
    return None

# ── Model status ─────────────────────────────────────────────────────────────
@app.route("/demo/models/status")
def demo_models_status():
    import importlib
    status = {}

    # MI-GAN
    migan_ok = Path(_MIGAN_PATH).exists()
    status["migan"] = {
        "available": migan_ok,
        "note": "ONNX file found" if migan_ok else f"ONNX not found at:\n{_MIGAN_PATH}"
    }

    # LaMa
    has_simple_lama = importlib.util.find_spec("simple_lama_inpainting") is not None
    has_iopaint     = importlib.util.find_spec("iopaint") is not None
    status["lama"] = {
        "available": has_simple_lama or has_iopaint,
        "note": ("simple_lama_inpainting installed" if has_simple_lama
                 else "iopaint installed" if has_iopaint
                 else "Not installed — run: pip install simple-lama-inpainting")
    }

    # OpenCV (cv2 Telea)
    try:
        import cv2
        status["cv2"] = {"available": True, "note": f"cv2 {cv2.__version__} ready"}
    except ImportError:
        status["cv2"] = {"available": False, "note": "Not installed — run: pip install opencv-python"}

    return jsonify(status)

# ── Helpers ──────────────────────────────────────────────────────────────────
def _load_image_mask(req):
    from PIL import Image as PILImage
    import numpy as np
    img  = PILImage.open(io.BytesIO(req.files["image"].read())).convert("RGB")
    mask = PILImage.open(io.BytesIO(req.files["mask"].read())).convert("L")
    if mask.size != img.size:
        mask = mask.resize(img.size, PILImage.NEAREST)
    return img, mask, np.array(img), np.array(mask)

def _png_response(pil_img):
    buf = io.BytesIO()
    pil_img.save(buf, format="PNG")
    buf.seek(0)
    return send_file(buf, mimetype="image/png", download_name="result.png")

# ── Endpoint: MI-GAN ─────────────────────────────────────────────────────────
@app.route("/demo/inpaint/migan", methods=["POST"])
def demo_migan():
    from PIL import Image as PILImage, ImageFilter
    import numpy as np
    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "image + mask required"}), 400
    sess = _load_migan()
    if sess is None:
        return jsonify({"error": "MI-GAN ONNX not available"}), 503
    try:
        t0 = time.time()
        img, mask, img_arr, mask_arr = _load_image_mask(request)
        img_tensor  = img_arr.transpose(2,0,1)[np.newaxis]
        dilated = PILImage.fromarray((mask_arr > 10).astype(np.uint8)*255,"L")
        dilated = dilated.filter(ImageFilter.MaxFilter(size=11))
        model_mask  = (np.array(dilated,dtype=np.uint8) <= 10).astype(np.uint8)*255
        mask_tensor = model_mask[np.newaxis,np.newaxis]
        result = sess.run(["result"],{"image":img_tensor,"mask":mask_tensor})[0]
        out = PILImage.fromarray(result[0].transpose(1,2,0).astype(np.uint8),"RGB")
        elapsed = round(time.time()-t0, 2)
        print(f"[MI-GAN] Done in {elapsed}s")
        resp = _png_response(out)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"error": str(e)}), 500

# ── Endpoint: LaMa ───────────────────────────────────────────────────────────
@app.route("/demo/inpaint/lama", methods=["POST"])
def demo_lama():
    from PIL import Image as PILImage
    import numpy as np
    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "image + mask required"}), 400
    model = _load_lama()
    if model is None:
        return jsonify({"error": "LaMa not installed. Run: pip install simple-lama-inpainting"}), 503
    try:
        t0 = time.time()
        img, mask, _, _ = _load_image_mask(request)
        # simple_lama_inpainting expects PIL RGB + L mask (white=inpaint)
        result = model(img, mask)
        elapsed = round(time.time()-t0, 2)
        print(f"[LaMa] Done in {elapsed}s")
        resp = _png_response(result)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"error": str(e)}), 500

# ── Endpoint: OpenCV (Telea + NS) ────────────────────────────────────────────
@app.route("/demo/inpaint/cv2", methods=["POST"])
def demo_cv2():
    import numpy as np
    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "image + mask required"}), 400
    try:
        import cv2
    except ImportError:
        return jsonify({"error": "opencv-python not installed. Run: pip install opencv-python"}), 503
    from PIL import Image as PILImage

    method = request.form.get("method", "telea")  # telea | ns

    try:
        t0 = time.time()
        img, mask, img_arr, mask_arr = _load_image_mask(request)

        # cv2 uses BGR
        bgr      = cv2.cvtColor(img_arr, cv2.COLOR_RGB2BGR)
        cv2_mask = (mask_arr > 10).astype(np.uint8) * 255

        flag = cv2.INPAINT_TELEA if method == "telea" else cv2.INPAINT_NS
        result_bgr = cv2.inpaint(bgr, cv2_mask, inpaintRadius=3, flags=flag)
        result_rgb = cv2.cvtColor(result_bgr, cv2.COLOR_BGR2RGB)
        out = PILImage.fromarray(result_rgb)

        elapsed = round(time.time()-t0, 2)
        print(f"[cv2/{method}] Done in {elapsed}s")
        resp = _png_response(out)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp
    except Exception as e:
        import traceback; traceback.print_exc()
        return jsonify({"error": str(e)}), 500

# ── Static ────────────────────────────────────────────────────────────────────
@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")

@app.route("/<path:f>")
def static_f(f):
    return send_from_directory(BASE, f)

if __name__ == "__main__":
    print("=" * 50)
    print("  Inpaint Model Demo Server")
    print("  URL : http://127.0.0.1:7791")
    print("  Press Ctrl+C to stop.")
    print("=" * 50)
    # Preload MI-GAN in background so first request isn't slow
    threading.Thread(target=_load_migan, daemon=True).start()
    app.run(host="127.0.0.1", port=7791, debug=False, use_reloader=False)
