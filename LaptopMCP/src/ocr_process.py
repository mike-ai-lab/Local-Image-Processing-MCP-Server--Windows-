"""OCR processing using Tesseract."""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from typing import Any

logger = logging.getLogger("local-image-agent")


def run_tesseract(
    image_path: Path,
    lang: str = "eng",
    psm: int | None = None,
    oem: int | None = None,
    config: str | None = None,
) -> dict[str, Any]:
    """
    Run Tesseract OCR on an image file.
    
    Args:
        image_path: Path to the image file
        lang: Language code (default: 'eng'). Multiple languages: 'eng+ara'
        psm: Page segmentation mode (0-13)
        oem: OCR Engine mode (0-3)
        config: Additional config parameters
        
    Returns:
        Dictionary with 'text' (extracted text) and 'success' status
    """
    cmd = ["tesseract", str(image_path), "stdout"]
    
    if lang:
        cmd.extend(["-l", lang])
    
    if psm is not None:
        cmd.extend(["--psm", str(psm)])
    
    if oem is not None:
        cmd.extend(["--oem", str(oem)])
    
    if config:
        cmd.extend(["-c", config])
    
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            creationflags=creationflags,
            timeout=30,
        )
        
        if result.returncode == 0:
            text = result.stdout.strip()
            logger.info(f"OCR extracted {len(text)} characters from {image_path.name}")
            return {
                "text": text,
                "success": True,
                "char_count": len(text),
            }
        else:
            error_msg = result.stderr.strip()
            logger.error(f"Tesseract failed: {error_msg}")
            return {
                "text": "",
                "success": False,
                "error": error_msg,
            }
    
    except FileNotFoundError:
        error_msg = "Tesseract not found. Please ensure Tesseract is installed and in PATH."
        logger.error(error_msg)
        return {
            "text": "",
            "success": False,
            "error": error_msg,
        }
    
    except subprocess.TimeoutExpired:
        error_msg = "Tesseract timed out after 30 seconds"
        logger.error(error_msg)
        return {
            "text": "",
            "success": False,
            "error": error_msg,
        }
    
    except Exception as e:
        error_msg = f"Unexpected error: {str(e)}"
        logger.error(error_msg)
        return {
            "text": "",
            "success": False,
            "error": error_msg,
        }


def get_tesseract_languages() -> dict[str, Any]:
    """Get list of available Tesseract languages."""
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        result = subprocess.run(
            ["tesseract", "--list-langs"],
            capture_output=True,
            text=True,
            creationflags=creationflags,
            timeout=10,
        )
        
        if result.returncode == 0:
            # Output format: first line is path info, rest are language codes
            lines = result.stdout.strip().split("\n")
            languages = [line.strip() for line in lines[1:] if line.strip()]
            return {
                "success": True,
                "languages": languages,
                "count": len(languages),
            }
        else:
            return {
                "success": False,
                "error": result.stderr.strip(),
            }
    
    except FileNotFoundError:
        return {
            "success": False,
            "error": "Tesseract not found. Please ensure Tesseract is installed and in PATH.",
        }
    
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
        }


def ocr_batch(
    image_files: list[Path],
    lang: str = "eng",
    psm: int | None = None,
) -> dict[str, Any]:
    """
    Run OCR on multiple images.
    
    Args:
        image_files: List of image file paths
        lang: Language code
        psm: Page segmentation mode
        
    Returns:
        Dictionary with results for each file
    """
    results = []
    successful = 0
    failed = 0
    
    for img_path in image_files:
        try:
            result = run_tesseract(img_path, lang=lang, psm=psm)
            result["file"] = str(img_path)
            results.append(result)
            
            if result["success"]:
                successful += 1
            else:
                failed += 1
        
        except Exception as e:
            results.append({
                "file": str(img_path),
                "success": False,
                "error": str(e),
                "text": "",
            })
            failed += 1
    
    return {
        "total": len(image_files),
        "successful": successful,
        "failed": failed,
        "results": results,
    }
