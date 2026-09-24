This is a solid challenge — essentially replacing LayOut with a controlled, automated pipeline that outputs consultant-grade PDFs directly from SketchUp scenes. Here's how I'd architect this.

---

## Architecture Overview

The core stack is:
- **SketchUp Ruby API** — scene/camera/style control and export trigger
- **Python (ReportLab or WeasyPrint)** — PDF assembly with title block template
- **A local MCP bridge or batch script** — to wire them together

SketchUp handles the viewport exports (PNG/SVG per scene), Python assembles them into the final PDF with your exact title block, borders, scale bars, and annotations.

---

## Phase 1: SketchUp Scene Standards Setup

Every view that will appear on a sheet needs to be a named Scene with:
- Camera position locked
- Style assigned (see below)
- Layer/tag visibility locked
- Shadow settings frozen

### Line Weight Standardization via Styles

Create a dedicated Style for documentation exports. Key settings to lock down:

```
- Edges: On, Color by Material OFF, Profile width: 2, Depth Cue: Off
- Back Edges: Off  
- Extension: Off
- Endpoints: Off
- Jitter: Off
- Face Settings: Monochrome or Hidden Line (no textures in technical views)
- Background: White
- Watermark: Off
```

Save this as a shared Style file (`.style`) and distribute it across the team. Every project imports it.

---

## Phase 2: Ruby Plugin — Scene Exporter

This plugin adds a right-click or Extensions menu option to export all documentation scenes to PNG at a defined resolution/scale, then hand off to the Python assembler.

**File:** `su_doc_exporter.rb`

```ruby
require 'sketchup'
require 'json'
require 'open3'

module DocExporter
  EXPORT_DIR = File.join(Dir.home, 'su_doc_exports')
  PYTHON_SCRIPT = File.join(__dir__, 'assemble_pdf.py')
  # Resolution multiplier: 96dpi * scale = effective DPI
  EXPORT_SCALE = 4  # gives ~384dpi for A3

  def self.export_documentation_scenes
    model = Sketchup.active_model
    pages = model.pages

    unless pages.length > 0
      UI.messagebox('No scenes found. Create scenes for each documentation view first.')
      return
    end

    # Prompt for sheet size
    prompts = ['Sheet Size (A3/A2/A1)', 'Scale (e.g. 1:100)', 'Project Name', 'Drawing Number']
    defaults = ['A3', '1:100', model.name, 'DR-001']
    input = UI.inputbox(prompts, defaults, 'Export Settings')
    return unless input

    sheet_size, scale_str, project_name, drawing_number = input

    FileUtils.mkdir_p(EXPORT_DIR)

    exported = []
    orig_page = pages.selected_page

    pages.each do |page|
      next unless page.name.start_with?('DOC_')  # Convention: prefix doc scenes with DOC_

      pages.selected_page = page
      model.active_view.refresh

      # Force the documentation style
      apply_doc_style(model)

      filename = "#{page.name.gsub(/[^a-zA-Z0-9_-]/, '_')}.png"
      filepath = File.join(EXPORT_DIR, filename)

      opts = {
        filename: filepath,
        width: sheet_pixel_width(sheet_size),
        height: sheet_pixel_height(sheet_size),
        antialias: true,
        transparent: false,
        compression: 0.9
      }

      model.active_view.write_image(opts)

      exported << {
        scene: page.name,
        file: filepath,
        description: page.description
      }

      puts "Exported: #{page.name}"
    end

    # Restore original scene
    pages.selected_page = orig_page if orig_page

    # Write manifest for Python assembler
    manifest = {
      project: project_name,
      drawing_number: drawing_number,
      scale: scale_str,
      sheet_size: sheet_size,
      date: Time.now.strftime('%d %b %Y'),
      views: exported
    }

    manifest_path = File.join(EXPORT_DIR, 'manifest.json')
    File.write(manifest_path, JSON.pretty_generate(manifest))

    # Launch Python PDF assembler
    cmd = "python \"#{PYTHON_SCRIPT}\" \"#{manifest_path}\""
    stdout, stderr, status = Open3.capture3(cmd)

    if status.success?
      output_pdf = File.join(EXPORT_DIR, "#{project_name}_#{drawing_number}.pdf")
      UI.messagebox("PDF exported successfully:\n#{output_pdf}")
      # Open the PDF
      UI.openURL("file:///#{output_pdf.gsub('\\', '/')}")
    else
      UI.messagebox("PDF assembly failed:\n#{stderr}")
    end
  end

  def self.apply_doc_style(model)
    style = model.styles['DOC_Standard']
    if style
      model.styles.selected_style = style
    else
      UI.messagebox("Warning: 'DOC_Standard' style not found. Using current style.")
    end
  end

  def self.sheet_pixel_width(size)
    # At EXPORT_SCALE multiplier, 96dpi base
    dims = { 'A4' => 794, 'A3' => 1123, 'A2' => 1587, 'A1' => 2245 }
    (dims[size] || 1123) * EXPORT_SCALE
  end

  def self.sheet_pixel_height(size)
    dims = { 'A4' => 1123, 'A3' => 1587, 'A2' => 2245, 'A1' => 3179 }
    (dims[size] || 1587) * EXPORT_SCALE
  end

  unless file_loaded?(__FILE__)
    UI.add_separator_to_menu('Extensions')
    menu = UI.menu('Extensions').add_submenu('DOC Exporter')
    menu.add_item('Export Documentation PDF') { export_documentation_scenes }
    file_loaded(__FILE__)
  end
end
```

