"""
inpaint_demo/server_demo.py
Standalone demo server — Optimized for lightweight, ultra-parallelized CPU Inpainting.
Run: python server_demo.py
Open: http://127.0.0.1:7791
"""
from __future__ import annotations
import io
import os
import sys
import threading
import time
import json
from pathlib import Path

from flask import Flask, request, send_file, jsonify, send_from_directory

try:
    from flask_cors import CORS
    _has_cors = True
except ImportError:
    _has_cors = False

BASE = Path(__file__).parent
app = Flask(__name__, static_folder=str(BASE), static_url_path="")
if _has_cors:
    CORS(app)

# ── MI-GAN (Existing Setup) ─────────────────────────────────────────────────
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


# ── LaMa ONNX CPU Optimization ──────────────────────────────────────────────
_LAMA_ONNX_PATH = os.path.join(BASE, "models", "big-lama.onnx")
_lama_ort_sess = None


def _load_lama_onnx():
    global _lama_ort_sess
    if _lama_ort_sess:
        return _lama_ort_sess
    if not os.path.exists(_LAMA_ONNX_PATH):
        print(f"[LaMa ONNX] Warning: File not found at {_LAMA_ONNX_PATH}")
        return None
    try:
        import onnxruntime as ort

        # Core CPU optimization parameters for OpenMP/AVX acceleration.
        opts = ort.SessionOptions()
        # Parallel workload configuration.
        opts.intra_op_num_threads = 4
        opts.inter_op_num_threads = 4
        opts.execution_mode = ort.ExecutionMode.ORT_PARALLEL
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        _lama_ort_sess = ort.InferenceSession(
            _LAMA_ONNX_PATH,
            sess_options=opts,
            providers=["CPUExecutionProvider"]
        )
        print("[LaMa ONNX] Engine active! Thread-optimized CPU pipeline initialized.")
        return _lama_ort_sess
    except Exception as e:
        print(f"[LaMa ONNX] Initialization Failure: {e}")
        return None


# ── Model Status Checker ─────────────────────────────────────────────────────
@app.route("/demo/models/status")
def demo_models_status():
    status = {}

    # MI-GAN Status
    migan_ok = Path(_MIGAN_PATH).exists()
    status["migan"] = {
        "available": migan_ok,
        "note": "ONNX file found" if migan_ok else f"ONNX not found at:\n{_MIGAN_PATH}"
    }

    # LaMa ONNX Status
    lama_onnx_ok = os.path.exists(_LAMA_ONNX_PATH)
    status["lama"] = {
        "available": lama_onnx_ok,
        "note": "Optimized ONNX file ready" if lama_onnx_ok else f"Missing model. Run export_lama.py first to create: {_LAMA_ONNX_PATH}"
    }

    # OpenCV Status
    try:
        import cv2
        status["cv2"] = {"available": True, "note": f"cv2 {cv2.__version__} ready"}
    except ImportError:
        status["cv2"] = {"available": False, "note": "Not installed — run: pip install opencv-python"}

    return jsonify(status)


# ── Image and Stream Utilities ───────────────────────────────────────────────
def _load_image_mask(req):
    from PIL import Image as PILImage
    import numpy as np

    img = PILImage.open(io.BytesIO(req.files["image"].read())).convert("RGB")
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
        img_tensor = img_arr.transpose(2, 0, 1)[np.newaxis]
        dilated = PILImage.fromarray(
            (mask_arr > 10).astype(np.uint8) * 255,
            "L"
        )
        dilated = dilated.filter(ImageFilter.MaxFilter(size=11))
        model_mask = (np.array(dilated, dtype=np.uint8) <= 10).astype(np.uint8) * 255
        mask_tensor = model_mask[np.newaxis, np.newaxis]
        result = sess.run(["result"], {"image": img_tensor, "mask": mask_tensor})[0]
        out = PILImage.fromarray(
            result[0].transpose(1, 2, 0).astype(np.uint8),
            "RGB"
        )
        elapsed = round(time.time() - t0, 2)
        print(f"[MI-GAN] Done in {elapsed}s")
        resp = _png_response(out)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


