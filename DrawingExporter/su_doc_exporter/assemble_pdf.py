"""
assemble_pdf.py — PDF assembler for DOC Exporter
Called by SketchUp Ruby plugin via IO.popen.

Fixes applied vs original design:
  - Unused PIL import removed
  - Drawing number increment uses regex (handles any prefix format)
  - KeyError risks replaced with .get() fallbacks
  - ZeroDivisionError guard in scale bar
  - Path sanitization on project name
  - Portrait/landscape orientation from manifest
  - Auto-install of missing dependencies
  - Full debug logging to doc_exporter_debug.log (same dir as manifest)
"""

import sys
import json
import re
import logging
from pathlib import Path
from datetime import datetime

# ── Dependency guard ──────────────────────────────────────────────────────────
try:
    from reportlab.lib.pagesizes import A4, A3, A2, A1, landscape, portrait
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.pdfgen import canvas as rl_canvas
    from reportlab.lib.utils import ImageReader
except ImportError:
    import subprocess
    print("[WARN] reportlab not found — installing...")
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'reportlab'])
    from reportlab.lib.pagesizes import A4, A3, A2, A1, landscape, portrait
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.pdfgen import canvas as rl_canvas
    from reportlab.lib.utils import ImageReader

# ── Constants ─────────────────────────────────────────────────────────────────

SHEET_SIZES = {'A4': A4, 'A3': A3, 'A2': A2, 'A1': A1}

TITLE_BLOCK = {
    'height': 40,    # mm
    'margin': 10,    # mm
}

# ── Customise these for your firm ─────────────────────────────────────────────
BRAND = {
    'company': 'YOUR FIRM NAME',
    'address': '123 Design Street, City',
    'website': 'www.yourfirm.com',
    'logo':    None,   # absolute path to PNG, or None
}

# ── Logging setup ─────────────────────────────────────────────────────────────

def setup_logging(log_path: Path) -> logging.Logger:
    logger = logging.getLogger('doc_exporter')
    logger.setLevel(logging.DEBUG)

    fmt = logging.Formatter('[%(asctime)s] [%(levelname)s] %(message)s',
                            datefmt='%Y-%m-%d %H:%M:%S')

    # File handler — appends to same log as Ruby side
    fh = logging.FileHandler(str(log_path), encoding='utf-8')
    fh.setFormatter(fmt)
    logger.addHandler(fh)

    # Stdout handler so Ruby's IO.popen captures it too
    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(fmt)
    sh.stream = open(sys.stdout.fileno(), mode='w', encoding='utf-8', buffering=1, closefd=False)
    logger.addHandler(sh)

    return logger


log: logging.Logger = None  # set in assemble_pdf() once log path is known

# ── Helpers ───────────────────────────────────────────────────────────────────

def sanitize_filename(s: str) -> str:
    return re.sub(r'[^\w\s\-]', '_', s).strip().replace(' ', '_')


def increment_drawing_number(base: str, index: int) -> str:
    """
    Increments trailing digits in any drawing number format.
    'DR-001' + 2  → 'DR-003'
    'A-1-001' + 1 → 'A-1-002'
    'DRAW' + 0    → 'DRAW-001'
    """
    match = re.match(r'^(.*?)(\d+)$', base)
    if match:
        prefix, num = match.groups()
        return f"{prefix}{str(index + 1).zfill(max(len(num), 3))}"
    return f"{base}-{str(index + 1).zfill(3)}"


def get_page_size(size_str: str, orientation: str):
    base = SHEET_SIZES.get(size_str.upper(), A3)
    return portrait(base) if orientation == 'portrait' else landscape(base)

# ── Drawing functions ─────────────────────────────────────────────────────────

def draw_border(c, pw: float, ph: float):
    m = TITLE_BLOCK['margin'] * mm
    c.setStrokeColor(colors.black)
    c.setLineWidth(0.75)
    c.rect(m, m, pw - 2 * m, ph - 2 * m)
    log.debug(f"Border drawn: {pw:.1f}x{ph:.1f} pt, margin {m:.1f} pt")


