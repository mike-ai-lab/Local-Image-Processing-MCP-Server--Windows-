"""LaptopMCP — Full MCP server for the HP laptop. Port 8766."""

from __future__ import annotations

import json as _json
import logging
from pathlib import Path
import sys
import traceback
from typing import Any

# Resolve path relative to this script file
SCRIPT_DIR = Path(__file__).resolve().parent
SRC_DIR = SCRIPT_DIR / "src"
if str(SRC_DIR) not in sys.path:
  sys.path.insert(0, str(SRC_DIR))

# Setup logging
try:
  from log_setup import configure_logging

  configure_logging()
except Exception as e:
  logging.basicConfig(level=logging.INFO)

logger = logging.getLogger("local-image-agent")

try:
  from fastmcp import FastMCP
except ImportError as e:
  print(f"Error: Required package 'fastmcp' is missing: {e}")
  print("Please install it via: pip install fastmcp")
  if __name__ == "__main__":
    input("\nPress Enter to exit...")
  sys.exit(1)

mcp = FastMCP(name="hp-laptop-mcp", version="1.0.0")

# ---------------------------------------------------------------------------
# Load tray_config.json if present to get the device name for this server
# ---------------------------------------------------------------------------
_tray_cfg_path = SCRIPT_DIR / "tray_config.json"
_device_name = "HP Laptop"
if _tray_cfg_path.exists():
    import json as _jc
    _device_name = _jc.loads(_tray_cfg_path.read_text(encoding="utf-8")).get("device_name", "HP Laptop")
_mcp_server_name = _device_name.lower().replace(" ", "-") + "-mcp"
mcp._name = _mcp_server_name  # patch the server name after creation

# ---------------------------------------------------------------------------
# Tool call logging middleware — writes structured markers to agent.log so
# the tray Live Tool Viewer can stream them without truncation.
#
# Markers emitted:
#   [TOOL_CALL]   <name> <full_args_json>
#   [TOOL_STDOUT] <name> <line>          — live subprocess output lines
#   [TOOL_RESULT] <name> ok|error <full_result_json>  (<elapsed>s)
#   [TOOL_ERROR]  <name> <exception>     (<elapsed>s)
# ---------------------------------------------------------------------------
import json as _json_mw
import time as _time_mw
import threading as _threading_mw
import subprocess as _subprocess_mw
from fastmcp.server.middleware.middleware import Middleware, MiddlewareContext, CallNext
from fastmcp.tools.base import ToolResult

# Sentinel so the stdout-streamer knows which tool is currently running
_active_tool: dict = {"name": None, "lock": _threading_mw.Lock()}


def _stream_proc_output(proc: "_subprocess_mw.Popen", tool_name: str, log_fn) -> None:
    """Read lines from a process stdout/stderr and emit [TOOL_STDOUT] log entries."""
    try:
        for raw_line in iter(proc.stdout.readline, b""):
            line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
            if line:
                log_fn("[TOOL_STDOUT] %s %s", tool_name, line)
    except Exception:
        pass


class _ToolCallLogger(Middleware):
    """Intercepts tool/call to log full structured markers into agent.log."""

    async def on_call_tool(self, context: MiddlewareContext, call_next: CallNext) -> ToolResult:
        params    = context.message
        tool_name = getattr(params, "name", "unknown")

        # Serialize full arguments — no truncation
        try:
            raw_args  = getattr(params, "arguments", {}) or {}
            args_json = _json_mw.dumps(raw_args, ensure_ascii=False, default=str)
        except Exception:
            args_json = "{}"

        logger.info("[TOOL_CALL] %s %s", tool_name, args_json)

        t0 = _time_mw.perf_counter()
        try:
            result: ToolResult = await call_next(context)
            elapsed = _time_mw.perf_counter() - t0

            # Extract full result text — no truncation
            try:
                content = getattr(result, "content", None)
                if content and isinstance(content, list) and len(content) > 0:
                    first    = content[0]
                    text_val = getattr(first, "text", None)
                    result_json = text_val if text_val else _json_mw.dumps(
                        {"type": type(first).__name__}, default=str)
                else:
                    result_json = _json_mw.dumps(result, default=str)
            except Exception:
                result_json = "{}"

            logger.info("[TOOL_RESULT] %s ok %s  (%.2fs)", tool_name, result_json, elapsed)
            return result

        except Exception as exc:
            elapsed = _time_mw.perf_counter() - t0
            logger.error("[TOOL_ERROR] %s %s  (%.2fs)", tool_name, str(exc), elapsed)
            raise


mcp.add_middleware(_ToolCallLogger())

# ---------------------------------------------------------------------------
# Image tools
# ---------------------------------------------------------------------------


@mcp.tool()
def compress_image(
    input_file: str,
    output_file: str,
    quality: int | None = None,
    max_size_kb: int | None = None,
) -> dict:
  """Compress a single image, optionally targeting a maximum file size (in KB)."""
  from tools import CompressImageInput
  from tools import compress_image as _fn

  return _fn(
      CompressImageInput(
          input_file=input_file,
          output_file=output_file,
          quality=quality,
          max_size_kb=max_size_kb,
      )
  )


@mcp.tool()
def compress_folder(
    input_folder: str,
    output_folder: str | None = None,
    recursive: bool = False,
    overwrite: bool = True,
    quality: int | None = None,
    max_size_kb: int | None = None,
) -> dict:
  """Compress all images in a folder."""
  from tools import CompressFolderInput
  from tools import compress_folder as _fn

  return _fn(
      CompressFolderInput(
          input_folder=input_folder,
          output_folder=output_folder,
          recursive=recursive,
          overwrite=overwrite,
          quality=quality,
          max_size_kb=max_size_kb,
      )
  )


@mcp.tool()
def resize_image(
    input_file: str,
    output_file: str,
    width: int | None = None,
    height: int | None = None,
    mode: str = "fit",
) -> dict:
  """Resize an image. mode: fit, fill, or exact."""
  from tools import ResizeImageInput
  from tools import resize_image as _fn

  return _fn(
      ResizeImageInput(
          input_file=input_file,
          output_file=output_file,
          width=width,
          height=height,
          mode=mode,
      )
  )


@mcp.tool()
def batch_resize(
    input_folder: str,
    output_folder: str | None = None,
    width: int | None = None,
    height: int | None = None,
    mode: str = "fit",
    recursive: bool = False,
    overwrite: bool = True,
) -> dict:
  """Resize all images in a folder."""
  from tools import BatchResizeInput
  from tools import batch_resize as _fn

  return _fn(
      BatchResizeInput(
          input_folder=input_folder,
          output_folder=output_folder,
          width=width,
          height=height,
          mode=mode,
          recursive=recursive,
          overwrite=overwrite,
      )
  )


@mcp.tool()
def convert_image(input_file: str, output_file: str) -> dict:
  """Convert image format based on output file extension."""
  from tools import ConvertImageInput
  from tools import convert_image as _fn

  return _fn(ConvertImageInput(input_file=input_file, output_file=output_file))


@mcp.tool()
def batch_convert(
    input_folder: str,
    output_folder: str,
    output_format: str,
    recursive: bool = False,
    overwrite: bool = True,
) -> dict:
  """Convert all images in a folder to a target format."""
  from tools import BatchConvertInput
  from tools import batch_convert as _fn

  return _fn(
      BatchConvertInput(
          input_folder=input_folder,
          output_folder=output_folder,
          output_format=output_format,
          recursive=recursive,
          overwrite=overwrite,
      )
  )


