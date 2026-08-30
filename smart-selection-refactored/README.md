# Selection Studio

A browser-based image selection and background removal workspace. No cloud, no subscriptions — runs entirely on your machine.

---

## Quick Start

```bash
cd smart-selection-refactored
python server.py
```

Then open **http://127.0.0.1:7790** in your browser.

`server.py` serves the app **and** handles the AI background removal API on the same port. You don't need a separate server.

> A desktop shortcut ("Selection Studio") is also available — double-click it to launch automatically.

---

## Requirements

- Python 3.9+
- Dependencies listed in `requirements.txt`

```bash
pip install -r requirements.txt
```

The three rembg AI models are cached at `C:\Users\<you>\.rembg\models\` after first use. Subsequent runs use the local cache — no re-downloading.

---

## Tools

| Tool | What it does |
|------|-------------|
| Magic Wand | Click to select a color region. Tolerance controls sensitivity. Contiguous limits to connected pixels. |
| Quick Selection | Paint a selection by dragging. Auto-stops at color edges. Tolerance and brush size adjustable. |
| Rectangular Marquee | Drag to draw a rectangle. Hold Shift for a perfect square. |
| Lasso | Freehand path selection. Draw and release to close. |
| Object Marquee | Drag around an object — auto-detects its boundary using edge analysis. |
| Smart Object | Drag a region — color clustering isolates the dominant object. |
| AI Select | Click the subject to seed, then Shift+drag to add foreground hints, Alt+drag to mark background. |
| BG Remove | AI-powered background removal using rembg. Three models available. |

### Selection Modes
All selection tools support **Replace / Add / Subtract** modes via the options bar or keyboard shortcuts:
- `Shift` → Add to selection
- `Alt` → Subtract from selection

---

## Background Removal

1. Upload an image
2. Switch to the **BG Remove** tool
3. Choose a model:
   - **General (u2net)** — fast, works on most subjects
   - **Quality (ISNet)** — higher accuracy, slower
   - **Portrait (u2net_human_seg)** — optimised for people
4. Click **▶ Remove BG**
5. Use **Export ▾** to download the result

### Export options
- Format: PNG, JPEG, WebP
- Background fill: Transparent, White, Black, or custom color

### Compare
After removing the background, the **Compare** button in the header activates a split-view slider. Drag the divider to compare the original and result side by side.

---

## Zoom & Pan

| Action | Result |
|--------|--------|
| Mouse wheel | Zoom in/out centered on cursor |
| Space + drag | Pan the canvas |
| Middle-mouse drag | Pan the canvas |
| Ctrl+= / Ctrl+- | Zoom in/out |
| Ctrl+0 | Fit to window |
| Ctrl+1 | Actual size (100%) |
| Fit / 1:1 buttons | Header zoom controls |

---

## Undo / Redo

- `Ctrl+Z` — undo (works for both selection changes and BG Remove)
- `Ctrl+Y` or `Ctrl+Shift+Z` — redo
- BG Remove is fully undoable — Ctrl+Z restores the original image pixels

---

## Reset

The **Reset** button in the header clears the image, all selections, undo history, and BG remove results. A confirmation dialog prevents accidental resets.

---

## File Structure

```
smart-selection-refactored/
├── index.html          — app shell
├── server.py           — Flask server (static files + /remove + /health)
├── launch.py           — launches server and opens browser
├── serve.ps1           — PowerShell launcher alternative
├── START.bat           — double-click launcher
├── css/
│   └── styles.css
└── js/
    ├── app.js          — entry point, event wiring
    ├── state.js        — all mutable state
    ├── ui.js           — DOM sync, status, dialogs
    ├── canvas.js       — rendering, zoom/pan, undo/redo, compare
    ├── selection.js    — all selection algorithms
    ├── ai-selection.js — AI select worker orchestration
    ├── ai-worker.js    — AI computation (Web Worker)
    └── bg-remove.js    — BG removal, export, compare
```
