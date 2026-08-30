# Selection Studio — Agent Reference

> This file is the authoritative technical reference for AI agents working on this codebase.
> It documents architecture, module responsibilities, data flow, known constraints, and
> rules that must be respected when making any change. Read this before touching any file.

---

## How to Run

```bash
cd smart-selection-refactored
python server.py        # serves app + BG Remove API on port 7790
```

Open `http://127.0.0.1:7790`. The server handles both static file serving and the
`/remove-bg` POST endpoint. No separate servers needed.

---

## Stack

- Pure vanilla JS (ES modules, no bundler, no framework)
- Single HTML entry point: `index.html`
- CSS: `css/styles.css` + `css/gen-fill.css`
- Python backend: `server.py` (stdlib only + rembg for BG remove)
- All JS loaded as `<script type="module">` — `app.js` is the only entry point

---

## Module Map

Every module has a single stated responsibility. Do not mix concerns across modules.

| File | Owns |
|------|------|
| `app.js` | Boot, event wiring, tool routing. No algorithms, no rendering. |
| `state.js` | All mutable global state. Exported as named lets + setter functions. |
| `document.js` | Document/layer data model. No DOM, no canvas, no UI. |
| `layers.js` | Controlled mutation API for `appDocument.layers[]`. All layer mutations go through `layerStore`. |
| `renderer.js` | Sole writer to `imageCanvas`. Composites layers bottom→top. Use `requestRender()` to schedule, `render()` only at init. |
| `history.js` | Single undo/redo manager (`historyManager`). All undoable ops push here. No direct canvas writes. |
| `canvas.js` | Zoom/pan, image load, `renderOverlay()` (selectionCanvas drawing), animation loop. |
| `ui.js` | DOM reads/writes for controls, `updateUIContext(tool)` for options bar switching, cursor management. |
| `selection.js` | All CPU selection algorithms (wand, quick, lasso, rect, smart, object). Owns `boundaryPixels` contour computation. Exposes `onMaskChange(fn)` for listeners and `notifyMaskChange()` to trigger them. |
| `ai-selection.js` | AI select (GrabCut-style CPU). Spawns `ai-worker.js` off-thread. |
| `ai-worker.js` | Web Worker. Receives mask job, returns refined mask. No DOM access. |
| `bg-remove.js` | Calls `/remove-bg` Python endpoint. Creates result layer. Manages compare state. |
| `gen-fill.js` | Generative fill UI panel (float/docked). Currently mock — `_MOCK = true`. |
| `move-tool.js` | Layer drag-move. Shift=axis lock, Ctrl=duplicate-then-move. Pushes `layerMoved` history on mouseup. |
| `transform-tool.js` | Free transform (scale, rotate, flip). Reads `selectionCanvas` for cursor/events since it sits on top. |
| `align-tool.js` | Layer alignment, fit, fill relative to document bounds. All ops undoable. |
| `crop-tool.js` | Crop/expand canvas. Overlay on `.canvas-container`. Hit zone is a transparent div. Pushes `crop` history. |
| `layers-panel.js` | Layers sidebar rendering, drag reorder, visibility, lock, opacity. |

---

## State Architecture

**Single source of truth: `state.js`**

All state is exported as `let` variables with explicit setter functions.
Never mutate state fields directly from outside `state.js`.

Key state fields:

```
documentOpen        bool    — false until New/Open
canvasWidth/Height  int     — current doc dimensions in pixels
zoom                float   — current view zoom (1.0 = 100%)
panX/panY           float   — current view pan offset
currentTool         string  — active tool id
currentMode         string  — 'replace'|'add'|'subtract'
globalSelectionMask Uint8Array — 1=selected, 0=not, length = W*H
boundaryPixels      Array   — flat pixel indices of selection boundary, in contour order
dashOffset          float   — animated offset for marching ants / dashed lines
```

**Layer data shape** (from `document.js`):

```js
{
  id:        string,          // 'layer_N'
  name:      string,
  visible:   bool,
  locked:    bool,
  opacity:   float,           // 0..1
  blendMode: string,          // 'normal' | future modes
  offsetX:   int,             // position of layer within doc
  offsetY:   int,
  scaleX:    float,           // transform scale
  scaleY:    float,
  rotation:  float,           // degrees
  flipH:     bool,
  flipV:     bool,
  content: {
    type:      'raster'|'empty',
    imageData: ImageData,     // null for empty layers
    width:     int,
    height:    int,
  }
}
```

---

## Rendering Pipeline

```
layerStore mutation
      ↓
  requestRender()          ← batch scheduling (rAF)
      ↓
  renderer.render()        ← composites all layers bottom→top onto imageCanvas
      ↓
  renderOverlay()          ← canvas.js, draws selection/tool overlays on selectionCanvas
```

**Critical rule**: Only `renderer.js` writes to `imageCanvas`. Everything else uses
`requestRender()`. Direct `getContext('2d').drawImage/putImageData` on `imageCanvas`
outside renderer.js is forbidden.

---

## History System

All undoable operations push a command object to `historyManager`:

```js
historyManager.push({ kind, before, after, ... })
```

Supported `kind` values:

| kind | What it undoes |
|------|----------------|
| `selection` | globalSelectionMask change |
| `layerContent` | Layer ImageData change |
| `layerProperty` | visible/opacity/blendMode/locked/name |
| `layerCreated` | Layer added |
| `layerDeleted` | Layer removed |
| `layerDuplicated` | Layer duplicated |
| `layerReordered` | Layer stack order |
| `layerMoved` | offsetX/offsetY |
| `layerTransform` | scaleX/Y/rotation/flip |
| `crop` | Canvas crop/expand (resizes all layers + doc) |