@mcp.tool()
def strip_metadata(input_file: str, output_file: str) -> dict:
  """Strip all metadata from an image."""
  from tools import StripMetadataInput
  from tools import strip_metadata as _fn

  return _fn(
      StripMetadataInput(input_file=input_file, output_file=output_file)
  )


@mcp.tool()
def image_info(input_file: str) -> dict:
  """Get detailed info about an image file."""
  from tools import ImageInfoInput
  from tools import image_info as _fn

  return _fn(ImageInfoInput(input_file=input_file))


@mcp.tool()
def create_thumbnail(
    input_file: str, output_file: str, width: int = 256, height: int = 256
) -> dict:
  """Generate a thumbnail preserving aspect ratio."""
  from tools import CreateThumbnailInput
  from tools import create_thumbnail as _fn

  return _fn(
      CreateThumbnailInput(
          input_file=input_file,
          output_file=output_file,
          width=width,
          height=height,
      )
  )


@mcp.tool()
def remove_background(
    input_file: str,
    output_file: str,
    model: str = "u2net",
) -> dict:
  """
  Remove the background from an image using AI (rembg + ONNX).
  Output is saved as PNG with transparency.
  model options:
    - u2net               — general purpose (default, fast)
    - u2net_human_seg     — optimized for people/portraits
    - isnet-general-use   — highest quality, slightly slower
  """
  from tools import RemoveBackgroundInput
  from tools import remove_background as _fn

  return _fn(RemoveBackgroundInput(input_file=input_file, output_file=output_file, model=model))


@mcp.tool()
def magick(args: list[str]) -> dict:
  """Run a raw ImageMagick command. args is the list of arguments after 'magick'."""
  from imagemagick import run_magick

  try:
    result = run_magick(args)
    return {
        "stdout": result.stdout,
        "stderr": result.stderr,
        "returncode": result.returncode,
    }
  except Exception as e:
    return {"error": str(e)}


# ---------------------------------------------------------------------------
# Video tools
# ---------------------------------------------------------------------------


@mcp.tool()
def video_info(input_file: str) -> dict:
  """Get detailed info about a video file."""
  from video_tools import VideoInfoInput
  from video_tools import video_info as _fn

  return _fn(VideoInfoInput(input_file=input_file))


@mcp.tool()
def video_pipeline(input_file: str, output_file: str, steps: list[dict]) -> dict:
  """Execute multiple video processing steps as a single transaction."""
  from video_tools import VideoPipelineInput
  from video_tools import video_pipeline as _fn

  return _fn(
      VideoPipelineInput(
          input_file=input_file, output_file=output_file, steps=steps
      )
  )


@mcp.tool()
def compress_video(
    input_file: str,
    output_file: str,
    max_size_mb: float | None = None,
    crf: int = 23,
    preset: str = "medium",
    audio_bitrate_kbps: int = 128,
) -> dict:
  """Compress a video, optionally targeting a maximum file size in MB."""
  from video_tools import CompressVideoInput
  from video_tools import compress_video as _fn

  return _fn(
      CompressVideoInput(
          input_file=input_file,
          output_file=output_file,
          max_size_mb=max_size_mb,
          crf=crf,
          preset=preset,
          audio_bitrate_kbps=audio_bitrate_kbps,
      )
  )


@mcp.tool()
def trim_video(
    input_file: str, output_file: str, start: str, end: str
) -> dict:
  """Trim a video to a specific time range."""
  from video_tools import TrimVideoInput
  from video_tools import trim_video as _fn

  return _fn(
      TrimVideoInput(
          input_file=input_file, output_file=output_file, start=start, end=end
      )
  )


@mcp.tool()
def strip_video_metadata(input_file: str, output_file: str) -> dict:
  """Remove all metadata from a video file."""
  from video_tools import StripVideoMetadataInput
  from video_tools import strip_video_metadata as _fn

  return _fn(
      StripVideoMetadataInput(input_file=input_file, output_file=output_file)
  )


@mcp.tool()
def adjust_video(
    input_file: str,
    output_file: str,
    speed: float = 1.0,
    interpolate_frames: bool = False,
    sharpen: float = 0.0,
) -> dict:
  """Change video speed, add frame interpolation, and/or apply sharpening."""
  from video_tools import AdjustVideoInput
  from video_tools import adjust_video as _fn

  return _fn(
      AdjustVideoInput(
          input_file=input_file,
          output_file=output_file,
          speed=speed,
          interpolate_frames=interpolate_frames,
          sharpen=sharpen,
      )
  )


@mcp.tool()
def optimize_for_social(
    input_file: str, output_file: str, platform: str = "instagram"
) -> dict:
  """Re-encode a video optimised for a social media platform."""
  from video_tools import OptimizeSocialInput
  from video_tools import optimize_for_social as _fn

  return _fn(
      OptimizeSocialInput(
          input_file=input_file, output_file=output_file, platform=platform
      )
  )


@mcp.tool()
def batch_optimize_social(
    input_folder: str,
    output_folder: str,
    platform: str = "instagram",
    recursive: bool = False,
    overwrite: bool = True,
) -> dict:
  """Optimise all videos in a folder for a social media platform."""
  from video_tools import BatchOptimizeSocialInput
  from video_tools import batch_optimize_social as _fn

  return _fn(
      BatchOptimizeSocialInput(
          input_folder=input_folder,
          output_folder=output_folder,
          platform=platform,
          recursive=recursive,
          overwrite=overwrite,
      )
  )


# ---------------------------------------------------------------------------
# File tools
# ---------------------------------------------------------------------------


@mcp.tool()
def read_file(
    path: str, start_line: int | None = None, end_line: int | None = None
) -> dict:
  """Read a text file and return its content."""
  from file_tools import ReadFileInput
  from file_tools import read_file as _fn

  return _fn(ReadFileInput(path=path, start_line=start_line, end_line=end_line))


@mcp.tool()
def write_file(path: str, content: str, overwrite: bool = True) -> dict:
  """Write (or overwrite) a text file with the given content."""
  from file_tools import WriteFileInput
  from file_tools import write_file as _fn

  return _fn(WriteFileInput(path=path, content=content, overwrite=overwrite))


@mcp.tool()
def edit_file(
    path: str,
    old_text: str,
    new_text: str,
    use_regex: bool = False,
    replace_all: bool = True,
) -> dict:
  """Find and replace text in a file."""
  from file_tools import EditFileInput
  from file_tools import edit_file as _fn

  return _fn(
      EditFileInput(
          path=path,
          old_text=old_text,
          new_text=new_text,
          use_regex=use_regex,
          replace_all=replace_all,
      )
  )


@mcp.tool()
def list_directory(path: str, recursive: bool = False) -> dict:
  """List files and folders in a directory."""
  from file_tools import ListDirectoryInput
  from file_tools import list_directory as _fn

  return _fn(ListDirectoryInput(path=path, recursive=recursive))


