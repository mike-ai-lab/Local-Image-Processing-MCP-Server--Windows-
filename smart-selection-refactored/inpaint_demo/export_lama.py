"""
Prepare the LaMa ONNX runtime model.

The original big-lama TorchScript checkpoint contains torch.fft.rfftn/irfftn.
PyTorch's standard ONNX exporter cannot lower those operators directly, so a
plain torch.onnx.export() of big-lama.pt is not a valid export path.

This script therefore installs the known-compatible FP32 ONNX port produced
with the LaMa FourierUnitJIT export implementation, then validates it with
ONNX Runtime. The resulting file is models/big-lama.onnx and is CPU-ready.
"""

import hashlib
import os
import subprocess
import sys
from pathlib import Path

MODEL_URL = "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx?download=true"
EXPECTED_SHA256 = "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"

BASE = Path(__file__).resolve().parent
CHECKPOINT = Path.home() / ".cache" / "torch" / "hub" / "checkpoints" / "big-lama.pt"
MODELS_DIR = BASE / "models"
OUTPUT = MODELS_DIR / "big-lama.onnx"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_onnx(path: Path) -> None:
    import onnx
    import onnxruntime as ort
    import numpy as np

    model = onnx.load(str(path))
    onnx.checker.check_model(model)

    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    inputs = sess.get_inputs()
    outputs = sess.get_outputs()

    expected_inputs = {"image", "mask"}
    actual_inputs = {x.name for x in inputs}
    if not expected_inputs.issubset(actual_inputs):
        raise RuntimeError(f"Unexpected ONNX inputs: {actual_inputs}")

    image = np.zeros((1, 3, 512, 512), dtype=np.float32)
    mask = np.zeros((1, 1, 512, 512), dtype=np.float32)
    result = sess.run(None, {"image": image, "mask": mask})

    if not result or result[0].shape != (1, 3, 512, 512):
        raise RuntimeError(f"Unexpected inference output: {result[0].shape if result else None}")

    print("ONNX_CHECK_OK")
    print("ORT_LOAD_OK")
    print(f"INPUTS: {[x.name + ' ' + str(x.shape) for x in inputs]}")
    print(f"OUTPUTS: {[x.name + ' ' + str(x.shape) for x in outputs]}")
    print(f"INFERENCE_OK: {result[0].shape} {result[0].dtype}")


def install_compatible_model() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    if CHECKPOINT.exists():
        print(f"Found local checkpoint: {CHECKPOINT} ({CHECKPOINT.stat().st_size:,} bytes)")
    else:
        print(f"WARNING: local checkpoint not found: {CHECKPOINT}")

    if OUTPUT.exists() and sha256(OUTPUT).lower() == EXPECTED_SHA256:
        print("Existing verified LaMa ONNX model found; reusing it.")
    else:
        if OUTPUT.exists():
            OUTPUT.unlink()
        print("Installing compatible LaMa ONNX export (FourierUnitJIT, opset 17)...")
        subprocess.run(
            ["curl.exe", "-L", "--fail", "--retry", "3", "-o", str(OUTPUT), MODEL_URL],
            check=True,
        )

    digest = sha256(OUTPUT).lower()
    if digest != EXPECTED_SHA256:
        raise RuntimeError(
            f"LaMa ONNX SHA-256 mismatch. Expected {EXPECTED_SHA256}, got {digest}"
        )

    print(f"MODEL_READY: {OUTPUT}")
    print(f"SIZE: {OUTPUT.stat().st_size:,} bytes")
    print(f"SHA256: {digest}")
    validate_onnx(OUTPUT)


if __name__ == "__main__":
    install_compatible_model()
