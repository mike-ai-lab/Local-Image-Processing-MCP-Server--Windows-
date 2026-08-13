"""OCR tool definitions."""

from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

import validation as val
import ocr_process as ocr_proc
from config import SUPPORTED_INPUT_FORMATS

logger = logging.getLogger("local-image-agent")


# ---------------------------------------------------------------------------
# ocr_image
# ---------------------------------------------------------------------------

class OcrImageInput(BaseModel):
    input_file: str = Field(..., description="Path to the image file to OCR.")
    lang: str = Field("eng", description="Tesseract language code (e.g., 'eng', 'ara', 'eng+ara').")
    psm: int | None = Field(None, ge=0, le=13, description="Page segmentation mode (0-13). 3=auto, 6=uniform block.")
    oem: int | None = Field(None, ge=0, le=3, description="OCR Engine mode (0-3). 3=default LSTM.")
    config: str | None = Field(None, description="Additional Tesseract config string.")


def ocr_image(params: OcrImageInput) -> dict[str, Any]:
    """Extract text from an image using Tesseract OCR."""
    src = val.validate_input_file(params.input_file)
    result = ocr_proc.run_tesseract(
        src,
        lang=params.lang,
        psm=params.psm,
        oem=params.oem,
        config=params.config,
    )
    result["input_file"] = str(src)
    logger.info(f"OCR completed for {src.name}: {result.get('char_count', 0)} chars")
    return result


# ---------------------------------------------------------------------------
# ocr_folder
# ---------------------------------------------------------------------------

class OcrFolderInput(BaseModel):
    input_folder: str = Field(..., description="Folder containing images to OCR.")
    lang: str = Field("eng", description="Tesseract language code.")
    psm: int | None = Field(None, ge=0, le=13, description="Page segmentation mode.")
    recursive: bool = Field(False, description="Process subfolders recursively.")
    save_to_files: bool = Field(False, description="Save OCR results to .txt files next to images.")


def ocr_folder(params: OcrFolderInput) -> dict[str, Any]:
    """Run OCR on all images in a folder."""
    src_folder = val.validate_input_folder(params.input_folder)
    
    # Find all image files
    pattern = "**/*" if params.recursive else "*"
    image_files = [
        p for p in src_folder.glob(pattern)
        if p.is_file() and p.suffix.lstrip(".").lower() in SUPPORTED_INPUT_FORMATS
    ]
    
    if not image_files:
        return {
            "total": 0,
            "successful": 0,
            "failed": 0,
            "message": "No image files found",
            "results": [],
        }
    
    start = time.perf_counter()
    batch_result = ocr_proc.ocr_batch(image_files, lang=params.lang, psm=params.psm)
    elapsed = time.perf_counter() - start
    
    # Optionally save results to text files
    if params.save_to_files:
        for result in batch_result["results"]:
            if result["success"] and result.get("text"):
                img_path = Path(result["file"])
                txt_path = img_path.with_suffix(".txt")
                try:
                    txt_path.write_text(result["text"], encoding="utf-8")
                    result["saved_to"] = str(txt_path)
                except Exception as e:
                    result["save_error"] = str(e)
    
    batch_result["processing_time_s"] = round(elapsed, 3)
    logger.info(
        f"OCR folder complete: {batch_result['successful']}/{batch_result['total']} successful"
    )
    return batch_result


# ---------------------------------------------------------------------------
# get_tesseract_languages
# ---------------------------------------------------------------------------

def get_tesseract_languages() -> dict[str, Any]:
    """List all available Tesseract language packs."""
    result = ocr_proc.get_tesseract_languages()
    logger.info(f"Tesseract languages queried: {result.get('count', 0)} available")
    return result