@mcp.tool()
def search_files(
    folder: str,
    query: str,
    recursive: bool = True,
    use_regex: bool = False,
    file_pattern: str = "*",
    timeout_s: float = 25.0,
    max_files_scanned: int = 50000,
) -> dict:
  """Search for text across all readable files in a folder."""
  from file_tools import SearchFilesInput
  from file_tools import search_files as _fn

  return _fn(
      SearchFilesInput(
          folder=folder,
          query=query,
          recursive=recursive,
          use_regex=use_regex,
          file_pattern=file_pattern,
          timeout_s=timeout_s,
          max_files_scanned=max_files_scanned,
      )
  )


@mcp.tool()
def delete_path(path: str, confirm: bool = False) -> dict:
  """Delete a file or folder. confirm must be true."""
  from file_tools import DeletePathInput
  from file_tools import delete_path as _fn

  return _fn(DeletePathInput(path=path, confirm=confirm))


@mcp.tool()
def create_directory(path: str) -> dict:
  """Create a directory (and any missing parents)."""
  from file_tools import CreateDirectoryInput
  from file_tools import create_directory as _fn

  return _fn(CreateDirectoryInput(path=path))


@mcp.tool()
def move_path(source: str, destination: str) -> dict:
  """Move or rename a file or folder."""
  from file_tools import MovePathInput
  from file_tools import move_path as _fn

  return _fn(MovePathInput(source=source, destination=destination))


@mcp.tool()
def find_files(
    folder: str,
    name: str,
    recursive: bool = True,
    timeout_s: float = 30.0,
    max_results: int = 100,
) -> dict:
  """Find files by name (supports * wildcard). Fast — filename only, no content scanning."""
  from file_tools import FindFilesInput
  from file_tools import find_files as _fn

  return _fn(
      FindFilesInput(
          folder=folder,
          name=name,
          recursive=recursive,
          timeout_s=timeout_s,
          max_results=max_results,
      )
  )


# ---------------------------------------------------------------------------
# Vision tools
# ---------------------------------------------------------------------------


@mcp.tool()
def read_image_for_vision(path: str, size: int = 800, quality: int = 85) -> Any:
  """
  Read an image and return it as a proper MCP ImageContent block for vision analysis.
  The model sees this as an actual image, not base64 text — enabling real visual inspection.
  """
  from vision_tools import ReadImageForVisionInput
  from vision_tools import read_image_for_vision as _fn
  from mcp.types import ImageContent

  result = _fn(ReadImageForVisionInput(path=path, size=size, quality=quality))
  # Return as proper MCP ImageContent so the model receives it as a vision input,
  # not as a text string containing base64
  return ImageContent(type="image", data=result["base64"], mimeType="image/jpeg")


@mcp.tool()
def read_folder_for_vision(
    folder: str,
    recursive: bool = False,
    size: int = 800,
    quality: int = 85,
    max_images: int = 30,
    modified_within_hours: float | None = None,
    sort_by: str = "newest",
) -> dict:
  """Read images in a folder and return each as base64 for vision analysis."""
  from vision_tools import ReadFolderForVisionInput
  from vision_tools import read_folder_for_vision as _fn

  return _fn(
      ReadFolderForVisionInput(
          folder=folder,
          recursive=recursive,
          size=size,
          quality=quality,
          max_images=max_images,
          modified_within_hours=modified_within_hours,
          sort_by=sort_by,
      )
  )


@mcp.tool()
def read_image_for_generation(
    path: str, target_kb: int = 450, max_dimension: int = 1920
) -> dict:
  """Read a local image, optimize to WebP ~450KB, return as base64 for image generation reference."""
  from vision_tools import ReadImageForGenerationInput
  from vision_tools import read_image_for_generation as _fn

  return _fn(
      ReadImageForGenerationInput(
          path=path, target_kb=target_kb, max_dimension=max_dimension
      )
  )


# ---------------------------------------------------------------------------
# Screen capture
# ---------------------------------------------------------------------------


@mcp.tool()
def capture_screen(
    output_file: str, monitor: int = 0, return_base64: bool = False
) -> Any:
  """Silently capture the Windows desktop using GDI — no window flash, no interference.

  monitor: 0 = all monitors, 1 = primary, 2 = secondary, etc.
  """
  from screen_tools import CaptureScreenInput
  from screen_tools import capture_screen as _fn

  return _fn(
      CaptureScreenInput(
          output_file=output_file, monitor=monitor, return_base64=return_base64
      )
  )


# ---------------------------------------------------------------------------
# OCR tools
# ---------------------------------------------------------------------------


@mcp.tool()
def ocr_image(
    input_file: str,
    lang: str = "eng",
    psm: int | None = None,
    oem: int | None = None,
    config: str | None = None,
) -> dict:
  """Extract text from an image using Tesseract OCR.
  
  Args:
    input_file: Path to the image file
    lang: Language code (e.g., 'eng', 'ara', 'eng+ara' for multiple)
    psm: Page segmentation mode (0-13). Common values:
      3 = Fully automatic page segmentation (default)
      6 = Assume a single uniform block of text
      11 = Sparse text. Find as much text as possible
    oem: OCR Engine mode (0-3). 3 = Default LSTM neural net mode
    config: Additional Tesseract config string
  """
  from ocr_tools import OcrImageInput
  from ocr_tools import ocr_image as _fn

  return _fn(
      OcrImageInput(
          input_file=input_file,
          lang=lang,
          psm=psm,
          oem=oem,
          config=config,
      )
  )


@mcp.tool()
def ocr_folder(
    input_folder: str,
    lang: str = "eng",
    psm: int | None = None,
    recursive: bool = False,
    save_to_files: bool = False,
) -> dict:
  """Run OCR on all images in a folder.
  
  Args:
    input_folder: Path to folder containing images
    lang: Language code
    psm: Page segmentation mode (0-13)
    recursive: Process subfolders recursively
    save_to_files: Save OCR text to .txt files next to each image
  """
  from ocr_tools import OcrFolderInput
  from ocr_tools import ocr_folder as _fn

  return _fn(
      OcrFolderInput(
          input_folder=input_folder,
          lang=lang,
          psm=psm,
          recursive=recursive,
          save_to_files=save_to_files,
      )
  )


@mcp.tool()
def get_tesseract_languages() -> dict:
  """List all available Tesseract language packs installed on the system."""
  from ocr_tools import get_tesseract_languages as _fn

  return _fn()


# ---------------------------------------------------------------------------
# Gemini AI tools
# ---------------------------------------------------------------------------


@mcp.tool()
def gemini_generate_images(
    prompt: str,
    output_folder: str,
    count: int = 1,
    filename_prefix: str = "gemini_gen",
    aspect_ratio: str | None = None,
    negative_prompt: str | None = None,
    safety_filter: str = "block_some",
) -> dict:
  """Generate one or more images using Gemini Imagen AI.
  
  Args:
    prompt: Detailed description of the image(s) to generate
    output_folder: Folder path where generated images will be saved
    count: Number of images to generate (1-8)
    filename_prefix: Prefix for output filenames (default: 'gemini_gen')
    aspect_ratio: Image aspect ratio ('1:1', '16:9', '9:16', '4:3', '3:4')
    negative_prompt: What to avoid in the generated images
    safety_filter: Safety level ('block_none', 'block_some', 'block_most')
  
  Returns:
    Dictionary with success status, generated image paths, dimensions, and metadata
  
  Note: Requires GEMINI_API_KEY environment variable to be set
  """
  from gemini_tools import GenerateImagesInput
  from gemini_tools import generate_images as _fn

  return _fn(
      GenerateImagesInput(
          prompt=prompt,
          output_folder=output_folder,
          count=count,
          filename_prefix=filename_prefix,
          aspect_ratio=aspect_ratio,
          negative_prompt=negative_prompt,
          safety_filter=safety_filter,
      )
  )


