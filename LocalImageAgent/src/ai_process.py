"""
AI image processing — Intel OIDN denoiser + ESRGAN upscaler (community models).
"""
from __future__ import annotations
import logging, os, sys, types, urllib.request
from pathlib import Path

logger = logging.getLogger("local-image-agent")

CACHE = Path(os.environ.get("USERPROFILE", "C:/Users/PC")) / ".cache" / "realesrgan"
CACHE.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------------
# torchvision shim
# ---------------------------------------------------------------------------
def _patch_torchvision():
    try:
        import torchvision.transforms.functional_tensor
    except ModuleNotFoundError:
        import torchvision.transforms.functional as _F
        shim = types.ModuleType("torchvision.transforms.functional_tensor")
        for n in dir(_F): setattr(shim, n, getattr(_F, n))
        sys.modules["torchvision.transforms.functional_tensor"] = shim
_patch_torchvision()

# ---------------------------------------------------------------------------
# Community model registry
# ---------------------------------------------------------------------------
COMMUNITY_MODELS = {
    "4x-UltraSharp": {
        "file": "4x-UltraSharp.pth",
        "scale": 4,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=4),
        "label": "4x-UltraSharp — photorealistic, sharp textures (best for JPEG renders)",
    },
    "4x-UltraSharpV2": {
        "file": "4x-UltraSharpV2.pth",
        "scale": 4,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=4),
        "label": "4x-UltraSharpV2 — improved detail & texture over V1",
    },
    "4x-Remacri": {
        "file": "4x-Remacri.pth",
        "scale": 4,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=4),
        "label": "4x-Remacri — natural realism, no over-sharpening (best for interior/exterior viz)",
    },
    "4x-NMKD-Siax": {
        "file": "4x-NMKD-Siax.pth",
        "scale": 4,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=4),
        "label": "4x-NMKD-Siax — universal clean image, sharp edges & depth",
    },
    "RealESRGAN_x4plus": {
        "file": "RealESRGAN_x4plus.pth",
        "scale": 4,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=4),
        "url": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth",
        "label": "RealESRGAN x4plus — general purpose baseline",
    },
    "RealESRGAN_x2plus": {
        "file": "RealESRGAN_x2plus.pth",
        "scale": 2,
        "arch": dict(num_in_ch=3, num_out_ch=3, num_feat=64, num_block=23, num_grow_ch=32, scale=2),
        "url": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth",
        "label": "RealESRGAN x2plus — 2x baseline",
    },
}

def _ensure_weight(model_key: str) -> Path:
    cfg = COMMUNITY_MODELS[model_key]
    dst = CACHE / cfg["file"]
    if not dst.exists():
        url = cfg.get("url")
        if not url:
            raise FileNotFoundError(f"Model weights not found: {dst}. Download manually.")
        logger.info("Downloading %s...", cfg["file"])
        urllib.request.urlretrieve(url, str(dst))
    return dst


# ---------------------------------------------------------------------------
# Denoiser — Intel OIDN (render-quality, same as Blender/V-Ray/Arnold)
# ---------------------------------------------------------------------------
def oidn_denoise(src: Path, dst: Path, strength: str = "medium") -> dict:
    """
    Denoise using OpenCV Non-Local Means — proven, visible denoising.
    strength: low | medium | high
    """
    import numpy as np
    import cv2

    img_bgr = cv2.imread(str(src))
    if img_bgr is None:
        raise ValueError(f"Cannot read: {src}")

    # NLM h param: higher = more aggressive denoising
    h = {"low": 6, "medium": 12, "high": 20}[strength]
    template_window = 7
    search_window = {"low": 15, "medium": 21, "high": 27}[strength]

    denoised_bgr = cv2.fastNlMeansDenoisingColored(
        img_bgr, None, h, h, template_window, search_window
    )

    dst.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(dst), denoised_bgr, [cv2.IMWRITE_JPEG_QUALITY, 97])

    return {
        "output_file": str(dst),
        "method": "OpenCV NLM",
        "h": h, "search_window": search_window,
        "strength": strength, "status": "ok",
    }


# Backward compat alias used by MCP tools
def ai_denoise(src: Path, dst: Path, strength: str = "medium") -> dict:
    return oidn_denoise(src, dst, strength)


# ---------------------------------------------------------------------------
# Upscaler — ESRGAN with community model support
# ---------------------------------------------------------------------------
def ai_upscale(src: Path, dst: Path, scale: int = 4, model: str = "4x-UltraSharp") -> dict:
    import torch, cv2
    from basicsr.archs.rrdbnet_arch import RRDBNet
    from realesrgan import RealESRGANer

    cfg = COMMUNITY_MODELS.get(model) or COMMUNITY_MODELS["4x-UltraSharp"]
    weight = _ensure_weight(model)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    net = RRDBNet(**cfg["arch"])

    # Community models store weights as a flat state dict (no 'params' wrapper).
    # Load manually and inject into the net before passing to RealESRGANer.
    loadnet = torch.load(str(weight), map_location=device, weights_only=False)
    if "params_ema" in loadnet:
        state_dict = loadnet["params_ema"]
    elif "params" in loadnet:
        state_dict = loadnet["params"]
    else:
        state_dict = loadnet  # flat community model
    net.load_state_dict(state_dict, strict=True)

    upsampler = RealESRGANer(
        scale=cfg["arch"]["scale"],
        model_path=str(weight),
        model=net,
        tile=512, tile_pad=10, pre_pad=0,
        half=(device == "cuda"),
        device=device,
    )
    # net is already loaded — prevent RealESRGANer from reloading and hitting the key error
    upsampler.model = net.to(device)
    if device == "cuda" and upsampler.half:
        upsampler.model = upsampler.model.half()

    img = cv2.imread(str(src), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError(f"Cannot read: {src}")

    output, _ = upsampler.enhance(img, outscale=scale)
    dst.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(dst), output, [cv2.IMWRITE_JPEG_QUALITY, 97])

    oh, ow = img.shape[:2]
    rh, rw = output.shape[:2]
    return {
        "output_file": str(dst), "model": model, "device": device,
        "input_resolution": f"{ow}x{oh}", "output_resolution": f"{rw}x{rh}",
        "status": "ok",
    }


# ---------------------------------------------------------------------------
# Pipeline
# ---------------------------------------------------------------------------
def ai_process_pipeline(src, dst, denoise_strength="medium", upscale=4, model="4x-UltraSharp"):
    import tempfile
    tmp = Path(tempfile.mktemp(suffix=".jpg"))
    try:
        d = oidn_denoise(src, tmp, strength=denoise_strength)
        u = ai_upscale(tmp, dst, scale=upscale, model=model)
    finally:
        if tmp.exists(): tmp.unlink()
    return {"output_file": str(dst), "denoise": d, "upscale": u, "status": "ok"}