def draw_title_block(c, pw: float, ph: float, meta: dict):
    m    = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    tb_y = m
    tb_w = pw - 2 * m

    c.setStrokeColor(colors.black)
    c.setLineWidth(0.5)
    c.rect(m, tb_y, tb_w, tb_h)

    # Column proportions: [company, title, scale, date, drawing_no]
    col_fracs = [0.30, 0.25, 0.15, 0.15, 0.15]
    col_xs = [m]
    for frac in col_fracs[:-1]:
        col_xs.append(col_xs[-1] + frac * tb_w)
        c.line(col_xs[-1], tb_y, col_xs[-1], tb_y + tb_h)

    mid_y = tb_y + tb_h / 2
    c.line(m, mid_y, m + tb_w, mid_y)

    c.setFillColor(colors.black)

    # Col 0 — Company / Project
    c.setFont('Helvetica-Bold', 8)
    c.drawString(col_xs[0] + 3 * mm, tb_y + tb_h - 6 * mm, BRAND['company'])
    c.setFont('Helvetica', 7)
    c.drawString(col_xs[0] + 3 * mm, tb_y + tb_h - 12 * mm, meta.get('project', ''))
    c.setFont('Helvetica', 6)
    c.drawString(col_xs[0] + 3 * mm, tb_y + 4 * mm, BRAND['address'])

    # Col 1 — Drawing title
    scene_title = meta.get('scene', '').replace('DOC_', '').replace('_', ' ').title()
    desc        = meta.get('description', '')
    c.setFont('Helvetica-Bold', 9)
    c.drawString(col_xs[1] + 3 * mm, tb_y + tb_h - 8 * mm, scene_title)
    if desc:
        c.setFont('Helvetica', 7)
        c.drawString(col_xs[1] + 3 * mm, tb_y + 4 * mm, desc[:60])

    # Col 2 — Scale
    c.setFont('Helvetica', 6)
    c.drawString(col_xs[2] + 2 * mm, tb_y + tb_h - 6 * mm, 'SCALE')
    c.setFont('Helvetica-Bold', 8)
    c.drawString(col_xs[2] + 2 * mm, tb_y + 4 * mm, meta.get('scale', '1:100'))

    # Col 3 — Date
    c.setFont('Helvetica', 6)
    c.drawString(col_xs[3] + 2 * mm, tb_y + tb_h - 6 * mm, 'DATE')
    c.setFont('Helvetica', 7)
    c.drawString(col_xs[3] + 2 * mm, tb_y + 4 * mm, meta.get('date', ''))

    # Col 4 — Drawing number
    c.setFont('Helvetica', 6)
    c.drawString(col_xs[4] + 2 * mm, tb_y + tb_h - 6 * mm, 'DRAWING NO.')
    c.setFont('Helvetica-Bold', 9)
    c.drawString(col_xs[4] + 2 * mm, tb_y + 4 * mm, meta.get('drawing_number', ''))

    # Logo (optional)
    logo_path = BRAND.get('logo')
    if logo_path and Path(logo_path).exists():
        try:
            c.drawImage(logo_path, m + 2 * mm, tb_y + 2 * mm,
                        width=25 * mm, height=tb_h - 4 * mm,
                        preserveAspectRatio=True, mask='auto')
            log.debug("Logo drawn")
        except Exception as e:
            log.warning(f"Logo draw failed: {e}")

    log.debug(f"Title block drawn for scene: {meta.get('scene', '?')}")


def draw_viewport(c, image_path: str, pw: float, ph: float):
    m    = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    vp_x = m
    vp_y = m + tb_h
    vp_w = pw - 2 * m
    vp_h = ph - 2 * m - tb_h

    try:
        img = ImageReader(image_path)
        c.drawImage(img, vp_x, vp_y, width=vp_w, height=vp_h,
                    preserveAspectRatio=True, anchor='c')
        log.debug(f"Viewport drawn: {image_path}")
    except Exception as e:
        log.error(f"Viewport draw failed for {image_path}: {e}")
        # Draw a placeholder box with error text
        c.setStrokeColor(colors.red)
        c.setLineWidth(1)
        c.rect(vp_x, vp_y, vp_w, vp_h)
        c.setFillColor(colors.red)
        c.setFont('Helvetica', 10)
        c.drawCentredString(vp_x + vp_w / 2, vp_y + vp_h / 2,
                            f"Image load error: {Path(image_path).name}")
        c.setFillColor(colors.black)