@mcp.tool()
def gemini_edit_image(
    input_file: str,
    prompt: str,
    output_file: str,
    reference_images: list[str] | None = None,
    model: str = "gemini-2.0-flash-exp",
) -> dict:
  """Edit an existing image using Gemini AI vision and generation.
  
  Gemini first analyzes the image to understand its content, then generates
  an edited version based on your instructions while maintaining consistency
  with the original style and composition.
  
  Args:
    input_file: Path to the image to edit
    prompt: Description of the edits to make (e.g., "change the sky to sunset colors")
    output_file: Path where the edited image will be saved
    reference_images: Optional list of reference image paths for additional context
    model: Gemini vision model to use for analysis (default: gemini-2.0-flash-exp)
  
  Returns:
    Dictionary with success status, output path, enhanced prompt used, and metadata
  
  Note: Requires GEMINI_API_KEY environment variable to be set
  """
  from gemini_tools import EditImageInput
  from gemini_tools import edit_image as _fn

  return _fn(
      EditImageInput(
          input_file=input_file,
          prompt=prompt,
          output_file=output_file,
          reference_images=reference_images,
          model=model,
      )
  )


@mcp.tool()
def gemini_batch_edit_images(
    input_folder: str,
    prompt: str,
    output_folder: str,
    recursive: bool = False,
    model: str = "gemini-2.0-flash-exp",
) -> dict:
  """Edit multiple images in a folder using Gemini AI.
  
  Applies the same edit instruction to all images found in the folder.
  Each image is analyzed individually and edited while maintaining its
  original characteristics.
  
  Args:
    input_folder: Folder containing images to edit
    prompt: Edit instruction to apply to all images
    output_folder: Folder where edited images will be saved
    recursive: Process subfolders recursively
    model: Gemini vision model to use
  
  Returns:
    Dictionary with batch processing results, success/failure counts, and individual results
  
  Note: Requires GEMINI_API_KEY environment variable to be set
  """
  from gemini_tools import BatchEditImagesInput
  from gemini_tools import batch_edit_images as _fn

  return _fn(
      BatchEditImagesInput(
          input_folder=input_folder,
          prompt=prompt,
          output_folder=output_folder,
          recursive=recursive,
          model=model,
      )
  )


# ---------------------------------------------------------------------------
# System tools
# ---------------------------------------------------------------------------


@mcp.tool()
def run_command(
    command: str, cwd: str | None = None, timeout: int = 30
) -> dict:
  """Run a shell command and return stdout/stderr/returncode."""
  import subprocess

  try:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        command,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
        creationflags=creationflags,
    )
    stdout_lines = []
    # Stream stdout live so the viewer sees lines as they arrive
    try:
      for raw in iter(proc.stdout.readline, b""):
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        stdout_lines.append(line)
        if line.strip():
          logger.info("[TOOL_STDOUT] run_command %s", line)
      proc.stdout.close()
      stderr_bytes = proc.stderr.read()
      proc.stderr.close()
      proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
      proc.kill()
      proc.wait()
      return {"error": f"Timed out after {timeout}s"}
    return {
        "stdout": "\n".join(stdout_lines),
        "stderr": stderr_bytes.decode("utf-8", errors="replace"),
        "returncode": proc.returncode,
    }
  except Exception as e:
    return {"error": str(e)}


@mcp.tool()
def run_script(
    script: str, interpreter: str = "powershell", timeout: int = 60
) -> dict:
  """Write a script to a temp file and execute it. interpreter: powershell or cmd."""
  import os
  import subprocess
  import tempfile

  ext = ".ps1" if "powershell" in interpreter.lower() else ".bat"
  with tempfile.NamedTemporaryFile(
      mode="w", suffix=ext, delete=False, encoding="utf-8"
  ) as f:
    f.write(script)
    tmp = f.name
  try:
    if "powershell" in interpreter.lower():
      cmd = f'powershell -ExecutionPolicy Bypass -File "{tmp}"'
    else:
      cmd = f'cmd /c "{tmp}"'
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
    )
    stdout_lines = []
    # Stream stdout live so the viewer sees lines as they arrive
    try:
      for raw in iter(proc.stdout.readline, b""):
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        stdout_lines.append(line)
        if line.strip():
          logger.info("[TOOL_STDOUT] run_script %s", line)
      proc.stdout.close()
      stderr_bytes = proc.stderr.read()
      proc.stderr.close()
      proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
      proc.kill()
      proc.wait()
      return {"error": f"Timed out after {timeout}s"}
    return {
        "stdout": "\n".join(stdout_lines),
        "stderr": stderr_bytes.decode("utf-8", errors="replace"),
        "returncode": proc.returncode,
    }
  except Exception as e:
    return {"error": str(e)}
  finally:
    try:
      os.unlink(tmp)
    except Exception:
      pass


@mcp.tool()
def get_log() -> dict:
  """Return the last 100 lines of the server log."""
  try:
    log = SCRIPT_DIR / "server.log"
    lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    return {"lines": lines[-100:]}
  except Exception as e:
    return {"error": str(e)}


@mcp.tool()
def get_system_stats() -> dict:
  """Return current CPU %, RAM usage."""
  from system_tools import get_system_stats as _fn

  return _fn()


@mcp.tool()
def get_gpu_info() -> dict:
  """Return GPU name, driver version, and VRAM."""
  from system_tools import get_gpu_info as _fn

  return _fn()


@mcp.tool()
def get_system_info() -> dict:
  """Return hostname, username, OS, drives."""
  import os
  import platform
  import shutil
  import socket

  drives = []
  for d in "CDEFGH":
    p = Path(f"{d}:\\")
    if p.exists():
      try:
        usage = shutil.disk_usage(p)
        drives.append({
            "drive": f"{d}:",
            "total_gb": round(usage.total / 1e9, 1),
            "free_gb": round(usage.free / 1e9, 1),
        })
      except Exception:
        drives.append({"drive": f"{d}:", "error": "unreadable"})
  return {
      "hostname": socket.gethostname(),
      "user": os.environ.get("USERNAME", "unknown"),
      "os": platform.platform(),
      "drives": drives,
  }


@mcp.tool()
def terminate_process(name_or_pid: str, force: bool = True) -> dict:
  """Terminate a running process by name or PID."""
  from system_tools import terminate_process as _fn

  return _fn(name_or_pid, force)


@mcp.tool()
def list_processes(filter_name: str = "", sort_by: str = "name") -> dict:
  """List running processes with memory usage."""
  from system_tools import list_processes as _fn

  return _fn(filter_name, sort_by)


@mcp.tool()
def fix_rdp() -> dict:
  """Restart the RDP service to fix Remote Desktop connectivity issues."""
  import subprocess

  cmds = ["net stop TermService /y", "net start TermService"]
  results = []
  creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
  for cmd in cmds:
    r = subprocess.run(
        cmd,
        shell=True,
        capture_output=True,
        text=True,
        creationflags=creationflags,
    )
    results.append(
        {"cmd": cmd, "stdout": r.stdout.strip(), "returncode": r.returncode}
    )
  return {"results": results}


