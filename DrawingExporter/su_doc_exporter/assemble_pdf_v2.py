"""
assemble_pdf_v2.py — High-End Revit-Standard PDF Assembler for DOC Exporter
Version: 2.1.0

Upgrades:
  - Professional Right-Vertical Title Block (Revit/CAD Standard)
  - Architectural outer frame with proper binding margin (15 mm left, 10 mm others)
  - Clean visual hierarchy with clear metadata zones, dividers, and revision table
  - Precision viewport frame, scale bar, and graphic north arrow
"""

import sys
import json
import re
import logging
from pathlib import Path
from datetime import datetime

VERSION = "2.1.0"

# ── Dependency guard ──────────────────────────────────────────────────────────
try:
    from reportlab.lib.pagesizes import A4, A3, A2, A1, landscape, portrait
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.pdfgen import canvas as rl_canvas
    from reportlab.lib.utils import ImageReader
except ImportError:
    import subprocess
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'reportlab'])
    from reportlab.lib.pagesizes import A4, A3, A2, A1, landscape, portrait
    from reportlab.lib.units import mm
    from reportlab.lib import colors
    from reportlab.pdfgen import canvas as rl_canvas
    from reportlab.lib.utils import ImageReader

# ── Layout Constants ──────────────────────────────────────────────────────────

SHEET_SIZES = {'A4': A4, 'A3': A3, 'A2': A2, 'A1': A1}

LAYOUT = {
    'margin_left':   15.0,  # mm — left binding margin
    'margin_other':  10.0,  # mm — top, bottom, right outer margin
    'tb_width':      65.0,  # mm — right vertical title block width
    'outer_line':     1.2,  # pt — sheet outer border line
    'inner_line':    0.35,  # pt — panel & viewport border line
    'accent_line':    2.5,  # pt — brand accent bar
    'text_pad':       3.0,  # mm — text padding inside cells
}

BRAND = {
    'company':  'YOUR FIRM NAME',
    'subtitle': 'ARCHITECTURE & INTERIOR DESIGN',
    'address':  '123 Design Studio, Riyadh, KSA',
    'website':  'www.yourfirm.com',
    'logo':     None,  # Path to PNG logo file
}

# High-end Architectural Colors
COLOR_PRIMARY   = colors.HexColor('#111111')
COLOR_SECONDARY = colors.HexColor('#555555')
COLOR_ACCENT    = colors.HexColor('#1A1A1A')
COLOR_BORDER    = colors.HexColor('#222222')
COLOR_LIGHT_BG  = colors.HexColor('#F8F8F8')

# ── Logging ───────────────────────────────────────────────────────────────────

def setup_logging(log_path: Path) -> logging.Logger:
    logger = logging.getLogger('doc_exporter_v2')
    logger.setLevel(logging.DEBUG)
    fmt = logging.Formatter('[%(asctime)s] [%(levelname)s] %(message)s',
                            datefmt='%Y-%m-%d %H:%M:%S')
    fh = logging.FileHandler(str(log_path), encoding='utf-8')
    fh.setFormatter(fmt)
    logger.addHandler(fh)
    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(fmt)
    sh.stream = open(sys.stdout.fileno(), mode='w', encoding='utf-8', buffering=1, closefd=False)
    logger.addHandler(sh)
    return logger

log: logging.Logger = None

# ── Helpers ───────────────────────────────────────────────────────────────────

def sanitize_filename(s: str) -> str:
    return re.sub(r'[^\w\s\-]', '_', s).strip().replace(' ', '_')


def increment_drawing_number(base: str, index: int) -> str:
    match = re.match(r'^(.*?)(\d+)$', base)
    if match:
        prefix, num = match.groups()
        return f"{prefix}{str(index + 1).zfill(max(len(num), 3))}"
    return f"{base}-{str(index + 1).zfill(3)}"


def get_page_size(size_str: str, orientation: str):
    base = SHEET_SIZES.get(size_str.upper(), A3)
    return portrait(base) if orientation == 'portrait' else landscape(base)