---

## Phase 3: Python PDF Assembler

This is where the template fidelity lives. ReportLab gives pixel-perfect control over title blocks, viewports, text, and borders.

**Install once:** `pip install reportlab Pillow`

**File:** `assemble_pdf.py`

```python
import sys
import json
from pathlib import Path
from reportlab.lib.pagesizes import A3, A2, A1, A4, landscape
from reportlab.lib.units import mm
from reportlab.lib import colors
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from PIL import Image

SHEET_SIZES = {
    'A4': A4, 'A3': A3, 'A2': A2, 'A1': A1
}

# Title block dimensions (mm) — adjust to match your template exactly
TITLE_BLOCK = {
    'height': 40,       # mm from bottom
    'margin': 10,       # mm border from edge
    'line_weight': 0.5, # pt
}

BRAND = {
    'company': 'YOUR FIRM NAME',
    'address': '123 Design Street, City',
    'website': 'www.yourfirm.com',
    'logo': None,  # path to logo PNG, or None
}

def get_page_size(size_str, orientation='landscape'):
    base = SHEET_SIZES.get(size_str.upper(), A3)
    if orientation == 'landscape':
        return landscape(base)
    return base

def draw_border(c, pw, ph):
    """Outer drawing border with margin"""
    m = TITLE_BLOCK['margin'] * mm
    c.setStrokeColor(colors.black)
    c.setLineWidth(0.75)
    c.rect(m, m, pw - 2*m, ph - 2*m)

def draw_title_block(c, pw, ph, meta):
    """Professional title block at bottom of sheet"""
    m = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    tb_y = m  # bottom of usable area
    tb_w = pw - 2*m

    c.setStrokeColor(colors.black)
    c.setLineWidth(0.5)

    # Main title block box
    c.rect(m, tb_y, tb_w, tb_h)

    # Vertical dividers — adjust proportions to your template
    col_widths = [0.30, 0.25, 0.15, 0.15, 0.15]  # fractions of tb_w
    x = m
    for i, frac in enumerate(col_widths[:-1]):
        x += frac * tb_w
        c.line(x, tb_y, x, tb_y + tb_h)

    # Horizontal divider (splits each column in half)
    mid_y = tb_y + tb_h / 2
    c.line(m, mid_y, m + tb_w, mid_y)

    # --- Text content ---
    c.setFillColor(colors.black)

    # Col 1: Project / Company
    c.setFont('Helvetica-Bold', 8)
    c.drawString(m + 3*mm, tb_y + tb_h - 6*mm, BRAND['company'])
    c.setFont('Helvetica', 7)
    c.drawString(m + 3*mm, tb_y + tb_h - 12*mm, meta.get('project', ''))
    c.setFont('Helvetica', 6)
    c.drawString(m + 3*mm, tb_y + 4*mm, BRAND['address'])

    # Col 2: Drawing title (scene name, cleaned up)
    col2_x = m + col_widths[0] * tb_w
    scene_title = meta.get('scene', '').replace('DOC_', '').replace('_', ' ').title()
    c.setFont('Helvetica-Bold', 9)
    c.drawString(col2_x + 3*mm, tb_y + tb_h - 8*mm, scene_title)
    c.setFont('Helvetica', 7)
    c.drawString(col2_x + 3*mm, tb_y + 4*mm, meta.get('description', ''))

    # Col 3: Scale
    col3_x = col2_x + col_widths[1] * tb_w
    c.setFont('Helvetica', 6)
    c.drawString(col3_x + 2*mm, tb_y + tb_h - 6*mm, 'SCALE')
    c.setFont('Helvetica-Bold', 8)
    c.drawString(col3_x + 2*mm, tb_y + 4*mm, meta.get('scale', '1:100'))

    # Col 4: Date / Revision
    col4_x = col3_x + col_widths[2] * tb_w
    c.setFont('Helvetica', 6)
    c.drawString(col4_x + 2*mm, tb_y + tb_h - 6*mm, 'DATE')
    c.setFont('Helvetica', 7)
    c.drawString(col4_x + 2*mm, tb_y + 4*mm, meta.get('date', ''))

    # Col 5: Drawing number
    col5_x = col4_x + col_widths[3] * tb_w
    c.setFont('Helvetica', 6)
    c.drawString(col5_x + 2*mm, tb_y + tb_h - 6*mm, 'DRAWING NO.')
    c.setFont('Helvetica-Bold', 9)
    c.drawString(col5_x + 2*mm, tb_y + 4*mm, meta.get('drawing_number', ''))

    # Optional logo
    if BRAND['logo'] and Path(BRAND['logo']).exists():
        c.drawImage(BRAND['logo'], m + 2*mm, tb_y + 2*mm,
                    width=25*mm, height=tb_h - 4*mm, preserveAspectRatio=True)

def draw_viewport(c, image_path, pw, ph):
    """Fit the view image into the usable area above title block"""
    m = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    vp_x = m
    vp_y = m + tb_h
    vp_w = pw - 2*m
    vp_h = ph - 2*m - tb_h

    img = ImageReader(image_path)
    c.drawImage(img, vp_x, vp_y, width=vp_w, height=vp_h,
                preserveAspectRatio=True, anchor='c')

def draw_scale_bar(c, pw, ph, scale_str):
    """Simple graphical scale bar, bottom-left of viewport"""
    m = TITLE_BLOCK['margin'] * mm
    tb_h = TITLE_BLOCK['height'] * mm
    bar_y = m + tb_h + 5*mm
    bar_x = m + 5*mm

    try:
        denom = int(scale_str.split(':')[1])
    except:
        denom = 100

    # 5m real-world = bar length in mm on paper
    bar_real_m = 5
    bar_len_mm = (bar_real_m * 1000 / denom)  # mm on paper
    bar_len = bar_len_mm * mm

    c.setStrokeColor(colors.black)
    c.setFillColor(colors.black)
    c.setLineWidth(0.5)

    # Bar segments (alternating black/white)
    seg = bar_len / 5
    for i in range(5):
        if i % 2 == 0:
            c.setFillColor(colors.black)
        else:
            c.setFillColor(colors.white)
        c.rect(bar_x + i*seg, bar_y, seg, 2*mm, fill=1, stroke=1)

    c.setFillColor(colors.black)
    c.setFont('Helvetica', 5)
    c.drawString(bar_x, bar_y + 3*mm, '0')
    c.drawString(bar_x + bar_len - 5, bar_y + 3*mm, f'{bar_real_m}m')
    c.drawString(bar_x + bar_len/2 - 5, bar_y + 3*mm, f'{bar_real_m//2}m')
    c.setFont('Helvetica', 6)
    c.drawString(bar_x, bar_y - 4*mm, f'Scale {scale_str}')

def assemble_pdf(manifest_path):
    with open(manifest_path) as f:
        manifest = json.load(f)

    output_dir = Path(manifest_path).parent
    output_path = output_dir / f"{manifest['project']}_{manifest['drawing_number']}.pdf"

    pw, ph = get_page_size(manifest.get('sheet_size', 'A3'))

    c = canvas.Canvas(str(output_path), pagesize=(pw, ph))
    c.setTitle(f"{manifest['project']} — {manifest['drawing_number']}")
    c.setAuthor(BRAND['company'])

    for i, view in enumerate(manifest['views']):
        if i > 0:
            c.showPage()

        img_path = view['file']
        if not Path(img_path).exists():
            print(f"Warning: image not found: {img_path}")
            continue

        meta = {
            **manifest,
            'scene': view['scene'],
            'description': view.get('description', ''),
        }
        # Increment drawing number per sheet: DR-001, DR-002...
        meta['drawing_number'] = f"{manifest['drawing_number'][:-3]}{str(i+1).zfill(3)}"

        draw_border(c, pw, ph)
        draw_viewport(c, img_path, pw, ph)
        draw_title_block(c, pw, ph, meta)
        draw_scale_bar(c, pw, ph, manifest.get('scale', '1:100'))

    c.save()
    print(f"PDF saved: {output_path}")

if __name__ == '__main__':
    assemble_pdf(sys.argv[1])
```

