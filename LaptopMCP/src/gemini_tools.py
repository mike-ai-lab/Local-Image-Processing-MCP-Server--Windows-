"""Gemini AI image generation and editing tools."""

from __future__ import annotations

import base64
import logging
import os
import time
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field
import google.generativeai as genai
from PIL import Image

logger = logging.getLogger("local-image-agent")


def _setup_gemini() -> None:
    """Configure Gemini API with the API key from environment."""
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise ValueError(
            "GEMINI_API_KEY environment variable not set. "
            "Please set it in your config.json or system environment."
        )
    genai.configure(api_key=api_key)


def _save_image_from_data(image_data: bytes, output_path: Path) -> dict[str, Any]:
    """Save image bytes to file and return metadata."""
    output_path.write_bytes(image_data)
    
    # Get image dimensions
    with Image.open(output_path) as img:
        width, height = img.size
        format_name = img.format
    
    file_size_kb = output_path.stat().st_size / 1024
    
    return {
        "path": str(output_path),
        "name": output_path.name,
        "width": width,
        "height": height,
        "format": format_name,
        "size_kb": round(file_size_kb, 2),
    }


# ---------------------------------------------------------------------------
# generate_images
# ---------------------------------------------------------------------------

class GenerateImagesInput(BaseModel):
    prompt: str = Field(..., description="Description of the image(s) to generate.")
    output_folder: str = Field(..., description="Folder to save generated images.")
    count: int = Field(1, ge=1, le=8, description="Number of images to generate (1-8).")
    filename_prefix: str = Field("gemini_gen", description="Prefix for output filenames.")
    model: str = Field("imagen-3.0-generate-001", description="Gemini image generation model.")
    aspect_ratio: str | None = Field(None, description="Aspect ratio: '1:1', '16:9', '9:16', '4:3', '3:4'")
    negative_prompt: str | None = Field(None, description="What to avoid in the image.")
    safety_filter: str = Field("block_some", description="Safety filter level: 'block_none', 'block_some', 'block_most'")


def generate_images(params: GenerateImagesInput) -> dict[str, Any]:
    """
    Generate one or more images using Gemini Imagen.
    
    Returns information about all generated images including paths, dimensions, and file sizes.
    """
    _setup_gemini()
    
    output_folder = Path(params.output_folder)
    output_folder.mkdir(parents=True, exist_ok=True)
    
    # Build generation config
    generation_config = {
        "number_of_images": params.count,
    }
    
    if params.aspect_ratio:
        generation_config["aspect_ratio"] = params.aspect_ratio
    
    if params.negative_prompt:
        generation_config["negative_prompt"] = params.negative_prompt
    
    # Map safety filter
    safety_map = {
        "block_none": genai.types.HarmBlockThreshold.BLOCK_NONE,
        "block_some": genai.types.HarmBlockThreshold.BLOCK_ONLY_HIGH,
        "block_most": genai.types.HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
    }
    safety_setting = safety_map.get(params.safety_filter, genai.types.HarmBlockThreshold.BLOCK_ONLY_HIGH)
    
    try:
        start = time.perf_counter()
        
        # Generate images
        model = genai.ImageGenerationModel(params.model)
        result = model.generate_images(
            prompt=params.prompt,
            number_of_images=params.count,
            aspect_ratio=params.aspect_ratio,
            negative_prompt=params.negative_prompt,
            safety_filter_level=safety_setting,
        )
        
        elapsed = time.perf_counter() - start
        
        # Save all generated images
        saved_images = []
        timestamp = int(time.time())
        
        for idx, image in enumerate(result.images):
            filename = f"{params.filename_prefix}_{timestamp}_{idx+1:02d}.png"
            output_path = output_folder / filename
            
            # Get image data and save
            image_bytes = image._pil_image.tobytes() if hasattr(image, '_pil_image') else image._image_bytes
            
            # If we have a PIL image, save directly
            if hasattr(image, '_pil_image'):
                image._pil_image.save(output_path, 'PNG')
                image_info = _save_image_from_data(output_path.read_bytes(), output_path)
            else:
                image_info = _save_image_from_data(image_bytes, output_path)
            
            saved_images.append(image_info)
            logger.info(f"Generated image saved: {filename}")
        
        return {
            "success": True,
            "count": len(saved_images),
            "images": saved_images,
            "prompt": params.prompt,
            "model": params.model,
            "generation_time_s": round(elapsed, 2),
        }
    
    except Exception as e:
        error_msg = str(e)
        logger.error(f"Image generation failed: {error_msg}")
        return {
            "success": False,
            "error": error_msg,
            "count": 0,
            "images": [],
        }