# ── Drawing Functions ─────────────────────────────────────────────────────────

def draw_sheet_frame(c, pw: float, ph: float):
    """Draws Revit-standard double-border sheet frame with binding edge."""
    m_left  = LAYOUT['margin_left'] * mm
    m_other = LAYOUT['margin_other'] * mm

    # Outer primary border
    c.setStrokeColor(COLOR_PRIMARY)
    c.setLineWidth(LAYOUT['outer_line'])
    c.rect(m_left, m_other, pw - m_left - m_other, ph - 2 * m_other)

    # Secondary offset frame line (0.8 mm inside)
    offset = 0.8 * mm
    c.setLineWidth(LAYOUT['inner_line'])
    c.rect(m_left + offset, m_other + offset, 
           pw - m_left - m_other - 2 * offset, ph - 2 * m_other - 2 * offset)


def draw_vertical_title_block(c, pw: float, ph: float, meta: dict):
    """Draws professional vertical title block on the right edge."""
    m_left  = LAYOUT['margin_left'] * mm
    m_other = LAYOUT['margin_other'] * mm
    tb_w    = LAYOUT['tb_width'] * mm
    pad     = LAYOUT['text_pad'] * mm

    tb_x1 = pw - m_other - tb_w
    tb_y1 = m_other
    tb_y2 = ph - m_other
    tb_h  = tb_y2 - tb_y1

    # Vertical divider splitting Viewport from Title Block
    c.setStrokeColor(COLOR_PRIMARY)
    c.setLineWidth(LAYOUT['outer_line'])
    c.line(tb_x1, tb_y1, tb_x1, tb_y2)

    # Top Accent Line
    c.setStrokeColor(COLOR_ACCENT)
    c.setLineWidth(LAYOUT['accent_line'])
    c.line(tb_x1, tb_y2 - 1.25 * mm, pw - m_other, tb_y2 - 1.25 * mm)

    curr_y = tb_y2 - 3 * mm

    # 1. FIRM BRANDING SECTION
    curr_y -= 12 * mm
    c.setFont('Helvetica-Bold', 11)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y + 6 * mm, BRAND['company'])
    
    c.setFont('Helvetica', 6)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, curr_y + 2.5 * mm, BRAND['subtitle'])
    c.drawString(tb_x1 + pad, curr_y - 0.5 * mm, BRAND['address'])

    # Section Line
    curr_y -= 4 * mm
    c.setStrokeColor(COLOR_BORDER)
    c.setLineWidth(LAYOUT['inner_line'])
    c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # 2. REVISION TABLE
    c.setFillColor(COLOR_LIGHT_BG)
    c.rect(tb_x1, curr_y - 5 * mm, tb_w, 5 * mm, fill=1, stroke=0)
    c.setFont('Helvetica-Bold', 6)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y - 3.5 * mm, 'REVISIONS')
    c.line(tb_x1, curr_y - 5 * mm, pw - m_other, curr_y - 5 * mm)
    
    curr_y -= 5 * mm
    rev_row_h = 4.5 * mm
    for i in range(3):
        curr_y -= rev_row_h
        c.setStrokeColor(COLOR_BORDER)
        c.setLineWidth(0.2)
        c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # Section Line
    c.setLineWidth(LAYOUT['inner_line'])
    c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # 3. PROJECT DETAILS
    curr_y -= 14 * mm
    c.setFont('Helvetica-Bold', 5.5)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, curr_y + 10.5 * mm, 'PROJECT')
    
    project_title = meta.get('project', '').replace('_', ' ').upper()
    c.setFont('Helvetica-Bold', 9)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y + 4.5 * mm, project_title[:28])

    c.setFont('Helvetica-Bold', 5.5)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, curr_y + 1.5 * mm, 'CLIENT')
    c.setFont('Helvetica', 7)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y - 2.5 * mm, 'VALUED CLIENT')

    curr_y -= 4 * mm
    c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # 4. DRAWING TITLE
    curr_y -= 16 * mm
    c.setFont('Helvetica-Bold', 5.5)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, curr_y + 12.5 * mm, 'DRAWING TITLE')

    scene_title = meta.get('scene', '').replace('DOC_', '').replace('_', ' ').upper()
    c.setFont('Helvetica-Bold', 11)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y + 6.5 * mm, scene_title)

    desc = meta.get('description', '')
    if desc:
        c.setFont('Helvetica', 6.5)
        c.setFillColor(COLOR_SECONDARY)
        c.drawString(tb_x1 + pad, curr_y + 2.0 * mm, desc[:45])

    curr_y -= 2 * mm
    c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # 5. METADATA GRID (Scale, Date, Drawn By)
    grid_h = 10 * mm
    curr_y -= grid_h
    c.line(tb_x1 + tb_w * 0.5, curr_y, tb_x1 + tb_w * 0.5, curr_y + grid_h)

    # Scale Box
    c.setFont('Helvetica-Bold', 5.5)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, curr_y + grid_h - 3 * mm, 'SCALE')
    c.setFont('Helvetica-Bold', 8)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, curr_y + 2 * mm, meta.get('scale', '1:100'))

    # Date Box
    c.setFont('Helvetica-Bold', 5.5)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + tb_w * 0.5 + pad, curr_y + grid_h - 3 * mm, 'DATE')
    c.setFont('Helvetica', 7.5)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + tb_w * 0.5 + pad, curr_y + 2 * mm, meta.get('date', ''))

    c.line(tb_x1, curr_y, pw - m_other, curr_y)

    # 6. DRAWING NUMBER (Large prominent block at base)
    dr_box_h = tb_y1 + 18 * mm
    c.setFillColor(COLOR_LIGHT_BG)
    c.rect(tb_x1, tb_y1, tb_w, dr_box_h - tb_y1, fill=1, stroke=0)
    
    c.setStrokeColor(COLOR_PRIMARY)
    c.line(tb_x1, dr_box_h, pw - m_other, dr_box_h)

    c.setFont('Helvetica-Bold', 6)
    c.setFillColor(COLOR_SECONDARY)
    c.drawString(tb_x1 + pad, dr_box_h - 4 * mm, 'SHEET NUMBER')

    c.setFont('Helvetica-Bold', 14)
    c.setFillColor(COLOR_PRIMARY)
    c.drawString(tb_x1 + pad, tb_y1 + 4 * mm, meta.get('drawing_number', 'DR-001'))


