"""
AI Image Processing Studio — RTX 5070
Tab 1: Denoise + Upscale (ESRGAN)
Tab 2: Remove / Generative Fill (LaMa + SD Inpaint)
"""
import sys, os, types
from pathlib import Path

os.chdir(Path(__file__).parent)
sys.path.insert(0, str(Path(__file__).parent / "src"))

def _patch():
    try:
        import torchvision.transforms.functional_tensor
    except ModuleNotFoundError:
        import torchvision.transforms.functional as F, types as t
        shim = t.ModuleType("torchvision.transforms.functional_tensor")
        for n in dir(F): setattr(shim, n, getattr(F, n))
        sys.modules["torchvision.transforms.functional_tensor"] = shim
_patch()

import gradio as gr
from ai_process import ai_denoise, ai_upscale, ai_process_pipeline, COMMUNITY_MODELS

OUTPUT_DIR = Path(__file__).parent / "gradio_outputs"
OUTPUT_DIR.mkdir(exist_ok=True)

MODEL_CHOICES = [cfg["label"] for cfg in COMMUNITY_MODELS.values()]
MODEL_KEY_MAP  = {cfg["label"]: key for key, cfg in COMMUNITY_MODELS.items()}

# ---------------------------------------------------------------------------
# CSS — Gradio 6 compatible selectors
# ---------------------------------------------------------------------------
CSS = """
/* Base */
body, .gradio-container, .main, .wrap {
    background: #0f0f0f !important;
    color: #e0e0e0 !important;
    font-family: 'Inter', 'Segoe UI', system-ui, sans-serif !important;
}

/* Header */
#app-header {
    text-align: center;
    padding: 24px 0 16px;
    border-bottom: 1px solid #222;
    margin-bottom: 20px;
}
#app-header h1 { font-size: 20px; font-weight: 700; color: #fff; margin: 0 0 4px; letter-spacing: 0.06em; }
#app-header p  { font-size: 11px; color: #444; letter-spacing: 0.1em; text-transform: uppercase; margin: 0; }

/* Tabs */
.tab-nav { border-bottom: 1px solid #222 !important; }
.tab-nav button {
    background: transparent !important;
    color: #555 !important;
    border: none !important;
    border-bottom: 2px solid transparent !important;
    font-size: 12px !important;
    font-weight: 600 !important;
    letter-spacing: 0.08em !important;
    text-transform: uppercase !important;
    padding: 10px 20px !important;
    transition: color 0.15s, border-color 0.15s !important;
}
.tab-nav button:hover { color: #aaa !important; }
.tab-nav button.selected {
    color: #a78bfa !important;
    border-bottom-color: #7c3aed !important;
}

/* Panels */
.block { background: #161616 !important; border: 1px solid #222 !important; border-radius: 10px !important; }

/* Labels */
label > span:first-child, .block > label > span {
    font-size: 10px !important;
    font-weight: 600 !important;
    letter-spacing: 0.1em !important;
    text-transform: uppercase !important;
    color: #555 !important;
}

/* Inputs / textareas */
input[type=text], textarea, .wrap input {
    background: #1a1a1a !important;
    border: 1px solid #2a2a2a !important;
    color: #e0e0e0 !important;
    border-radius: 6px !important;
}
input[type=text]:focus, textarea:focus {
    border-color: #7c3aed !important;
    outline: none !important;
}

/* Dropdown */
.dropdown, select {
    background: #1a1a1a !important;
    border: 1px solid #2a2a2a !important;
    color: #e0e0e0 !important;
    border-radius: 6px !important;
}

/* Radio buttons */
input[type=radio] { accent-color: #7c3aed !important; }
.radio-group label, fieldset label {
    color: #ccc !important;
    font-size: 13px !important;
}

/* Upload zone */
.upload-container {
    background: #111 !important;
    border: 2px dashed #2a2a2a !important;
    border-radius: 10px !important;
}

/* ALL buttons base */
button {
    cursor: pointer !important;
    transition: all 0.15s ease !important;
}

/* Primary action button */
button.primary, button[variant="primary"], #process-btn, #inpaint-btn {
    background: linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%) !important;
    border: none !important;
    color: #ffffff !important;
    font-size: 14px !important;
    font-weight: 700 !important;
    letter-spacing: 0.06em !important;
    border-radius: 8px !important;
    padding: 12px 24px !important;
    min-height: 48px !important;
    box-shadow: 0 4px 15px rgba(124, 58, 237, 0.3) !important;
}
button.primary:hover, button[variant="primary"]:hover, #process-btn:hover, #inpaint-btn:hover {
    background: linear-gradient(135deg, #6d28d9 0%, #4338ca 100%) !important;
    box-shadow: 0 6px 20px rgba(124, 58, 237, 0.5) !important;
    transform: translateY(-1px) !important;
}
button.primary:active, button[variant="primary"]:active, #process-btn:active, #inpaint-btn:active {
    transform: translateY(0px) !important;
    box-shadow: 0 2px 8px rgba(124, 58, 237, 0.3) !important;
}

/* Secondary buttons */
button.secondary {
    background: #1e1e1e !important;
    border: 1px solid #333 !important;
    color: #ccc !important;
    border-radius: 6px !important;
}
button.secondary:hover {
    background: #252525 !important;
    border-color: #555 !important;
    color: #fff !important;
}

/* File download button */
.file-preview { background: #1a1a1a !important; border-color: #2a2a2a !important; border-radius: 8px !important; }

/* Log / info box */
#log-box textarea {
    background: #0a0a0a !important;
    border-color: #1a1a1a !important;
    color: #6ee7b7 !important;
    font-family: 'Consolas', 'JetBrains Mono', monospace !important;
    font-size: 12px !important;
    line-height: 1.6 !important;
}

/* Image components */
.image-container { background: #111 !important; border-radius: 10px !important; }

/* Divider */
hr { border: none !important; border-top: 1px solid #1e1e1e !important; margin: 14px 0 !important; }

/* Hide gradio footer */
footer, .built-with { display: none !important; }
"""