---

## Phase 4: Team Transition Strategy

### Immediate (Week 1–2)
1. Distribute the `DOC_Standard` style file to all team members
2. Establish the `DOC_` scene naming convention — any scene meant for documentation gets this prefix
3. Run the exporter on one existing project to baseline the output quality

### Short-term (Week 3–6)
4. Create a scene template SketchUp file (`.skp`) with pre-configured scenes, tags, and the DOC_Standard style — this becomes the project template
5. Define a tag structure that mirrors your drawing types: `DOC_Existing`, `DOC_Proposed`, `DOC_Dimensions`, `DOC_Annotations`
6. Customize the title block in `assemble_pdf.py` to match your exact firm template — logo, colors, column layout

### Medium-term (Month 2–3)
7. Add multi-viewport sheets: the assembler can place multiple smaller images on one sheet (floor plan + detail + section), controlled by a scene naming convention like `DOC_PLAN_01`, `DOC_SECTION_01`
8. Integrate dimension callouts as SketchUp 3D text or via Python text overlays
9. Add a revision table to the title block driven by a JSON revision log

### Hardening for Consultants
- Export at minimum **A3 at 4x scale** (~300+ DPI) — the current setup does this
- Use **Hidden Line** or **Monochrome** style, never textured views in technical submittals
- Lock camera to **parallel projection** for all plan/elevation/section scenes
- Add north arrow as a watermark or overlay in the Python assembler

---

## File Placement

```
SketchUp Plugins folder (typically C:\Users\[you]\AppData\Roaming\SketchUp\SketchUp 20xx\SketchUp\Plugins\)
├── su_doc_exporter.rb
└── assemble_pdf.py        ← same folder, Ruby calls it by __dir__
```

---

The key insight here is that SketchUp handles what it's good at (3D view rendering) and Python handles what it's good at (precise PDF layout). The title block template is 100% code-controlled, so it's perfectly consistent across every sheet, every project, every team member — no human error in LayOut.

Want me to extend this with multi-viewport sheet layouts, a revision history table, or integrate it into the existing MCP server you have running?