def draw_viewport(c, image_path: str, pw: float, ph: float):
    """Draws image viewport enclosed in clean inner boundary frame."""
    m_left  = LAYOUT['margin_left'] * mm
    m_other = LAYOUT['margin_other'] * mm
    tb_w    = LAYOUT['tb_width'] * mm

    vp_x = m_left + 2 * mm
    vp_y = m_other + 2 * mm
    vp_w = pw - m_left - m_other - tb_w - 4 * mm
    vp_h = ph - 2 * m_other - 4 * mm

    # Viewport boundary frame
    c.setStrokeColor(colors.HexColor('#CCCCCC'))
    c.setLineWidth(0.4)
    c.rect(vp_x, vp_y, vp_w, vp_h)

    try:
        img = ImageReader(image_path)
        # Pad image slightly inside frame
        c.drawImage(img, vp_x + 1 * mm, vp_y + 1 * mm, 
                    width=vp_w - 2 * mm, height=vp_h - 2 * mm,
                    preserveAspectRatio=True, anchor='c')
    except Exception as e:
        log.error(f"Viewport drawing failed for ({image_path}): {e}")


def draw_scale_bar_and_north(c, pw: float, ph: float, scale_str: str):
    """Places professional scale bar and north symbol in viewport lower-right."""
    m_other = LAYOUT['margin_other'] * mm
    tb_w    = LAYOUT['tb_width'] * mm

    try:
        denom = int(scale_str.split(':')[1])
        if denom <= 0:
            raise ValueError
    except (IndexError, ValueError, ZeroDivisionError):
        denom = 100

    bar_real_m = 5
    bar_len_mm = (bar_real_m * 1000) / denom
    bar_len    = bar_len_mm * mm
    bar_h      = 2.0 * mm

    bar_right = pw - m_other - tb_w - 6 * mm
    bar_x     = bar_right - bar_len
    bar_y     = m_other + 6 * mm

    c.setStrokeColor(COLOR_PRIMARY)
    c.setLineWidth(0.35)

    seg = bar_len / 4
    for i in range(4):
        c.setFillColor(COLOR_PRIMARY if i % 2 == 0 else colors.white)
        c.rect(bar_x + i * seg, bar_y, seg, bar_h, fill=1, stroke=1)

    c.setFillColor(COLOR_PRIMARY)
    c.setFont('Helvetica', 5)
    c.drawCentredString(bar_x,              bar_y + bar_h + 1.2 * mm, '0')
    c.drawCentredString(bar_x + bar_len / 2, bar_y + bar_h + 1.2 * mm, f'{bar_real_m / 2:g}m')
    c.drawCentredString(bar_x + bar_len,    bar_y + bar_h + 1.2 * mm, f'{bar_real_m}m')

    # Graphic North Arrow
    north_x = bar_x - 8 * mm
    north_y = bar_y + 1 * mm
    c.setLineWidth(0.5)
    c.line(north_x, north_y - 2 * mm, north_x, north_y + 4 * mm)
    
    path = c.beginPath()
    path.moveTo(north_x, north_y + 4 * mm)
    path.lineTo(north_x - 1.5 * mm, north_y + 1 * mm)
    path.lineTo(north_x, north_y + 2 * mm)
    path.close()
    c.setFillColor(COLOR_PRIMARY)
    c.drawPath(path, fill=1, stroke=0)

    c.setFont('Helvetica-Bold', 5)
    c.drawString(north_x - 1 * mm, north_y + 4.5 * mm, 'N')

