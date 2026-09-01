"""
MI-GAN Inpainting Server
Port 17432
"""

import base64
import io
import json
import numpy as np
from http.server import HTTPServer, BaseHTTPRequestHandler
from PIL import Image, ImageFilter
import onnxruntime as ort

MODEL_PATH = r"C:\Users\Administrator\AppData\Roaming\Eagle\Plugins\ai-eraser\modules\ai-eraser\bin\migan_pipeline_v2.onnx"
PORT       = 17432
MAX_SIZE   = 768
DILATE_PX  = 5

print("Loading MI-GAN...")
sess = ort.InferenceSession(MODEL_PATH, providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
print("Model loaded.")


def inpaint(image_pil: Image.Image, mask_pil: Image.Image) -> Image.Image:
    image_pil = image_pil.convert("RGB")
    mask_pil  = mask_pil.convert("L")
    orig_w, orig_h = image_pil.size

    # Dilate mask slightly for better edge blending
    mask_arr = np.array(mask_pil, dtype=np.uint8)
    dilated  = Image.fromarray((mask_arr > 10).astype(np.uint8) * 255, "L")
    dilated  = dilated.filter(ImageFilter.MaxFilter(size=DILATE_PX * 2 + 1))

    # MI-GAN: 255=keep, 0=fill → invert painted mask
    model_mask  = (np.array(dilated, dtype=np.uint8) <= 10).astype(np.uint8) * 255
    img_tensor  = np.array(image_pil, dtype=np.uint8).transpose(2, 0, 1)[np.newaxis]
    mask_tensor = model_mask[np.newaxis, np.newaxis]

    print(f"  Running MI-GAN {img_tensor.shape}, fill px: {(model_mask == 0).sum()}")
    result = sess.run(["result"], {"image": img_tensor, "mask": mask_tensor})[0]
    out = Image.fromarray(result[0].transpose(1, 2, 0).astype(np.uint8), "RGB")

    if scale < 1.0:
        out = out.resize((orig_w, orig_h), Image.LANCZOS)

    return out


class Handler(BaseHTTPRequestHandler):

    def do_GET(self):
        html_path = r"C:\Users\Administrator\Local Image Processing MCP Server (Windows)\migan_inpainter.html"
        try:
            with open(html_path, "rb") as f:
                content = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", len(content))
            self.end_headers()
            self.wfile.write(content)
        except FileNotFoundError:
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"MI-GAN server running. POST to /inpaint")

    def do_OPTIONS(self):
        self.send_response(200)
        self._cors()
        self.end_headers()

    def do_POST(self):
        if self.path != "/inpaint":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        body   = self.rfile.read(length)
        try:
            data      = json.loads(body)
            image_pil = Image.open(io.BytesIO(base64.b64decode(data["image"])))
            mask_pil  = Image.open(io.BytesIO(base64.b64decode(data["mask"])))
            print(f"Request: {image_pil.size[0]}×{image_pil.size[1]}px")

            result_pil = inpaint(image_pil, mask_pil)

            buf = io.BytesIO()
            result_pil.save(buf, format="PNG")
            resp = json.dumps({"result": base64.b64encode(buf.getvalue()).decode()}).encode()

            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", len(resp))
            self.end_headers()
            self.wfile.write(resp)
            print("  Done.")

        except Exception:
            import traceback
            msg = traceback.format_exc()
            print(msg)
            self.send_response(500)
            self._cors()
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(msg.encode())

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")

    def log_message(self, fmt, *args):
        print(f"[HTTP] {fmt % args}")


if __name__ == "__main__":
    server = HTTPServer(("localhost", PORT), Handler)
    print(f"\n✅ Ready at http://localhost:{PORT}\n")
    server.serve_forever()