# ---------------------------------------------------------------------------
# Tab 1 — Enhance (Denoise + Upscale)
# ---------------------------------------------------------------------------
def run_enhance(input_path, mode, denoise_strength, model_label, output_scale):
    if not input_path:
        return None, None, "⚠  Drop an image first."
    src = Path(input_path)
    model_key = MODEL_KEY_MAP.get(model_label, "4x-UltraSharp")
    dst = OUTPUT_DIR / f"{src.stem}_{model_key}_x{output_scale}{src.suffix}"
    try:
        if mode == "Denoise only":
            r = ai_denoise(src, dst, strength=denoise_strength)
            info = f"✓ DENOISE\n  Method  : {r['method']}\n  Strength: {denoise_strength}"
        elif mode == "Upscale only":
            r = ai_upscale(src, dst, scale=output_scale, model=model_key)
            info = f"✓ UPSCALE\n  Model : {model_key}\n  Device: {r['device']}\n  {r['input_resolution']} → {r['output_resolution']}"
        else:
            r = ai_process_pipeline(src, dst, denoise_strength=denoise_strength, upscale=output_scale, model=model_key)
            u = r["upscale"]
            info = f"✓ PIPELINE\n  Denoise : {r['denoise']['method']} ({denoise_strength})\n  Upscale : {model_key} ×{output_scale} [{u['device']}]\n  {u['input_resolution']} → {u['output_resolution']}"
        return str(dst), str(dst), info
    except Exception as e:
        return None, None, f"✗ ERROR\n  {e}"

# ---------------------------------------------------------------------------
# Tab 2 — Remove / Generative Fill
# ---------------------------------------------------------------------------
_lama = None
_sd_pipe = None

