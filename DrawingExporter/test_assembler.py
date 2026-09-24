"""
test_assembler.py — End-to-end test for assembler (v1 and v2)
Run from DrawingExporter/ directory:

    python test_assembler.py        # tests v1 (assemble_pdf.py)
    python test_assembler.py --v2   # tests v2 (assemble_pdf_v2.py)

Outputs to test_output/:
    TEST_PROJECT_DR-001.pdf      (v1)
    TEST_PROJECT_DR-001_v2.pdf   (v2)
    doc_exporter_debug.log       (shared, appended)
"""

import json
import sys
import os
import subprocess
from pathlib import Path

OUTPUT_DIR    = Path(__file__).parent / 'test_output'
MANIFEST_PATH = OUTPUT_DIR / 'manifest.json'

ASSEMBLER_V1  = Path(__file__).parent / 'su_doc_exporter' / 'assemble_pdf.py'
ASSEMBLER_V2  = Path(__file__).parent / 'su_doc_exporter' / 'assemble_pdf_v2.py'


def make_dummy_png(path: Path, label: str, width=2000, height=1414):
    """Generate a valid test PNG via Pillow (preferred) or minimal stdlib fallback."""
    try:
        from PIL import Image as PilImage, ImageDraw
        img  = PilImage.new('RGB', (width, height), color=(248, 248, 248))
        draw = ImageDraw.Draw(img)
        draw.rectangle([40, 40, width - 40, height - 40], outline=(180, 180, 180), width=6)
        cx, cy = width // 2, height // 2
        text = label.replace('DOC_', '').replace('_', ' ')
        draw.text((cx, cy), text, fill=(140, 140, 140), anchor='mm')
        img.save(str(path), 'PNG')
        print(f"  PNG: {path.name}  ({width}x{height})  [Pillow]")
    except ImportError:
        import struct, zlib
        def chunk(name: bytes, data: bytes) -> bytes:
            crc = zlib.crc32(name + data) & 0xFFFFFFFF
            return struct.pack('>I', len(data)) + name + data + struct.pack('>I', crc)
        raw = (b'\x00' + b'\xFF\xFF\xFF' * width) * height
        ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
        png = (b'\x89PNG\r\n\x1a\n'
               + chunk(b'IHDR', ihdr)
               + chunk(b'IDAT', zlib.compress(raw, 1))
               + chunk(b'IEND', b''))
        path.write_bytes(png)
        print(f"  PNG: {path.name}  ({width}x{height})  [stdlib]")


def run_assembler(assembler_path: Path) -> tuple:
    """Returns (exit_code, stdout_text)."""
    print(f"\nAssembler: {assembler_path.name}")
    result = subprocess.run(
        [sys.executable, str(assembler_path), str(MANIFEST_PATH)],
        capture_output=True, text=True
    )
    if result.stdout.strip():
        print("--- stdout ---")
        print(result.stdout.strip())
    if result.stderr.strip():
        print("--- stderr ---")
        print(result.stderr.strip())
    print(f"Exit code: {result.returncode}")
    return result.returncode, result.stdout


def main():
    use_v2 = '--v2' in sys.argv
    assembler = ASSEMBLER_V2 if use_v2 else ASSEMBLER_V1
    version_tag = 'v2' if use_v2 else 'v1'

    print("=" * 60)
    print(f"DOC Exporter — Assembler Test [{version_tag}]")
    print("=" * 60)

    if not assembler.exists():
        print(f"ERROR: assembler not found: {assembler}")
        return 1

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    scenes = [
        ('DOC_FLOOR_PLAN',  'Ground floor plan showing all spaces'),
        ('DOC_NORTH_ELEV',  'North elevation — street facing'),
        ('DOC_SECTION_AA',  'Longitudinal section through living areas'),
    ]

    print("\nGenerating test PNGs...")
    views = []
    for scene_name, description in scenes:
        img_path = OUTPUT_DIR / f"{scene_name}.png"
        make_dummy_png(img_path, scene_name, width=6348, height=4492)
        views.append({
            'scene':       scene_name,
            'file':        str(img_path),
            'description': description,
        })

    manifest = {
        'project':        'TEST PROJECT',
        'drawing_number': 'DR-001',
        'scale':          '1:100',
        'sheet_size':     'A3',
        'orientation':    'landscape',
        'date':           '22 Sep 2026',
        'views':          views,
    }

    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    print(f"Manifest: {MANIFEST_PATH}")

    rc, stdout_text = run_assembler(assembler)

    # Parse expected PDF from assembler stdout (PDF_OUTPUT:<path>)
    expected_pdf = None
    for line in stdout_text.splitlines():
        if line.startswith('PDF_OUTPUT:'):
            expected_pdf = Path(line.split(':', 1)[1].strip())
            break

    # Fallback: find newest PDF in output dir matching project name
    if expected_pdf is None or not expected_pdf.exists():
        candidates = sorted(OUTPUT_DIR.glob('TEST_PROJECT_DR-001*.pdf'),
                            key=lambda p: p.stat().st_mtime, reverse=True)
        expected_pdf = candidates[0] if candidates else None
    log_file     = OUTPUT_DIR / 'doc_exporter_debug.log'

    print("\n" + "=" * 60)
    if expected_pdf.exists():
        size_kb = expected_pdf.stat().st_size // 1024
        print(f"OK  PDF: {expected_pdf.name}  ({size_kb} KB)")
    else:
        print(f"FAIL  PDF not found: {expected_pdf}")

    if log_file.exists():
        print(f"OK  Log: {log_file.name}")
        lines = log_file.read_text(encoding='utf-8').splitlines()
        print("\n--- last 15 log lines ---")
        for line in lines[-15:]:
            print(line)
    else:
        print(f"FAIL  Log not found")

    print("=" * 60)

    if expected_pdf.exists() and sys.platform == 'win32':
        os.startfile(str(OUTPUT_DIR))

    return 0 if expected_pdf.exists() else 1


if __name__ == '__main__':
    sys.exit(main())