# ---------------------------------------------------------------------------
# edit_image
# ---------------------------------------------------------------------------

class EditImageInput(BaseModel):
    input_file: str = Field(..., description="Path to the image to edit.")
    prompt: str = Field(..., description="Description of the edits to make.")
    output_file: str = Field(..., description="Path to save the edited image.")
    reference_images: list[str] | None = Field(None, description="Additional reference images for context.")
    model: str = Field("gemini-2.0-flash-exp", description="Gemini model for vision and editing guidance.")


def edit_image(params: EditImageInput) -> dict[str, Any]:
    """
    Edit an existing image using Gemini vision and generation capabilities.
    
    Gemini analyzes the image and provides editing guidance, then uses Imagen
    to generate the edited version based on the analysis and user prompt.
    """
    _setup_gemini()
    
    input_path = Path(params.input_file)
    if not input_path.exists():
        return {
            "success": False,
            "error": f"Input file not found: {params.input_file}",
        }
    
    output_path = Path(params.output_file)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    
    try:
        start = time.perf_counter()
        
        # Load the input image
        input_image = Image.open(input_path)
        original_width, original_height = input_image.size
        
        # Use Gemini vision to analyze the image and create enhanced prompt
        vision_model = genai.GenerativeModel(params.model)
        
        analysis_prompt = f"""Analyze this image carefully. The user wants to edit it with this instruction: "{params.prompt}"

Provide a detailed prompt for image generation that:
1. Describes the current image content accurately
2. Incorporates the user's requested edits: {params.prompt}
3. Maintains consistency with the original style, lighting, and composition
4. Is specific and detailed for best generation results

Output ONLY the generation prompt, nothing else."""
        
        # Build content parts
        content_parts = [analysis_prompt, input_image]
        
        # Add reference images if provided
        if params.reference_images:
            for ref_path_str in params.reference_images:
                ref_path = Path(ref_path_str)
                if ref_path.exists():
                    ref_image = Image.open(ref_path)
                    content_parts.append(ref_image)
                    logger.info(f"Added reference image: {ref_path.name}")
        
        # Get enhanced prompt from Gemini
        response = vision_model.generate_content(content_parts)
        enhanced_prompt = response.text.strip()
        
        logger.info(f"Enhanced prompt for editing: {enhanced_prompt[:100]}...")
        
        # Determine aspect ratio from original image
        aspect_ratio = "1:1"
        ratio = original_width / original_height
        if 0.9 <= ratio <= 1.1:
            aspect_ratio = "1:1"
        elif ratio >= 1.6:
            aspect_ratio = "16:9"
        elif ratio <= 0.625:
            aspect_ratio = "9:16"
        elif ratio >= 1.2:
            aspect_ratio = "4:3"
        elif ratio <= 0.83:
            aspect_ratio = "3:4"
        
        # Generate the edited image using Imagen
        imagen_model = genai.ImageGenerationModel("imagen-3.0-generate-001")
        result = imagen_model.generate_images(
            prompt=enhanced_prompt,
            number_of_images=1,
            aspect_ratio=aspect_ratio,
        )
        
        # Save the edited image
        edited_image = result.images[0]
        if hasattr(edited_image, '_pil_image'):
            edited_image._pil_image.save(output_path, 'PNG')
        else:
            output_path.write_bytes(edited_image._image_bytes)
        
        elapsed = time.perf_counter() - start
        
        # Get output image info
        with Image.open(output_path) as img:
            output_width, output_height = img.size
        
        file_size_kb = output_path.stat().st_size / 1024
        
        logger.info(f"Image edited and saved: {output_path.name}")
        
        return {
            "success": True,
            "input_file": str(input_path),
            "output_file": str(output_path),
            "original_size": f"{original_width}x{original_height}",
            "output_size": f"{output_width}x{output_height}",
            "size_kb": round(file_size_kb, 2),
            "enhanced_prompt": enhanced_prompt,
            "edit_instruction": params.prompt,
            "processing_time_s": round(elapsed, 2),
        }
    
    except Exception as e:
        error_msg = str(e)
        logger.error(f"Image editing failed: {error_msg}")
        return {
            "success": False,
            "error": error_msg,
            "input_file": str(input_path),
        }