# ---------------------------------------------------------------------------
# Git tools
# ---------------------------------------------------------------------------


@mcp.tool()
def git_status(repo: str) -> dict:
  """Show the working tree status (branch + changed files) for a git repository."""
  from git_tools import GitStatusInput
  from git_tools import git_status as _fn
  return _fn(GitStatusInput(repo=repo))


@mcp.tool()
def git_add(repo: str, files: list[str] | None = None) -> dict:
  """Stage files in a git repository. Defaults to staging all changes ('.')."""
  from git_tools import GitAddInput
  from git_tools import git_add as _fn
  return _fn(GitAddInput(repo=repo, files=files or ["."]))


@mcp.tool()
def git_commit(repo: str, message: str, allow_empty: bool = False) -> dict:
  """Commit staged changes with a message. Returns the short commit hash."""
  from git_tools import GitCommitInput
  from git_tools import git_commit as _fn
  return _fn(GitCommitInput(repo=repo, message=message, allow_empty=allow_empty))


@mcp.tool()
def git_push(repo: str, remote: str = "origin", branch: str | None = None, set_upstream: bool = False) -> dict:
  """Push commits to a remote repository."""
  from git_tools import GitPushInput
  from git_tools import git_push as _fn
  return _fn(GitPushInput(repo=repo, remote=remote, branch=branch, set_upstream=set_upstream))


@mcp.tool()
def git_pull(repo: str, remote: str = "origin", branch: str | None = None) -> dict:
  """Pull latest commits from a remote repository."""
  from git_tools import GitPullInput
  from git_tools import git_pull as _fn
  return _fn(GitPullInput(repo=repo, remote=remote, branch=branch))


@mcp.tool()
def git_log(repo: str, n: int = 10, oneline: bool = True) -> dict:
  """Show recent commit history for a git repository."""
  from git_tools import GitLogInput
  from git_tools import git_log as _fn
  return _fn(GitLogInput(repo=repo, n=n, oneline=oneline))


@mcp.tool()
def git_diff(repo: str, staged: bool = False, file: str | None = None) -> dict:
  """Show unstaged (or staged) changes in a git repository."""
  from git_tools import GitDiffInput
  from git_tools import git_diff as _fn
  return _fn(GitDiffInput(repo=repo, staged=staged, file=file))


@mcp.tool()
def git_checkout(repo: str, branch: str, create: bool = False) -> dict:
  """Checkout a branch in a git repository, optionally creating it."""
  from git_tools import GitCheckoutInput
  from git_tools import git_checkout as _fn
  return _fn(GitCheckoutInput(repo=repo, branch=branch, create=create))


@mcp.tool()
def git_publish_file(repo: str, file: str, message: str, remote: str = "origin", branch: str | None = None) -> dict:
  """
  Stage, commit, and push a single file in one call.
  Validates the file exists, runs git add → git commit → git push, and returns a
  structured result with the commit hash and push status.

  repo:    absolute path to the git repository root
  file:    path to the file relative to the repo root
  message: commit message
  remote:  remote name (default: origin)
  branch:  branch to push (default: current branch)
  """
  from git_tools import GitPublishFileInput
  from git_tools import git_publish_file as _fn
  return _fn(GitPublishFileInput(repo=repo, file=file, message=message, remote=remote, branch=branch))


# ---------------------------------------------------------------------------
# AutoCAD tools
# ---------------------------------------------------------------------------

def _autocad_not_running_msg():
    return (
        "AutoCAD is not running or COM connection failed. "
        "Make sure AutoCAD Architecture 2027 is open with a drawing loaded."
    )


@mcp.tool()
def autocad_is_running() -> dict:
    """Check if AutoCAD is reachable via COM automation."""
    from autocad_bridge import is_running
    running = is_running()
    return {
        "running": running,
        "status":  "online" if running else "offline",
        "note":    "" if running else _autocad_not_running_msg(),
    }


@mcp.tool()
def autocad_get_drawing_info(max_entities: int = 500) -> dict:
    """
    Get a complete snapshot of the active AutoCAD drawing:
    layers, blocks, xrefs, layouts, entity type counts, drawing units, limits,
    and up to max_entities entities with full geometry details.
    Call this first to orient yourself before making any changes.
    """
    from autocad_tools import GetDrawingInfoInput, get_drawing_info
    return get_drawing_info(GetDrawingInfoInput(max_entities=max_entities))


@mcp.tool()
def autocad_get_layer_info(layer_name: str | None = None) -> dict:
    """Get properties of one layer or all layers: color, linetype, on/off, frozen, locked."""
    from autocad_tools import GetLayerInfoInput, get_layer_info
    return get_layer_info(GetLayerInfoInput(layer_name=layer_name))


@mcp.tool()
def autocad_create_layer(name: str, color: int = 7, linetype: str = "Continuous") -> dict:
    """Create a new layer in the active drawing."""
    from autocad_tools import CreateLayerInput, create_layer
    return create_layer(CreateLayerInput(name=name, color=color, linetype=linetype))


@mcp.tool()
def autocad_set_current_layer(name: str) -> dict:
    """Set the active drawing layer."""
    from autocad_tools import SetCurrentLayerInput, set_current_layer
    return set_current_layer(SetCurrentLayerInput(name=name))


@mcp.tool()
def autocad_add_line(
    x1: float, y1: float, z1: float = 0.0,
    x2: float = 0.0, y2: float = 0.0, z2: float = 0.0,
    layer: str | None = None,
) -> dict:
    """Draw a line in the active drawing's modelspace."""
    from autocad_tools import AddLineInput, add_line
    return add_line(AddLineInput(x1=x1, y1=y1, z1=z1, x2=x2, y2=y2, z2=z2, layer=layer))


@mcp.tool()
def autocad_add_circle(
    cx: float, cy: float, cz: float = 0.0,
    radius: float = 1.0,
    layer: str | None = None,
) -> dict:
    """Draw a circle in modelspace."""
    from autocad_tools import AddCircleInput, add_circle
    return add_circle(AddCircleInput(cx=cx, cy=cy, cz=cz, radius=radius, layer=layer))


@mcp.tool()
def autocad_add_text(
    text: str,
    x: float, y: float, z: float = 0.0,
    height: float = 2.5,
    layer: str | None = None,
) -> dict:
    """Add a single-line text entity to modelspace."""
    from autocad_tools import AddTextInput, add_text
    return add_text(AddTextInput(text=text, x=x, y=y, z=z, height=height, layer=layer))


@mcp.tool()
def autocad_move_entity(handle: str, dx: float, dy: float, dz: float = 0.0) -> dict:
    """Move an entity by a relative delta vector. Use the handle from autocad_get_drawing_info."""
    from autocad_tools import MoveEntityInput, move_entity
    return move_entity(MoveEntityInput(handle=handle, dx=dx, dy=dy, dz=dz))


@mcp.tool()
def autocad_change_entity_layer(handle: str, layer_name: str) -> dict:
    """Move an entity to a different layer."""
    from autocad_tools import ChangeEntityLayerInput, change_entity_layer
    return change_entity_layer(ChangeEntityLayerInput(handle=handle, layer_name=layer_name))