# ── Main Function ─────────────────────────────────────────────────────────────

def assemble_pdf(manifest_path: str):
    manifest_path = Path(manifest_path)
    output_dir    = manifest_path.parent

    global log
    log_path = output_dir / 'doc_exporter_debug.log'
    log = setup_logging(log_path)

    log.info(f"=== assemble_pdf_v2 {VERSION} started ===")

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

    if not views:
        log.error("No views found in manifest")
        sys.exit(1)

    pw, ph = get_page_size(sheet_size, orientation)
    # Versioned, timestamped output — never overwrites previous runs
    timestamp   = datetime.now().strftime('%Y%m%d_%H%M%S')
    output_path = output_dir / f"{project}_{drawing_number}_v{VERSION.replace('.', '_')}_{timestamp}.pdf"

    c = rl_canvas.Canvas(str(output_path), pagesize=(pw, ph))
    c.setTitle(f"{project} — {drawing_number}")
    c.setAuthor(BRAND['company'])

    pages_written = 0

    for i, view in enumerate(views):
        img_path = view.get('file', '')
        scene    = view.get('scene', f'VIEW_{i+1}')
        desc     = view.get('description', '')

        if not Path(img_path).exists():
            log.error(f"Image missing: {img_path}")
            continue

        if i > 0:
            c.showPage()

        dr_num = increment_drawing_number(drawing_number, i)

        meta = {
            'project':        project,
            'scene':          scene,
            'description':    desc,
            'scale':          scale_str,
            'date':           date_str,
            'drawing_number': dr_num,
        }

        draw_sheet_frame(c, pw, ph)
        draw_viewport(c, img_path, pw, ph)
        draw_vertical_title_block(c, pw, ph, meta)
        draw_scale_bar_and_north(c, pw, ph, scale_str)

        pages_written += 1

    if pages_written == 0:
        sys.exit(1)

    c.save()
    log.info(f"PDF saved: {output_path} ({pages_written} page(s))")
    log.info(f"PDF_OUTPUT:{output_path}")   # also in log for Ruby fallback parser
    log.info(f"=== assemble_pdf_v2 {VERSION} finished ===")
    print(f"PDF_OUTPUT:{output_path}")


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(1)
    assemble_pdf(sys.argv[1])