def draw_scale_bar(c, pw: float, ph: float, scale_str: str):
    m    = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    bar_y = m + tb_h + 5 * mm
    bar_x = m + 5 * mm

    try:
        denom = int(scale_str.split(':')[1])
        if denom <= 0:
            raise ValueError("Scale denominator must be > 0")
    except (IndexError, ValueError, ZeroDivisionError) as e:
        log.warning(f"Could not parse scale '{scale_str}': {e} — defaulting to 1:100")
        denom = 100

    bar_real_m  = 5          # 5 real-world metres
    bar_len_mm  = (bar_real_m * 1000) / denom   # paper length in mm
    bar_len     = bar_len_mm * mm

    c.setStrokeColor(colors.black)
    c.setLineWidth(0.5)

    seg = bar_len / 5
    for i in range(5):
        c.setFillColor(colors.black if i % 2 == 0 else colors.white)
        c.rect(bar_x + i * seg, bar_y, seg, 2 * mm, fill=1, stroke=1)

    c.setFillColor(colors.black)
    c.setFont('Helvetica', 5)
    c.drawString(bar_x,                    bar_y + 3 * mm, '0')
    c.drawString(bar_x + bar_len / 2 - 3,  bar_y + 3 * mm, f'{bar_real_m // 2}m')
    c.drawString(bar_x + bar_len - 5,      bar_y + 3 * mm, f'{bar_real_m}m')
    c.setFont('Helvetica', 6)
    c.drawString(bar_x, bar_y - 4 * mm, f'Scale  {scale_str}')

    log.debug(f"Scale bar drawn: {scale_str}, bar = {bar_len_mm:.1f}mm on paper")

# ── Main ──────────────────────────────────────────────────────────────────────

def assemble_pdf(manifest_path: str):
    manifest_path = Path(manifest_path)
    output_dir    = manifest_path.parent

    global log
    log_path = output_dir / 'doc_exporter_debug.log'
    log = setup_logging(log_path)

    log.info("=== Python assembler started ===")
    log.info(f"Manifest: {manifest_path}")
    log.info(f"Log file: {log_path}")

    try:
        with open(manifest_path, encoding='utf-8') as f:
            manifest = json.load(f)
    except Exception as e:
        log.error(f"Failed to read manifest: {e}")
        sys.exit(1)

    project        = sanitize_filename(manifest.get('project', 'PROJECT'))
    drawing_number = manifest.get('drawing_number', 'DR-001')
    scale_str      = manifest.get('scale', '1:100')
    sheet_size     = manifest.get('sheet_size', 'A3').upper()
    orientation    = manifest.get('orientation', 'landscape').lower()
    date_str       = manifest.get('date', datetime.now().strftime('%d %b %Y'))
    views          = manifest.get('views', [])

    log.info(f"Project: {project} | Sheet: {sheet_size} | Scale: {scale_str} | "
             f"Orientation: {orientation} | Views: {len(views)}")

    if not views:
        log.error("No views in manifest — nothing to assemble")
        sys.exit(1)

    pw, ph = get_page_size(sheet_size, orientation)
    log.info(f"Page size: {pw/mm:.1f} x {ph/mm:.1f} mm")

    timestamp   = datetime.now().strftime('%Y%m%d_%H%M%S')
    output_path = output_dir / f"{project}_{drawing_number}_v1_{timestamp}.pdf"
    log.info(f"Output PDF: {output_path}")

    c = rl_canvas.Canvas(str(output_path), pagesize=(pw, ph))
    c.setTitle(f"{project} — {drawing_number}")
    c.setAuthor(BRAND['company'])
    c.setSubject(f"Scale {scale_str}")

    pages_written = 0

    for i, view in enumerate(views):
        img_path = view.get('file', '')
        scene    = view.get('scene', f'VIEW_{i+1}')
        desc     = view.get('description', '')

        log.info(f"Processing page {i+1}: {scene}")

        if not Path(img_path).exists():
            log.error(f"  → Image not found: {img_path} — skipping")
            continue

        if i > 0:
            c.showPage()

        dr_num = increment_drawing_number(drawing_number, i)
        log.debug(f"  → Drawing number: {dr_num}")

        meta = {
            'project':        project,
            'scene':          scene,
            'description':    desc,
            'scale':          scale_str,
            'date':           date_str,
            'drawing_number': dr_num,
        }

        draw_border(c, pw, ph)
        draw_viewport(c, img_path, pw, ph)
        draw_title_block(c, pw, ph, meta)
        draw_scale_bar(c, pw, ph, scale_str)

        pages_written += 1
        log.info(f"  → Page {i+1} written")

    if pages_written == 0:
        log.error("No pages were written — all images were missing")
        sys.exit(1)

    c.save()
    log.info(f"PDF saved: {output_path} ({pages_written} page(s))")
    log.info("=== Python assembler finished ===")
    print(f"PDF_OUTPUT:{output_path}")   # machine-readable marker for Ruby to parse


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print("Usage: python assemble_pdf.py <manifest.json>")
        sys.exit(1)
    assemble_pdf(sys.argv[1])