# ---------------------------------------------------------------------------
# batch_edit_images
# ---------------------------------------------------------------------------

class BatchEditImagesInput(BaseModel):
    input_folder: str = Field(..., description="Folder containing images to edit.")
    prompt: str = Field(..., description="Description of the edits to apply to all images.")
    output_folder: str = Field(..., description="Folder to save edited images.")
    recursive: bool = Field(False, description="Process subfolders recursively.")
    model: str = Field("gemini-2.0-flash-exp", description="Gemini model for vision analysis.")


def batch_edit_images(params: BatchEditImagesInput) -> dict[str, Any]:
    """
    Edit multiple images in a folder using Gemini.
    
    Applies the same edit instruction to all images in the folder.
    """
    from config import SUPPORTED_INPUT_FORMATS
    
    input_folder = Path(params.input_folder)
    if not input_folder.exists():
        return {
            "success": False,
            "error": f"Input folder not found: {params.input_folder}",
        }
    
    output_folder = Path(params.output_folder)
    output_folder.mkdir(parents=True, exist_ok=True)
    
    # Find all image files
    pattern = "**/*" if params.recursive else "*"
    image_files = [
        p for p in input_folder.glob(pattern)
        if p.is_file() and p.suffix.lstrip(".").lower() in SUPPORTED_INPUT_FORMATS
    ]
    
    if not image_files:
        return {
            "success": True,
            "processed": 0,
            "failed": 0,
            "message": "No image files found",
            "results": [],
        }
    
    start = time.perf_counter()
    results = []
    successful = 0
    failed = 0
    
    for img_path in image_files:
        try:
            rel_path = img_path.relative_to(input_folder)
            output_path = output_folder / rel_path.with_suffix(".png")
            output_path.parent.mkdir(parents=True, exist_ok=True)
            
            # Edit individual image
            edit_result = edit_image(EditImageInput(
                input_file=str(img_path),
                prompt=params.prompt,
                output_file=str(output_path),
                model=params.model,
            ))
            
            if edit_result.get("success"):
                successful += 1
                results.append({
                    "file": str(rel_path),
                    "status": "success",
                    "output": str(output_path),
                })
            else:
                failed += 1
                results.append({
                    "file": str(rel_path),
                    "status": "failed",
                    "error": edit_result.get("error", "Unknown error"),
                })
        
        except Exception as e:
            failed += 1
            results.append({
                "file": str(rel_path) if 'rel_path' in locals() else str(img_path),
                "status": "failed",
                "error": str(e),
            })
    
    elapsed = time.perf_counter() - start
    
    logger.info(f"Batch edit complete: {successful}/{len(image_files)} successful")
    
    return {
        "success": True,
        "total": len(image_files),
        "processed": successful,
        "failed": failed,
        "processing_time_s": round(elapsed, 2),
        "results": results,
    }