@mcp.tool()
def autocad_get_sysvar(varname: str) -> dict:
    """Read an AutoCAD system variable (e.g. 'CLAYER', 'INSUNITS', 'DIMSCALE')."""
    from autocad_tools import GetSysvarInput, get_sysvar
    return get_sysvar(GetSysvarInput(varname=varname))


@mcp.tool()
def autocad_set_sysvar(varname: str, value: Any) -> dict:
    """Set an AutoCAD system variable."""
    from autocad_tools import SetSysvarInput, set_sysvar
    return set_sysvar(SetSysvarInput(varname=varname, value=value))


@mcp.tool()
def autocad_zoom_extents() -> dict:
    """Zoom to extents so all drawing geometry is visible."""
    from autocad_tools import ZoomExtentsInput, zoom_extents
    return zoom_extents(ZoomExtentsInput())


@mcp.tool()
def autocad_save_drawing(path: str | None = None) -> dict:
    """Save the active drawing. Pass a path to SaveAs, or leave empty to save in place."""
    from autocad_tools import SaveDrawingInput, save_drawing
    return save_drawing(SaveDrawingInput(path=path))


@mcp.tool()
def autocad_purge_drawing() -> dict:
    """Purge unused layers, blocks, linetypes and other named objects from the drawing."""
    from autocad_tools import PurgeDrawingInput, purge_drawing
    return purge_drawing(PurgeDrawingInput())


@mcp.tool()
def autocad_run_lisp(expression: str) -> dict:
    """
    Execute any AutoLISP expression in the active AutoCAD session.
    This is the escape hatch for operations not covered by other tools.
    Examples:
      '(getvar \"CLAYER\")'         — read current layer
      '(command \"._ZOOM\" \"E\")'  — zoom extents via command
      '(vl-load-com)'               — load Visual LISP COM support
    """
    from autocad_tools import RunLispInput, run_lisp
    return run_lisp(RunLispInput(expression=expression))


@mcp.tool()
def autocad_delete_entity(handle: str) -> dict:
    """Delete an entity from modelspace by its handle (from autocad_get_drawing_info)."""
    from autocad_tools import DeleteEntityInput, delete_entity
    return delete_entity(DeleteEntityInput(handle=handle))


@mcp.tool()
def autocad_add_polyline(
    points: list[list[float]],
    closed: bool = False,
    layer: str | None = None,
) -> dict:
    """Add a lightweight polyline to modelspace. points is a list of [x, y] pairs."""
    from autocad_tools import AddPolylineInput, add_polyline
    return add_polyline(AddPolylineInput(points=points, closed=closed, layer=layer))


@mcp.tool()
def autocad_capture_viewport(output_path: str) -> dict:
    """
    Capture the AutoCAD window to a PNG file on disk and return the file path.
    Returns path only — NO base64 in the response.
    After calling this, pass the returned path to read_image_for_vision
    to visually inspect the drawing as a proper image (not base64 text).

    Workflow:
      1. autocad_capture_viewport → gets path
      2. read_image_for_vision(path) → agent sees the drawing visually
    """
    from autocad_tools import CaptureViewportInput, capture_viewport
    return capture_viewport(CaptureViewportInput(output_path=output_path))


# ---------------------------------------------------------------------------
# 3ds Max tools
# ---------------------------------------------------------------------------

def _max_not_running_msg():
    return (
        "3ds Max is not running or the MCP Bridge is not loaded. "
        "In 3ds Max run: fileIn @\"C:\\\\Users\\\\Administrator\\\\Local Image Processing MCP Server (Windows)\\\\LaptopMCP\\\\3dsmax_extension\\\\mcp_bridge.ms\""
    )


@mcp.tool()
def max_capture_viewport(
    output_path: str | None = None,
    width: int = 800,
    height: int = 600,
) -> dict:
    """
    Capture the current 3ds Max viewport and return it as an inline base64 image
    for immediate visual verification.

    ALWAYS call this after creating or modifying geometry/materials to visually
    confirm the result looks correct before reporting success.

    Returns base64 JPEG inline — no separate file read needed.
    output_path: optional path to also save the file to disk.
    width/height: capture resolution (default 800x600 for fast response).
    """
    import os, tempfile, base64, io
    from max_bridge import run_maxscript_json, MaxNotRunning, MaxError

    if not output_path:
        output_path = os.path.join(tempfile.gettempdir(), "max_viewport_snapshot.jpg").replace("\\", "/")
    else:
        output_path = output_path.replace("\\", "/")

    ms = f'grabViewport filename:@"{output_path}"'
    try:
        run_maxscript_json(ms)
        if not os.path.exists(output_path):
            return {"status": "failed", "error": "grabViewport did not produce a file"}

        from PIL import Image
        img = Image.open(output_path)
        img.thumbnail((width, height), Image.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=82)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        return {
            "mime_type": "image/jpeg",
            "base64": b64,
            "width": img.width,
            "height": img.height,
            "size_kb": round(len(buf.getvalue()) / 1024, 1),
            "saved_path": output_path,
            "status": "captured",
        }
    except MaxNotRunning:
        raise RuntimeError(_max_not_running_msg())
    except MaxError as e:
        raise RuntimeError(f"3ds Max error: {e}")
    except Exception as e:
        raise RuntimeError(f"Capture failed: {e}")


@mcp.tool()
def max_run_script(code: str) -> dict:
    """
    Execute ANY MAXScript code directly in the live 3ds Max instance.
    This is the primary tool for all 3ds Max operations.

    ALWAYS use this when asked to do anything in 3ds Max that no other tool covers.
    NEVER say 'there is no tool for this' — this executes arbitrary MAXScript.

    After creating/modifying geometry, call max_capture_viewport to visually verify.

    Examples:
      Get object count:  "objects.count"
      Create box:        "b = box name:\\"MyBox\\" length:100 width:100 height:100; b.name"
      Move object:       "$.pos = [10,0,0]"
      Apply material:    "$.material = Standardmaterial diffuse:(color 255 0 0)"

    On error returns {ms_error: true, message: "..."} — read and retry.
    """
    try:
        from max_bridge import run_maxscript_json, MaxNotRunning, MaxError
        result = run_maxscript_json(code)
        if isinstance(result, dict) and result.get("ms_error"):
            return {"status": "ms_error", "error": result.get("message"),
                    "hint": "MAXScript raised an error. Fix the code and retry."}
        return {"result": result, "status": "ok"}
    except MaxNotRunning:
        raise RuntimeError(_max_not_running_msg())
    except MaxError as e:
        return {"status": "ms_error", "error": str(e),
                "hint": "MAXScript raised an error. Fix the code and retry."}


@mcp.tool()
def max_get_scene_info() -> dict:
    """
    Get a full overview of the current 3ds Max scene:
    object count, list with types and positions, materials, cameras, file path.
    Use this first to orient yourself before making changes.
    """
    try:
        from max_bridge import send_named_command, MaxNotRunning, MaxError
        import json
        raw = send_named_command("get_scene_info")
        if isinstance(raw, str):
            return json.loads(raw)
        return raw
    except MaxNotRunning:
        raise RuntimeError(_max_not_running_msg())
    except MaxError as e:
        raise RuntimeError(f"3ds Max error: {e}")