`_cloneContent(layer.content)` from `history.js` is the canonical deep-copy function
for layer content. Use it for before/after snapshots — never spread or assign ImageData directly.

---

## Tool System

Tools are radio inputs with `name="tool"` in `index.html`. The change event is caught
in `app.js` and routes to `updateUIContext(tool)` in `ui.js`.

**Adding a new tool:**
1. Add radio + label to the toolbar in `index.html`
2. Add an `opt-group` with `data-tools="your-tool"` in the options bar
3. Add a `STATUS_HINTS` and `TOOL_NAMES` entry in `ui.js`
4. Handle `mousedown/mousemove/mouseup` routing in `app.js`
5. Create a `your-tool.js` module following the existing pattern

**`updateUIContext(tool)` in `ui.js`:**
- Shows/hides options bar groups by matching `data-tools` attributes
- Sets cursor on `imageCanvas`
- Removes `body.tool-move` and `body.tool-transform` classes for all non-move/transform tools
- The `#deselectGroup` has class `opt-group-always` — it is never hidden by this function

---

## Coordinate System

- Doc space: `0,0` = top-left of document, units = document pixels
- Screen space: client pixels (mouse event coordinates)
- Convert screen → doc: `clientToCanvas(clientX, clientY)` in `canvas.js`
  - Uses `imageCanvas.getBoundingClientRect()` and the canvas width/height ratio
- The view transform (`zoom`, `panX`, `panY`) is applied as CSS transform on
  `#canvasWorkspace`: `translate(panX, panY) scale(zoom)` with `transformOrigin: 50% 50%`

---

## Canvas DOM Structure

```
.canvas-container          ← flex center, overflow:hidden, position:relative
  └── #canvasWorkspace     ← CSS transform target (zoom/pan), checkerboard bg
        ├── #imageCanvas   ← document pixels, written by renderer.js only
        └── #selectionCanvas ← overlay (marching ants, tool handles), pointer-events:none
```

During crop tool:
```
.canvas-container
  ├── #canvasWorkspace     (same as above)
  ├── #cropOverlayCanvas   ← visual crop shade/handles (pointer-events:none, inset:0)
  └── #cropHitZone         ← transparent full-area div, captures all pointer events
```

---

## Selection Overlay (Marching Ants)

Drawn in `renderOverlay()` in `canvas.js`, called every animation frame.

- `state.boundaryPixels` — array of flat pixel indices in contour order,
  computed by `rebuildContoursFromGlobalMask()` in `selection.js`
- Rendering: two-pass ImageData write into `selectionCanvas`
  - Pass 1: all boundary pixels → white (solid visible outline)
  - Pass 2: animated black segments using `(i + offset) % dashPeriod`
- `dashPeriod = 20`, half black / half white
- `state.dashOffset` increments at `0.025 * deltaMs` per frame, wraps at 200
- The `Math.floor(dashOffset) % dashPeriod` gives the integer animation offset

For dashed stroke overlays (rect-marquee drag preview, lasso):
- Use `setLineDash([5, 3])` with `lineDashOffset = -(dashOffset % 8)`
- Never multiply `dashOffset` by large factors — it accumulates to ~200

---

## CSS Layout Rules

- Workspace background: `#3a3a3a` (neutral grey, set via `--bg-workspace`)
- Canvas background: white/grey checkerboard (`#FFFFFF` + `#E5E5E5`, `24px` squares)
- `.canvas-container` has `overflow: hidden` — do not change this for any tool
- `.canvas-workspace` has `contain: none` — do not add `contain: layout/style`
  as it breaks absolutely-positioned children coordinate systems
- The `#deselectGroup` uses `display:flex !important` (class `opt-group-always`)
  and is hidden only by `body.no-document`

---

## Python Backend (`server.py`)

Endpoints:
- `GET /` and static file serving — serves the app
- `POST /remove-bg` — accepts `{ image: base64, model: string }`, returns `{ result: base64 }`

Models: `u2net` (fast), `isnet-general-use` (quality), `u2net_human_seg` (portraits).
Model files cached at `~/.rembg/models/` after first download.

---

## Known Constraints / Rules

1. **No bundler** — all imports must be relative paths with `.js` extensions.
   Dynamic imports are fine but must also use `.js`.

2. **No direct imageCanvas writes outside renderer.js** — violations break the
   layer composite and cause ghost pixels.

3. **No `_notifyMaskChange` from outside `selection.js`** — use the exported
   `notifyMaskChange()` function. `onMaskChange(fn)` is for registering listeners only.

4. **History before render** — always push to `historyManager` before calling
   `requestRender()`. The renderer reads the current state; history needs the before snapshot.

5. **Layer content cloning** — always use `_cloneContent()` for ImageData snapshots.
   Never assign `ImageData` by reference in history entries.

6. **`cropTool_mousedown/mousemove/mouseup` in app.js are no-ops** — the crop tool
   handles its own events via `#cropHitZone`. The exports exist for API compatibility only.

7. **`opt-group-always` groups must not have `data-tools`** — they are shown/hidden
   by their own CSS class and the `no-document` body class, not by `updateUIContext`.

8. **Zoom/pan transform origin is `50% 50%` of `#canvasWorkspace`** — any overlay
   positioned relative to the workspace must account for this when computing screen coords.