def _get_lama():
    global _lama
    if _lama is None:
        from simple_lama_inpainting import SimpleLama
        _lama = SimpleLama()
    return _lama

def _get_sd():
    global _sd_pipe
    if _sd_pipe is None:
        import torch
        from diffusers import StableDiffusionInpaintPipeline
        _sd_pipe = StableDiffusionInpaintPipeline.from_pretrained(
            "runwayml/stable-diffusion-inpainting",
            torch_dtype=torch.float16,
            safety_checker=None,
        ).to("cuda")
        _sd_pipe.enable_attention_slicing()
    return _sd_pipe

def run_inpaint(composite, inpaint_mode, prompt):
    """
    composite: dict with 'background' (PIL) and 'layers' (list of PIL masks)
    """
    if composite is None:
        return None, None, "⚠  Upload an image and draw a mask."
    try:
        from PIL import Image
        import numpy as np

        bg = composite.get("background")
        layers = composite.get("layers", [])

        if bg is None:
            return None, None, "⚠  No background image found."

        # Build mask from drawn layer
        if layers:
            mask_arr = np.array(layers[0].convert("L"))
            mask_arr = (mask_arr > 10).astype(np.uint8) * 255
            mask = Image.fromarray(mask_arr, "L")
        else:
            return None, None, "⚠  Draw a mask over the area to remove/fill."

        img = bg.convert("RGB")
        dst = OUTPUT_DIR / f"inpaint_result.png"

        if inpaint_mode == "Remove (LaMa)":
            lama = _get_lama()
            result = lama(img, mask)
            result.save(str(dst))
            info = "✓ REMOVE\n  Model: LaMa (Large Mask Inpainting)\n  Mode : Object removal / background fill"

        else:  # Generative Fill
            if not prompt or not prompt.strip():
                return None, None, "⚠  Enter a prompt for generative fill."
            pipe = _get_sd()
            w, h = img.size
            # SD inpaint needs 512x512 multiples
            rw = min(512, (w // 64) * 64)
            rh = min(512, (h // 64) * 64)
            img_r   = img.resize((rw, rh))
            mask_r  = mask.resize((rw, rh))
            out = pipe(prompt=prompt, image=img_r, mask_image=mask_r,
                      num_inference_steps=30, guidance_scale=7.5).images[0]
            # Paste result back at original size
            out_full = img.copy()
            out_full.paste(out.resize((w, h)), (0, 0))
            out_full.save(str(dst))
            info = f"✓ GENERATIVE FILL\n  Model : SD Inpainting\n  Prompt: {prompt[:60]}"

        return str(dst), str(dst), info

    except Exception as e:
        return None, None, f"✗ ERROR\n  {e}"

# ---------------------------------------------------------------------------
# Tab 2 — Remove / Fill (b64 canvas input)
# ---------------------------------------------------------------------------
def run_inpaint_b64(img_b64: str, mask_b64: str, inpaint_mode: str, prompt: str):
    if not img_b64:
        return None, None, "⚠  Upload an image and paint the mask."
    if not mask_b64:
        return None, None, "⚠  Paint a mask over the area to remove/fill."
    try:
        import base64, io, numpy as np
        from PIL import Image

        img  = Image.open(io.BytesIO(base64.b64decode(img_b64))).convert("RGB")
        mask_img = Image.open(io.BytesIO(base64.b64decode(mask_b64))).convert("L")

        # Ensure mask is binary
        mask_arr = np.array(mask_img)
        mask_bin = (mask_arr > 10).astype(np.uint8) * 255
        mask = Image.fromarray(mask_bin, "L").resize(img.size, Image.NEAREST)

        if mask.getextrema() == (0, 0):
            return None, None, "⚠  Paint a mask over the area to remove/fill."

        dst = OUTPUT_DIR / "inpaint_result.png"

        if inpaint_mode == "Remove (LaMa)":
            lama = _get_lama()
            result = lama(img, mask)
            result.save(str(dst))
            info = "✓ REMOVE COMPLETE\n  Model: LaMa\n  Object removed and background filled"

        else:  # Generative Fill
            if not prompt or not prompt.strip():
                return None, None, "⚠  Enter a prompt for generative fill."
            pipe = _get_sd()
            w, h = img.size
            rw = ((min(w, 768)) // 64) * 64
            rh = ((min(h, 768)) // 64) * 64
            img_r  = img.resize((rw, rh))
            mask_r = mask.resize((rw, rh))
            import torch
            out = pipe(
                prompt=prompt,
                image=img_r,
                mask_image=mask_r,
                num_inference_steps=30,
                guidance_scale=7.5,
            ).images[0]
            result = img.copy()
            result.paste(out.resize((w, h)), (0, 0))
            result.save(str(dst))
            info = f"✓ GENERATIVE FILL\n  Model : SD Inpainting\n  Prompt: {prompt[:80]}"

        return str(dst), str(dst), info

    except Exception as e:
        import traceback
        return None, None, f"✗ ERROR\n  {e}\n{traceback.format_exc()[-300:]}"



with gr.Blocks(title="AI Image Studio") as demo:

    gr.HTML("""
    <div id="app-header">
        <h1>◆ AI IMAGE STUDIO</h1>
        <p>ESRGAN Upscaler &nbsp;·&nbsp; OIDN Denoiser &nbsp;·&nbsp; LaMa Remove &nbsp;·&nbsp; SD Inpaint &nbsp;·&nbsp; RTX 5070</p>
    </div>
    """)

    with gr.Tabs():

        # ── Tab 1: Enhance ────────────────────────────────────────────────
        with gr.Tab("ENHANCE"):
            with gr.Row():
                with gr.Column(scale=1):
                    enh_input = gr.Image(label="INPUT IMAGE", type="filepath", height=300)
                    gr.HTML("<hr>")
                    enh_mode = gr.Radio(
                        ["Denoise + Upscale", "Denoise only", "Upscale only"],
                        value="Denoise + Upscale", label="MODE"
                    )
                    gr.HTML("<hr>")
                    enh_denoise = gr.Radio(["low", "medium", "high"], value="medium", label="DENOISE STRENGTH")
                    enh_model   = gr.Dropdown(choices=MODEL_CHOICES, value=MODEL_CHOICES[0], label="UPSCALE MODEL")
                    enh_scale   = gr.Radio([2, 4], value=4, label="OUTPUT SCALE")
                    gr.HTML("<hr>")
                    enh_btn = gr.Button("▶  PROCESS", variant="primary", elem_id="process-btn")

                with gr.Column(scale=1):
                    enh_preview = gr.Image(label="OUTPUT PREVIEW", height=300, interactive=False)
                    enh_file    = gr.File(label="DOWNLOAD")
                    enh_log     = gr.Textbox(label="LOG", lines=6, interactive=False, elem_id="log-box")

            enh_btn.click(
                fn=run_enhance,
                inputs=[enh_input, enh_mode, enh_denoise, enh_model, enh_scale],
                outputs=[enh_file, enh_preview, enh_log],
            )

        # ── Tab 2: Remove / Fill ──────────────────────────────────────────
        with gr.Tab("REMOVE / FILL"):

            # Hidden state: base64 image + mask passed from JS canvas to Python
            inp_img_b64  = gr.State(None)
            inp_mask_b64 = gr.State(None)

            # Full-width canvas painter
            gr.HTML("""
<style>
#rf-wrap {
  display: flex;
  height: 580px;
  background: #0a0a0a;
  border: 1px solid #222;
  border-radius: 10px;
  overflow: hidden;
  position: relative;
}
#rf-toolbar {
  width: 52px;
  flex-shrink: 0;
  background: #111;
  border-right: 1px solid #1e1e1e;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 12px 0;
  gap: 8px;
}
.rf-tool {
  width: 36px; height: 36px;
  background: #1a1a1a;
  border: 1px solid #2a2a2a;
  border-radius: 7px;
  color: #888;
  font-size: 16px;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: .15s;
}
.rf-tool:hover { border-color: #7c3aed; color: #a78bfa; }
.rf-tool.active { border-color: #7c3aed; background: #1e1a2e; color: #a78bfa; }
#rf-size-wrap {
  display: flex; flex-direction: column; align-items: center;
  gap: 4px; padding: 4px 0;
}
#rf-size-label { font-size: 9px; color: #444; }
#rf-size {
  writing-mode: vertical-lr;
  direction: rtl;
  width: 4px;
  height: 80px;
  accent-color: #7c3aed;
  cursor: pointer;
}
#rf-canvas-wrap {
  flex: 1;
  position: relative;
  overflow: hidden;
  background: repeating-conic-gradient(#111 0 25%, #0d0d0d 0 50%) 50% / 16px 16px;
  cursor: crosshair;
}
#rf-img-layer {
  position: absolute;
  top: 50%; left: 50%;
  transform: translate(-50%, -50%);
  max-width: 100%; max-height: 100%;
  object-fit: contain;
  pointer-events: none;
  display: none;
}
#rf-mask-layer {
  position: absolute;
  top: 50%; left: 50%;
  transform: translate(-50%, -50%);
  pointer-events: none;
  opacity: 0.55;
}
#rf-empty {
  position: absolute; inset: 0;
  display: flex; flex-direction: column;
  align-items: center; justify-content: center;
  gap: 8px; color: #333;
  pointer-events: none;
}
#rf-empty-icon { font-size: 36px; }
#rf-empty-txt { font-size: 13px; font-weight: 600; }
#rf-empty-sub { font-size: 11px; color: #282828; }
#rf-upload-btn {
  margin-top: 12px;
  padding: 8px 20px;
  background: #1e1e1e;
  border: 1px solid #333;
  color: #888;
  border-radius: 7px;
  cursor: pointer;
  font-size: 12px;
  pointer-events: auto;
  transition: .15s;
}
#rf-upload-btn:hover { border-color: #7c3aed; color: #a78bfa; }
#rf-upload-input { display: none; }
/* cursor dot */
#rf-cursor {
  position: absolute;
  border: 2px solid rgba(255,50,50,0.8);
  border-radius: 50%;
  pointer-events: none;
  display: none;
  transform: translate(-50%,-50%);
  z-index: 10;
}
</style>

<div id="rf-wrap">
  <!-- Left toolbar -->
  <div id="rf-toolbar">
    <button class="rf-tool active" id="rf-brush" title="Brush">🖌</button>
    <button class="rf-tool" id="rf-eraser" title="Eraser">⌫</button>
    <button class="rf-tool" id="rf-clear" title="Clear mask">✕</button>
    <div style="flex:1"></div>
    <div id="rf-size-wrap">
      <input type="range" id="rf-size" min="4" max="80" value="24" orient="vertical">
      <span id="rf-size-label">24</span>
    </div>
  </div>

  <!-- Canvas area -->
  <div id="rf-canvas-wrap">
    <div id="rf-empty">
      <div id="rf-empty-icon">🖼</div>
      <div id="rf-empty-txt">No image loaded</div>
      <div id="rf-empty-sub">Upload an image to start masking</div>
      <button id="rf-upload-btn">Upload Image</button>
      <input type="file" id="rf-upload-input" accept="image/*">
    </div>
    <img id="rf-img-layer" src="" alt="">
    <canvas id="rf-mask-layer"></canvas>
    <div id="rf-cursor"></div>
  </div>
</div>

<script>
(function() {
  const wrap     = document.getElementById('rf-canvas-wrap');
  const imgEl    = document.getElementById('rf-img-layer');
  const maskCvs  = document.getElementById('rf-mask-layer');
  const mctx     = maskCvs.getContext('2d');
  const cursor   = document.getElementById('rf-cursor');
  const emptyEl  = document.getElementById('rf-empty');
  const sizeSlider = document.getElementById('rf-size');
  const sizeLabel  = document.getElementById('rf-size-label');

  let tool = 'brush';
  let brushSize = 24;
  let painting = false;
  let imgW = 0, imgH = 0;
  let scale = 1;
  let imgOffX = 0, imgOffY = 0;

  // Tool buttons
  document.getElementById('rf-brush').onclick = () => { tool='brush'; setActiveTool('rf-brush'); };
  document.getElementById('rf-eraser').onclick = () => { tool='eraser'; setActiveTool('rf-eraser'); };
  document.getElementById('rf-clear').onclick = () => { mctx.clearRect(0,0,maskCvs.width,maskCvs.height); exportMask(); };
  function setActiveTool(id) {
    ['rf-brush','rf-eraser'].forEach(t => document.getElementById(t).classList.toggle('active', t===id));
  }

  sizeSlider.oninput = () => { brushSize = parseInt(sizeSlider.value); sizeLabel.textContent = brushSize; cursor.style.width = cursor.style.height = (brushSize*scale*2)+'px'; };

  // Upload
  document.getElementById('rf-upload-btn').onclick = () => document.getElementById('rf-upload-input').click();
  document.getElementById('rf-upload-input').onchange = e => { if(e.target.files[0]) loadImage(e.target.files[0]); };

  // Drag & drop onto canvas wrap
  wrap.addEventListener('dragover', e => e.preventDefault());
  wrap.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if(f && f.type.startsWith('image/')) loadImage(f); });

  function loadImage(file) {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      imgW = im.naturalWidth; imgH = im.naturalHeight;
      imgEl.src = url;
      imgEl.style.display = 'block';
      emptyEl.style.display = 'none';
      // Fit mask canvas to displayed image size
      fitCanvas();
      // Export base64 to Gradio hidden state
      const cvs = document.createElement('canvas');
      cvs.width = imgW; cvs.height = imgH;
      cvs.getContext('2d').drawImage(im, 0, 0);
      const b64 = cvs.toDataURL('image/jpeg', 0.92).split(',')[1];
      window._rfImgB64 = b64;
      window._rfImgW = imgW; window._rfImgH = imgH;
      // Trigger Gradio state update
      updateGradioStates();
    };
    im.src = url;
  }

  function fitCanvas() {
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    scale = Math.min(cw / imgW, ch / imgH);
    const dw = Math.round(imgW * scale), dh = Math.round(imgH * scale);
    imgOffX = Math.round((cw - dw) / 2);
    imgOffY = Math.round((ch - dh) / 2);
    maskCvs.width = dw; maskCvs.height = dh;
    maskCvs.style.left = imgOffX + 'px';
    maskCvs.style.top  = imgOffY + 'px';
    maskCvs.style.transform = 'none';
    cursor.style.width = cursor.style.height = (brushSize * scale * 2) + 'px';
  }

  window.addEventListener('resize', () => { if(imgW) fitCanvas(); });

  // Painting
  function getPos(e) {
    const rect = wrap.getBoundingClientRect();
    const x = (e.clientX - rect.left - imgOffX) / scale;
    const y = (e.clientY - rect.top  - imgOffY) / scale;
    return [x * scale, y * scale]; // canvas coords
  }

  function paint(e) {
    const rect = wrap.getBoundingClientRect();
    const cx = e.clientX - rect.left - imgOffX;
    const cy = e.clientY - rect.top  - imgOffY;
    if (tool === 'brush') {
      mctx.globalCompositeOperation = 'source-over';
      mctx.fillStyle = 'rgba(255,50,50,0.7)';
      mctx.beginPath();
      mctx.arc(cx, cy, brushSize * scale / 2, 0, Math.PI*2);
      mctx.fill();
    } else {
      mctx.globalCompositeOperation = 'destination-out';
      mctx.beginPath();
      mctx.arc(cx, cy, brushSize * scale / 2 * 1.5, 0, Math.PI*2);
      mctx.fill();
      mctx.globalCompositeOperation = 'source-over';
    }
  }

  wrap.addEventListener('mousedown', e => { if(!imgW) return; painting=true; paint(e); });
  wrap.addEventListener('mousemove', e => {
    // Cursor dot
    const rect = wrap.getBoundingClientRect();
    cursor.style.left = (e.clientX - rect.left) + 'px';
    cursor.style.top  = (e.clientY - rect.top)  + 'px';
    cursor.style.display = imgW ? 'block' : 'none';
    if(painting) paint(e);
  });
  wrap.addEventListener('mouseup',   () => { painting=false; if(imgW) exportMask(); });
  wrap.addEventListener('mouseleave',() => { painting=false; cursor.style.display='none'; });

  function exportMask() {
    if (!imgW) return;
    // Export full-res mask
    const cvs = document.createElement('canvas');
    cvs.width = imgW; cvs.height = imgH;
    const ctx = cvs.getContext('2d');
    // Draw red strokes scaled up to original resolution
    ctx.drawImage(maskCvs, 0, 0, imgW, imgH);
    // Convert red channel to white mask on black background
    const id = ctx.getImageData(0, 0, imgW, imgH);
    for(let i=0; i<id.data.length; i+=4) {
      const a = id.data[i+3];
      id.data[i] = id.data[i+1] = id.data[i+2] = a > 10 ? 255 : 0;
      id.data[i+3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    window._rfMaskB64 = cvs.toDataURL('image/png').split(',')[1];
    updateGradioStates();
  }

  function updateGradioStates() {
    // Push b64 values into hidden Gradio textboxes
    const imgEl  = document.querySelector('#rf-img-state textarea');
    const maskEl = document.querySelector('#rf-mask-state textarea');
    if (imgEl  && window._rfImgB64)  { imgEl.value  = window._rfImgB64;  imgEl.dispatchEvent(new Event('input')); }
    if (maskEl && window._rfMaskB64) { maskEl.value = window._rfMaskB64; maskEl.dispatchEvent(new Event('input')); }
  }
})();
</script>
""")

            with gr.Row():
                inp_img_state  = gr.Textbox(elem_id="rf-img-state",  visible=False, label="img_b64")
                inp_mask_state = gr.Textbox(elem_id="rf-mask-state", visible=False, label="mask_b64")

            with gr.Row():
                with gr.Column(scale=2):
                    inp_mode = gr.Radio(
                        ["Remove (LaMa)", "Generative Fill (FLUX)"],
                        value="Remove (LaMa)", label="MODE"
                    )
                with gr.Column(scale=3):
                    inp_prompt = gr.Textbox(
                        label="FILL PROMPT  (Generative Fill only)",
                        placeholder="e.g. marble floor, empty wall, swimming pool, grass...",
                        lines=1,
                    )
                with gr.Column(scale=1):
                    inp_btn = gr.Button("▶  PROCESS", variant="primary", elem_id="inpaint-btn")

            with gr.Row():
                inp_preview = gr.Image(label="OUTPUT PREVIEW", height=400, interactive=False)
                with gr.Column():
                    inp_file = gr.File(label="DOWNLOAD")
                    inp_log  = gr.Textbox(label="LOG", lines=6, interactive=False, elem_id="log-box")

            inp_btn.click(
                fn=run_inpaint_b64,
                inputs=[inp_img_state, inp_mask_state, inp_mode, inp_prompt],
                outputs=[inp_file, inp_preview, inp_log],
            )


if __name__ == "__main__":
    import torch
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    print(f"AI Image Studio  |  {gpu}  |  models: {len(COMMUNITY_MODELS)}")
    demo.launch(
        server_name="0.0.0.0",
        server_port=7861,
        share=False,
        show_error=True,
        allowed_paths=[str(OUTPUT_DIR)],
        css=CSS,
    )