# ── Endpoint: LaMa (Optimized ONNX CPU Engine) ───────────────────────────────
@app.route("/demo/inpaint/lama", methods=["POST"])
def demo_lama():
    from PIL import Image as PILImage
    import numpy as np

    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "image + mask required"}), 400

    sess = _load_lama_onnx()
    if sess is None:
        return jsonify({"error": "LaMa ONNX model weights missing. Build via export_lama.py first."}), 503

    try:
        t0 = time.time()
        img, mask, img_arr, mask_arr = _load_image_mask(request)

        orig_w, orig_h = img.size

        # The verified LaMa ONNX export is fixed at 512x512 spatial resolution.
        # Preserve the original aspect ratio by fitting the image into a square,
        # padding the unused area, then restore the result to the original size.
        model_size = 512
        scale = min(model_size / orig_w, model_size / orig_h)
        work_w = max(1, round(orig_w * scale))
        work_h = max(1, round(orig_h * scale))

        from PIL import Image as PILImage
        work_img = PILImage.fromarray(img_arr, "RGB").resize(
            (work_w, work_h), PILImage.Resampling.LANCZOS
        )
        work_mask = PILImage.fromarray(mask_arr, "L").resize(
            (work_w, work_h), PILImage.Resampling.NEAREST
        )

        # Center-pad to the model's exact 512x512 input size.
        canvas_img = PILImage.new("RGB", (model_size, model_size), (0, 0, 0))
        canvas_mask = PILImage.new("L", (model_size, model_size), 0)
        offset_x = (model_size - work_w) // 2
        offset_y = (model_size - work_h) // 2
        canvas_img.paste(work_img, (offset_x, offset_y))
        canvas_mask.paste(work_mask, (offset_x, offset_y))

        img_arr = np.asarray(canvas_img, dtype=np.uint8)
        mask_arr = np.asarray(canvas_mask, dtype=np.uint8)

        # Preprocess: float32 [0, 1], NCHW.
        img_tensor = img_arr.transpose(2, 0, 1).astype(np.float32) / 255.0

        # LaMa mask: values > 10 explicitly require filling.
        mask_tensor = (mask_arr > 10).astype(np.float32)[np.newaxis, ...]

        # Batch dimension: [1, C, H, W].
        img_tensor = img_tensor[np.newaxis, ...]
        mask_tensor = mask_tensor[np.newaxis, ...]

        inputs = {
            "image": img_tensor,
            "mask": mask_tensor
        }

        ort_outputs = sess.run(["output"], inputs)[0]
        result_tensor = ort_outputs[0]

        # The verified Carve LaMa ONNX export returns uint8-range RGB values
        # (the exported model itself multiplies the final tensor by 255).
        result_arr = np.clip(
            result_tensor.transpose(1, 2, 0),
            0,
            255
        ).astype(np.uint8)

        # Remove the square padding and restore the original image dimensions.
        result_img = PILImage.fromarray(result_arr, "RGB")
        result_img = result_img.crop((
            offset_x,
            offset_y,
            offset_x + work_w,
            offset_y + work_h
        ))
        result_img = result_img.resize(
            (orig_w, orig_h), PILImage.Resampling.LANCZOS
        )

        out = result_img

        elapsed = round(time.time() - t0, 2)
        print(f"[LaMa ONNX] Done in {elapsed}s")

        resp = _png_response(out)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp

    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


# ── Endpoint: OpenCV (Telea + NS Classical) ──────────────────────────────────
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
    method = request.form.get("method", "telea")

    try:
        t0 = time.time()
        img, mask, img_arr, mask_arr = _load_image_mask(request)

        bgr = cv2.cvtColor(img_arr, cv2.COLOR_RGB2BGR)
        cv2_mask = (mask_arr > 10).astype(np.uint8) * 255

        flag = cv2.INPAINT_TELEA if method == "telea" else cv2.INPAINT_NS
        result_bgr = cv2.inpaint(bgr, cv2_mask, inpaintRadius=3, flags=flag)
        result_rgb = cv2.cvtColor(result_bgr, cv2.COLOR_BGR2RGB)
        out = PILImage.fromarray(result_rgb)

        elapsed = round(time.time() - t0, 2)
        print(f"[cv2/{method}] Done in {elapsed}s")
        resp = _png_response(out)
        resp.headers["X-Elapsed"] = str(elapsed)
        return resp
    except Exception as e:
        import traceback
        traceback.print_exc()
        return jsonify({"error": str(e)}), 500


# ── Server Init ──────────────────────────────────────────────────────────────
@app.route("/")
def index():
    return send_from_directory(BASE, "index.html")


@app.route("/<path:f>")
def static_f(f):
    return send_from_directory(BASE, f)


if __name__ == "__main__":
    print("=" * 50)
    print("  Inpaint Model Demo Server — ONNX Enhanced (CPU Optimized)")
    print("  URL : http://127.0.0.1:7791")
    print("  Press Ctrl+C to stop.")
    print("=" * 50)

    # Preload LaMa model in background thread.
    threading.Thread(target=_load_lama_onnx, daemon=True).start()
    app.run(host="127.0.0.1", port=7791, debug=False, use_reloader=False)