@mcp.tool()
def max_get_selection() -> dict:
    """
    Get all currently selected objects in 3ds Max with names, types and positions.
    """
    try:
        from max_bridge import send_named_command, MaxNotRunning, MaxError
        import json
        raw = send_named_command("get_selection")
        if isinstance(raw, str):
            return json.loads(raw)
        return raw
    except MaxNotRunning:
        raise RuntimeError(_max_not_running_msg())
    except MaxError as e:
        raise RuntimeError(f"3ds Max error: {e}")


@mcp.tool()
def max_get_materials() -> dict:
    """
    List all materials currently used in the scene with names and class types.
    """
    try:
        from max_bridge import send_named_command, MaxNotRunning, MaxError
        import json
        raw = send_named_command("get_materials")
        if isinstance(raw, str):
            return json.loads(raw)
        return raw
    except MaxNotRunning:
        raise RuntimeError(_max_not_running_msg())
    except MaxError as e:
        raise RuntimeError(f"3ds Max error: {e}")


@mcp.tool()
def max_is_running() -> dict:
    """Check if the 3ds Max MCP Bridge is running and reachable on port 9877."""
    from max_bridge import is_running
    running = is_running()
    return {
        "running": running,
        "host": "127.0.0.1",
        "port": 9877,
        "status": "online" if running else "offline",
        "note": "" if running else _max_not_running_msg(),
    }


# ---------------------------------------------------------------------------
# SketchUp tools
# ---------------------------------------------------------------------------

def _sketchup_not_running_msg():
    return (
        "SketchUp is not running or the MCP Bridge extension is not started. "
        "Open SketchUp, then: Plugins → MCP Bridge → Start Server."
    )


@mcp.tool()
def sketchup_ping() -> dict:
    """Check if the SketchUp MCP Bridge is running and reachable on port 9876."""
    from sketchup_bridge import is_running
    running = is_running()
    return {
        "running": running,
        "host": "127.0.0.1",
        "port": 9876,
        "status": "online" if running else "offline",
        "note": "" if running else _sketchup_not_running_msg(),
    }


@mcp.tool()
def sketchup_run_ruby(code: str, timeout: float = 30.0) -> Any:
    """Execute arbitrary Ruby code inside the live SketchUp instance and return the result."""
    from sketchup_bridge import run_ruby_json, SketchUpNotRunning, SketchUpError
    try:
        return run_ruby_json(code, timeout=timeout)
    except SketchUpNotRunning:
        raise RuntimeError(_sketchup_not_running_msg())
    except SketchUpError as e:
        raise RuntimeError(f"SketchUp error: {e}")


@mcp.tool()
def sketchup_get_scene_info() -> dict:
    """Get a full overview of the current SketchUp scene: entities, materials, layers, camera."""
    from sketchup_tools import AnalyzeSceneInput, analyze_scene
    return analyze_scene(AnalyzeSceneInput())


@mcp.tool()
def sketchup_prepare_scene(
    purge_unused: bool = True,
    fix_reversed_faces: bool = False,
    remove_hidden_geometry: bool = False,
) -> dict:
    """Optimize the SketchUp model for production rendering."""
    from sketchup_tools import PrepareSceneInput, prepare_scene_for_rendering
    return prepare_scene_for_rendering(PrepareSceneInput(
        purge_unused=purge_unused,
        fix_reversed_faces=fix_reversed_faces,
        remove_hidden_geometry=remove_hidden_geometry,
    ))


@mcp.tool()
def sketchup_analyze_render_setup() -> dict:
    """Inspect the V-Ray rendering setup in the current SketchUp scene."""
    from sketchup_tools import AnalyzeRenderSetupInput, analyze_render_setup
    return analyze_render_setup(AnalyzeRenderSetupInput())


@mcp.tool()
def sketchup_optimize_render_setup(goals: str = "") -> dict:
    """Generate V-Ray render setup recommendations based on current scene and stated goals."""
    from sketchup_tools import OptimizeRenderSetupInput, optimize_render_setup
    return optimize_render_setup(OptimizeRenderSetupInput(goals=goals))


@mcp.tool()
def sketchup_material_assistant(instruction: str, material_name: str | None = None) -> dict:
    """Apply a natural-language material change to the open SketchUp model."""
    from sketchup_tools import MaterialAssistantInput, material_assistant
    return material_assistant(MaterialAssistantInput(instruction=instruction, material_name=material_name))


@mcp.tool()
def sketchup_create_vray_material(description: str, material_name: str | None = None) -> dict:
    """Generate a complete physically-based V-Ray material from a natural language description."""
    from sketchup_tools import CreateVRayMaterialInput, create_vray_material
    return create_vray_material(CreateVRayMaterialInput(description=description, material_name=material_name))


@mcp.tool()
def sketchup_lighting_assistant(instruction: str) -> dict:
    """Analyze scene lighting and provide targeted improvement recommendations."""
    from sketchup_tools import LightingAssistantInput, lighting_assistant
    return lighting_assistant(LightingAssistantInput(instruction=instruction))


@mcp.tool()
def sketchup_render_diagnostics(issue: str) -> dict:
    """Diagnose a V-Ray rendering issue and provide specific fix recommendations."""
    from sketchup_tools import RenderDiagnosticsInput, render_diagnostics
    return render_diagnostics(RenderDiagnosticsInput(issue=issue))


@mcp.tool()
def sketchup_texture_management(action: str = "report") -> dict:
    """Audit scene textures: find missing files, duplicates, generate a usage report."""
    from sketchup_tools import TextureManagementInput, texture_management
    return texture_management(TextureManagementInput(action=action))


@mcp.tool()
def sketchup_generate_scene_report() -> dict:
    """Generate a complete scene report: stats, rendering readiness, materials, lighting, issues."""
    from sketchup_tools import GenerateSceneReportInput, generate_scene_report
    return generate_scene_report(GenerateSceneReportInput())


# ---------------------------------------------------------------------------
# Google Drive tools
# ---------------------------------------------------------------------------


@mcp.tool()
def gdrive_list_files(
    folder_id: str | None = None,
    query: str | None = None,
    page_size: int = 50,
    include_trashed: bool = False,
    order_by: str = "modifiedTime desc",
) -> dict:
    """List files/folders in a Google Drive folder.

    folder_id: Drive folder ID (default: root).
    query: Extra Drive query string e.g. \"mimeType='image/jpeg'\".
    """
    from gdrive_tools import GDriveListFilesInput, gdrive_list_files as _fn
    return _fn(GDriveListFilesInput(
        folder_id=folder_id, query=query, page_size=page_size,
        include_trashed=include_trashed, order_by=order_by,
    ))


@mcp.tool()
def gdrive_search(
    query: str,
    full_text: bool = False,
    mime_type: str | None = None,
    page_size: int = 50,
    include_trashed: bool = False,
) -> dict:
    """Search Google Drive by file name (or content with full_text=True).

    query: search term.
    mime_type: filter e.g. 'application/pdf', 'image/jpeg'.
    full_text: search inside file content (slower).
    """
    from gdrive_tools import GDriveSearchInput, gdrive_search as _fn
    return _fn(GDriveSearchInput(
        query=query, full_text=full_text, mime_type=mime_type,
        page_size=page_size, include_trashed=include_trashed,
    ))


@mcp.tool()
def gdrive_get_file_info(file_id: str) -> dict:
    """Get detailed metadata for a specific Google Drive file by its ID."""
    from gdrive_tools import GDriveGetFileInfoInput, gdrive_get_file_info as _fn
    return _fn(GDriveGetFileInfoInput(file_id=file_id))


