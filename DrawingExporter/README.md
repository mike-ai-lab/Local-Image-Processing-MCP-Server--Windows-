# DOC Exporter — SketchUp → PDF Documentation Pipeline

## Files

```
DrawingExporter/
├── su_doc_exporter.rb              ← Drop into SketchUp Plugins folder (loader)
├── su_doc_exporter/
│   ├── main.rb                     ← Core Ruby plugin logic
│   └── assemble_pdf.py             ← Python PDF assembler
├── test_assembler.py               ← Standalone test (no SketchUp needed)
└── README.md
```

## Step 1 — Install Python dependencies

```
pip install reportlab
```

Pillow is NOT required (removed — was unused).

## Step 2 — Install the plugin

Copy BOTH of these into your SketchUp Plugins folder:
- `su_doc_exporter.rb`
- `su_doc_exporter/` (the whole folder)

Plugins folder location:
- Windows: `C:\Users\[you]\AppData\Roaming\SketchUp\SketchUp 20xx\SketchUp\Plugins\`
- Mac:     `~/Library/Application Support/SketchUp 20xx/SketchUp/Plugins/`

Restart SketchUp. You will see `Extensions → DOC Exporter`.

## Step 3 — Prepare your SketchUp model

1. Create scenes for each view you want exported
2. Prefix every documentation scene with `DOC_`
   - Examples: `DOC_FLOOR_PLAN`, `DOC_NORTH_ELEV`, `DOC_SECTION_AA`
3. In each scene, set:
   - Camera: **Parallel Projection** (the plugin enforces this, but set it anyway)
   - Style: **DOC_Standard** (create and save this style — see note below)
   - Tag/Layer visibility locked
4. Import and save a style named exactly `DOC_Standard` in the model
   - Recommended settings: Hidden Line or Monochrome, Profile width 2, no Jitter/Extensions

## Step 4 — Export

`Extensions → DOC Exporter → Export Documentation PDF`

Fill in the dialog:
| Field | Example |
|-------|---------|
| Sheet Size | A3 |
| Scale | 1:100 |
| Project Name | Villa Al Areeja |
| Drawing Number | DR-001 |
| Orientation | landscape |

The plugin will:
1. Export each `DOC_` scene as a high-res PNG (~384 DPI)
2. Write a `manifest.json` to `~/su_doc_exports/`
3. Call `assemble_pdf.py` to build the PDF
4. Open the finished PDF automatically

## Step 5 — Debug log

Every run appends to:
```
~/su_doc_exports/doc_exporter_debug.log
```

Access it from: `Extensions → DOC Exporter → Open Debug Log`

---

## Testing without SketchUp

```bash
cd DrawingExporter
python test_assembler.py
```

This generates synthetic scene PNGs, runs the assembler, and opens the output folder.
Check `test_output/doc_exporter_debug.log` for full run details.

## Customising the title block

Edit `BRAND` dict at the top of `su_doc_exporter/assemble_pdf.py`:

```python
BRAND = {
    'company': 'YOUR FIRM NAME',
    'address': '123 Design Street, City',
    'website': 'www.yourfirm.com',
    'logo':    r'C:\path\to\logo.png',  # or None
}
```

Column proportions are in `col_fracs = [0.30, 0.25, 0.15, 0.15, 0.15]` — adjust to match your template.
