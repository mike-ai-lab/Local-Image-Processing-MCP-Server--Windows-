"""Background Studio — standalone Flask app."""
from __future__ import annotations
import io, base64, json, os, sys, threading, time, uuid, webbrowser, zipfile
from pathlib import Path
from flask import Flask, request, send_file, jsonify, send_from_directory

BASE = Path(__file__).parent
TMP  = BASE / ".tmp_ai"
TMP.mkdir(exist_ok=True)

app = Flask(__name__, static_folder=str(BASE), static_url_path="")

# ── NVIDIA MCP config ────────────────────────────────────────────────────────
NVIDIA_MCP_URL = "https://pectin-parting-caution.ngrok-free.dev/mcp"
NVIDIA_TIMEOUT = 180

# ── HuggingFace Inference API config ─────────────────────────────────────────
HF_TOKEN       = os.environ.get("HF_TOKEN", "")
HF_FILL_MODEL  = "black-forest-labs/FLUX.1-Fill-dev"
HF_API_TIMEOUT = 120

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _health():
    return jsonify({"status": "ok"})

def _call_nvidia_mcp(tool: str, arguments: dict, timeout: int = NVIDIA_TIMEOUT) -> dict:
    """
    Call a tool on the NVIDIA PC's MCP server via HTTP/SSE POST.
    Returns the parsed result dict, or raises on error.
    """
    import requests, uuid as _uuid

    session_id = str(_uuid.uuid4()).replace("-", "")

    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }

    # Step 1 — initialise session
    init_payload = {
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "BgStudio", "version": "1.0"},
        },
    }
    resp = requests.post(NVIDIA_MCP_URL, json=init_payload, headers=headers, timeout=10)
    resp.raise_for_status()
    # Extract session cookie/header from response
    session_url = NVIDIA_MCP_URL  # streamable-http reuses same URL

    # Step 2 — call tool
    call_payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }
    resp2 = requests.post(
        session_url, json=call_payload, headers=headers,
        timeout=timeout, stream=True,
        cookies=resp.cookies,
    )
    resp2.raise_for_status()

    # Parse SSE or plain JSON response
    content_type = resp2.headers.get("content-type", "")
    if "text/event-stream" in content_type:
        for line in resp2.iter_lines():
            if not line:
                continue
            text = line.decode("utf-8") if isinstance(line, bytes) else line
            if text.startswith("data:"):
                data = text[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    msg = json.loads(data)
                    if "result" in msg:
                        return _extract_tool_result(msg["result"])
                    if "error" in msg:
                        raise RuntimeError(msg["error"].get("message", str(msg["error"])))
                except json.JSONDecodeError:
                    pass
        raise RuntimeError("No result received from NVIDIA MCP")
    else:
        msg = resp2.json()
        if "result" in msg:
            return _extract_tool_result(msg["result"])
        if "error" in msg:
            raise RuntimeError(msg["error"].get("message", str(msg["error"])))
        raise RuntimeError("Unexpected response from NVIDIA MCP")


def _extract_tool_result(result) -> dict:
    """Extract dict from MCP tool result (handles content array or direct dict)."""
    if isinstance(result, dict):
        # Direct result
        if "content" in result:
            for item in result["content"]:
                if item.get("type") == "text":
                    try:
                        return json.loads(item["text"])
                    except Exception:
                        return {"text": item["text"]}
        return result
    if isinstance(result, list):
        for item in result:
            if isinstance(item, dict) and item.get("type") == "text":
                try:
                    return json.loads(item["text"])
                except Exception:
                    return {"text": item["text"]}
    return {"raw": result}


def _fetch_nvidia_file(url_or_path: str) -> bytes:
    """Fetch the result file from NVIDIA — either via ngrok URL or by reading path."""
    import requests
    if url_or_path.startswith("http"):
        r = requests.get(url_or_path, timeout=60)
        r.raise_for_status()
        return r.content
    raise ValueError(f"Cannot fetch: {url_or_path}")


def _nvidia_status_check() -> bool:
    """Quick connectivity check — returns True if NVIDIA MCP is reachable."""
    try:
        import requests
        r = requests.get(
            NVIDIA_MCP_URL,
            headers={"Accept": "application/json"},
            timeout=4,
        )
        return r.status_code in (200, 202)
    except Exception:
        return False

# ---------------------------------------------------------------------------
# Routes — core
# ---------------------------------------------------------------------------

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

# ---------------------------------------------------------------------------
# Routes — NVIDIA AI proxy
# ---------------------------------------------------------------------------

@app.route("/api/nvidia/status")
def nvidia_status():
    online = _nvidia_status_check()
    return jsonify({"online": online})


def _save_upload_tmp(file_storage) -> Path:
    ext = Path(file_storage.filename).suffix or ".png"
    p = TMP / f"{uuid.uuid4().hex}{ext}"
    file_storage.save(str(p))
    return p


@app.route("/api/nvidia/denoise", methods=["POST"])
def nvidia_denoise():
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    tmp_in = _save_upload_tmp(request.files["image"])
    strength = request.form.get("strength", "medium")
    try:
        result = _call_nvidia_mcp("ai_denoise", {
            "input_file":  str(tmp_in),
            "output_file": "",
            "strength":    strength,
        })
        # Result contains output_file (local NVIDIA path) + optionally a public URL
        out_url = result.get("public_url") or result.get("output_url")
        out_path = result.get("output_file", "")
        if not out_url:
            # Try to construct ngrok URL from path
            raise RuntimeError(f"No public URL returned. Result: {result}")
        img_bytes = _fetch_nvidia_file(out_url)
        return send_file(io.BytesIO(img_bytes), mimetype="image/jpeg",
                         download_name="denoised.jpg")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        try: tmp_in.unlink()
        except: pass


@app.route("/api/nvidia/upscale", methods=["POST"])
def nvidia_upscale():
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    tmp_in = _save_upload_tmp(request.files["image"])
    scale  = int(request.form.get("scale", 4))
    model  = request.form.get("model", "4x-UltraSharp")
    try:
        result = _call_nvidia_mcp("ai_upscale", {
            "input_file":  str(tmp_in),
            "output_file": "",
            "scale":       scale,
            "model":       model,
        })
        out_url = result.get("public_url") or result.get("output_url")
        if not out_url:
            raise RuntimeError(f"No public URL returned. Result: {result}")
        img_bytes = _fetch_nvidia_file(out_url)
        info = {
            "model":             result.get("model", model),
            "device":            result.get("device", "cuda"),
            "input_resolution":  result.get("input_resolution", "?"),
            "output_resolution": result.get("output_resolution", "?"),
        }
        return send_file(
            io.BytesIO(img_bytes), mimetype="image/jpeg",
            download_name="upscaled.jpg",
            response_class=app.response_class,
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        try: tmp_in.unlink()
        except: pass


@app.route("/api/nvidia/pipeline", methods=["POST"])
def nvidia_pipeline():
    if "image" not in request.files:
        return jsonify({"error": "No image"}), 400
    tmp_in   = _save_upload_tmp(request.files["image"])
    strength = request.form.get("strength", "medium")
    scale    = int(request.form.get("scale", 4))
    model    = request.form.get("model", "4x-UltraSharp")
    try:
        result = _call_nvidia_mcp("ai_process_pipeline", {
            "input_file":       str(tmp_in),
            "output_file":      "",
            "denoise_strength": strength,
            "upscale":          scale,
            "model":            model,
        })
        out_url = result.get("public_url") or result.get("output_url")
        if not out_url:
            raise RuntimeError(f"No public URL returned. Result: {result}")
        img_bytes = _fetch_nvidia_file(out_url)
        return send_file(io.BytesIO(img_bytes), mimetype="image/jpeg",
                         download_name="pipeline_result.jpg")
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    finally:
        try: tmp_in.unlink()
        except: pass

# ---------------------------------------------------------------------------
# Routes — HuggingFace Cloud Inpainting
# ---------------------------------------------------------------------------

@app.route("/api/hf/status")
def hf_status():
    token = request.args.get("token") or HF_TOKEN
    if not token:
        return jsonify({"ok": False, "error": "No HF_TOKEN set"})
    try:
        import requests as req
        r = req.get(
            "https://huggingface.co/api/whoami",
            headers={"Authorization": f"Bearer {token}"},
            timeout=6,
        )
        if r.status_code == 200:
            data = r.json()
            return jsonify({"ok": True, "user": data.get("name", "?")})
        return jsonify({"ok": False, "error": f"HTTP {r.status_code}"})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


@app.route("/api/hf/set_token", methods=["POST"])
def hf_set_token():
    global HF_TOKEN
    data = request.get_json(force=True)
    token = (data or {}).get("token", "").strip()
    if not token:
        return jsonify({"error": "Empty token"}), 400
    HF_TOKEN = token
    return jsonify({"ok": True})


@app.route("/api/hf/inpaint", methods=["POST"])
def hf_inpaint():
    """
    Accepts: image (file), mask (file), prompt (str)
    Sends to HuggingFace Inference API → FLUX.1-Fill-dev
    Returns: result image bytes
    """
    token = HF_TOKEN
    if not token:
        return jsonify({"error": "HF_TOKEN not set. Add it in Settings."}), 400

    if "image" not in request.files or "mask" not in request.files:
        return jsonify({"error": "image and mask files required"}), 400

    prompt = request.form.get("prompt", "")
    if not prompt.strip():
        return jsonify({"error": "prompt is required for FLUX Fill"}), 400

    img_bytes  = request.files["image"].read()
    mask_bytes = request.files["mask"].read()

    try:
        import requests as req
        from PIL import Image

        # FLUX.1-Fill-dev expects image + mask as base64 in JSON body
        img_b64  = base64.b64encode(img_bytes).decode()
        mask_b64 = base64.b64encode(mask_bytes).decode()

        payload = {
            "inputs": prompt,
            "parameters": {
                "image":            img_b64,
                "mask_image":       mask_b64,
                "num_inference_steps": 28,
                "guidance_scale":   30,    # FLUX Fill uses higher CFG (28-35)
                "strength":         0.95,
            }
        }

        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type":  "application/json",
            "Accept":        "image/png",
        }

        api_url = f"https://api-inference.huggingface.co/models/{HF_FILL_MODEL}"
        resp = req.post(api_url, json=payload, headers=headers, timeout=HF_API_TIMEOUT)

        if resp.status_code == 503:
            # Model loading — parse estimated time
            try:
                err = resp.json()
                wait = err.get("estimated_time", 30)
                return jsonify({"error": f"Model loading on HF servers, retry in ~{wait:.0f}s", "retry": True}), 503
            except Exception:
                return jsonify({"error": "Model loading, retry in ~30s", "retry": True}), 503

        if resp.status_code != 200:
            try:
                err = resp.json()
            except Exception:
                err = {"message": resp.text[:200]}
            return jsonify({"error": err.get("error") or err.get("message") or f"HTTP {resp.status_code}"}), 500

        # Response is raw image bytes
        result_bytes = resp.content
        return send_file(
            io.BytesIO(result_bytes),
            mimetype="image/png",
            download_name="fill_result.png",
        )

    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def open_browser():
    webbrowser.open("http://127.0.0.1:7788")


if __name__ == "__main__":
    threading.Timer(1.5, open_browser).start()
    app.run(port=7788, debug=False, use_reloader=False)