@mcp.tool()
def gdrive_download_file(file_id: str, output_path: str) -> dict:
    """Download a file from Google Drive to a local path.

    Google Docs/Sheets/Slides are automatically exported to Office formats.
    """
    from gdrive_tools import GDriveDownloadFileInput, gdrive_download_file as _fn
    return _fn(GDriveDownloadFileInput(file_id=file_id, output_path=output_path))


@mcp.tool()
def gdrive_list_shared_drives() -> dict:
    """List all shared drives (Team Drives) the account has access to."""
    from gdrive_tools import gdrive_list_shared_drives as _fn
    return _fn()


@mcp.tool()
def gdrive_quota_status() -> dict:
    """Return current Drive API quota usage for today (no API call made — free to check anytime)."""
    from gdrive_tools import gdrive_quota_status as _fn
    return _fn()


@mcp.tool()
def gdrive_delete_file(file_id: str, permanent: bool = False) -> dict:
    """Trash or permanently delete a file from Google Drive.

    file_id: The Drive file ID to delete.
    permanent: If False (default), moves to Trash (recoverable). If True, deletes forever — no undo.
    """
    from gdrive_tools import GDriveDeleteFileInput, gdrive_delete_file as _fn
    return _fn(GDriveDeleteFileInput(file_id=file_id, permanent=permanent))


@mcp.tool()
def gdrive_empty_trash() -> dict:
    """Permanently delete ALL files currently in Google Drive Trash.

    This is irreversible and frees up storage immediately. Use with caution.
    """
    from gdrive_tools import gdrive_empty_trash as _fn
    return _fn()


# ---------------------------------------------------------------------------
# Gmail tools
# ---------------------------------------------------------------------------

@mcp.tool()
def gmail_search_messages(
    query: str,
    max_results: int = 50,
    page_token: str | None = None,
) -> dict:
    """Search Gmail messages using Gmail query operators.

    query: Gmail search syntax e.g. 'has:attachment larger:10M', 'from:noreply', 'in:spam', 'older_than:1y'.
    max_results: up to 500.
    page_token: for pagination (from previous response next_page_token).
    """
    from gmail_tools import GmailSearchInput, gmail_search_messages as _fn
    return _fn(GmailSearchInput(query=query, max_results=max_results, page_token=page_token))


@mcp.tool()
def gmail_search_threads(
    query: str,
    max_results: int = 50,
    page_token: str | None = None,
) -> dict:
    """Search Gmail threads (conversations) using Gmail query operators."""
    from gmail_tools import GmailSearchThreadsInput, gmail_search_threads as _fn
    return _fn(GmailSearchThreadsInput(query=query, max_results=max_results, page_token=page_token))


@mcp.tool()
def gmail_get_message(message_id: str, include_body: bool = False) -> dict:
    """Get full metadata (and optionally plain-text body) of a single Gmail message.

    include_body: if True, returns decoded text body (capped at 4000 chars) and attachment list.
    """
    from gmail_tools import GmailGetMessageInput, gmail_get_message as _fn
    return _fn(GmailGetMessageInput(message_id=message_id, include_body=include_body))


@mcp.tool()
def gmail_list_labels() -> dict:
    """List all Gmail labels (system + user-created) with message/thread counts."""
    from gmail_tools import gmail_list_labels as _fn
    return _fn()


@mcp.tool()
def gmail_modify_labels(
    message_ids: list[str],
    add_labels: list[str] = [],
    remove_labels: list[str] = [],
) -> dict:
    """Bulk-modify labels on Gmail messages.

    message_ids: list of message IDs.
    add_labels: label IDs to add e.g. ['STARRED'].
    remove_labels: label IDs to remove e.g. ['UNREAD', 'INBOX'].
    """
    from gmail_tools import GmailModifyLabelsInput, gmail_modify_labels as _fn
    return _fn(GmailModifyLabelsInput(message_ids=message_ids, add_labels=add_labels, remove_labels=remove_labels))


@mcp.tool()
def gmail_trash_message(message_id: str) -> dict:
    """Move a single Gmail message to Trash (recoverable)."""
    from gmail_tools import GmailTrashInput, gmail_trash_message as _fn
    return _fn(GmailTrashInput(message_id=message_id))


@mcp.tool()
def gmail_trash_thread(thread_id: str) -> dict:
    """Move an entire Gmail thread (conversation) to Trash (recoverable)."""
    from gmail_tools import GmailTrashThreadInput, gmail_trash_thread as _fn
    return _fn(GmailTrashThreadInput(thread_id=thread_id))


@mcp.tool()
def gmail_delete_message_permanently(message_id: str) -> dict:
    """Permanently delete a Gmail message — bypasses Trash, no undo."""
    from gmail_tools import GmailDeleteInput, gmail_delete_message_permanently as _fn
    return _fn(GmailDeleteInput(message_id=message_id))


@mcp.tool()
def gmail_delete_thread_permanently(thread_id: str) -> dict:
    """Permanently delete an entire Gmail thread — bypasses Trash, no undo."""
    from gmail_tools import GmailDeleteThreadInput, gmail_delete_thread_permanently as _fn
    return _fn(GmailDeleteThreadInput(thread_id=thread_id))


@mcp.tool()
def gmail_empty_trash() -> dict:
    """Permanently delete ALL messages in Gmail Trash. Irreversible."""
    from gmail_tools import gmail_empty_trash as _fn
    return _fn()


@mcp.tool()
def gmail_empty_spam() -> dict:
    """Permanently delete ALL messages in Gmail Spam. Irreversible."""
    from gmail_tools import gmail_empty_spam as _fn
    return _fn()


@mcp.tool()
def gmail_get_storage() -> dict:
    """Get Google account storage breakdown — total used vs available (Gmail + Drive + Photos combined)."""
    from gmail_tools import gmail_get_storage as _fn
    return _fn()


@mcp.tool()
def gmail_send_message(
    to: str,
    subject: str,
    body: str,
    cc: str | None = None,
    bcc: str | None = None,
    reply_to_message_id: str | None = None,
    attachment_paths: list[str] = [],
    gdrive_attachment_ids: list[str] = [],
) -> dict:
    """Send an email immediately via Gmail. Actually sends — not a draft.

    to: recipient address(es), comma-separated for multiple.
    attachment_paths: list of local file paths to attach.
    gdrive_attachment_ids: list of Drive file IDs to download and attach.
    reply_to_message_id: optional Gmail message ID to thread the reply correctly.
    """
    from gmail_tools import GmailSendInput, gmail_send_message as _fn
    return _fn(GmailSendInput(
        to=to, subject=subject, body=body,
        cc=cc, bcc=bcc, reply_to_message_id=reply_to_message_id,
        attachment_paths=attachment_paths,
        gdrive_attachment_ids=gdrive_attachment_ids,
    ))


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
  try:
    logger.info("LaptopMCP starting on http://127.0.0.1:8766")
    mcp.run(transport="streamable-http", host="127.0.0.1", port=8766, path="/mcp")
  except Exception as err:
    logger.error("Error launching LaptopMCP server: %s", err)
    print("\n" + "=" * 60)
    print("ERROR: LaptopMCP failed to start!")
    print("=" * 60)
    traceback.print_exc()
    print("=" * 60)
    input("\nPress Enter to exit...")
    sys.exit(1)