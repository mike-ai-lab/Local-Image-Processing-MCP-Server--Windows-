Here is your text fully formatted in standard Markdown. No content has been skipped or altered.

---

# Invoked Context Gatherer

Full codebase inspection required before planning the layer system architecture. Need to identify every dependency on `imageCanvas`, `globalSelectionMask`, and image pixel operations across all modules.

Inspect every file in `smart-selection-refactored/js/` and `smart-selection-refactored/index.html` and `smart-selection-refactored/css/styles.css`. For each file, report:

1. Its full purpose
2. Every place that reads or writes to `imageCanvas` directly
3. Every place that reads or writes `globalSelectionMask`
4. Every place that modifies image pixels (`getImageData` / `putImageData` / `drawImage`)
5. Every undo/redo path (`undoStack`, `redoStack`, `imageUndoStack`, `imageRedoStack`)
6. Every place that loads an image (`FileReader`, `img.onload`, `drawImage`)
7. Every place that exports or downloads an image (`toBlob`, `toDataURL`)
8. Every place that references canvas dimensions (`width`, `height`, `setCanvasDimensions`)
9. BG Remove's assumptions — what it reads from canvas, what it writes back
10. The compare feature's assumptions about image data

List the files: `app.js`, `state.js`, `canvas.js`, `selection.js`, `ai-selection.js`, `ai-worker.js`, `bg-remove.js`, `ui.js`, `index.html`

## Including Steering Documents

`defaults.md`

### Read file(s)

* `smart-selection-refactored/js/app.js`
* `smart-selection-refactored/js/state.js`
* `smart-selection-refactored/js/canvas.js`
* `smart-selection-refactored/js/selection.js`
* `smart-selection-refactored/js/ai-selection.js`
* `smart-selection-refactored/js/ai-worker.js`
* `smart-selection-refactored/js/bg-remove.js`
* `smart-selection-refactored/js/ui.js`
* `smart-selection-refactored/index.html`
* `smart-selection-refactored/css/styles.css`
* `smart-selection-refactored/js/app.js` 1 - 51
* `smart-selection-refactored/js/state.js` 1 - 51
* `smart-selection-refactored/js/canvas.js` 1 - 101
* `smart-selection-refactored/js/canvas.js` 200 - 301
* `smart-selection-refactored/js/selection.js` 1 - 81
* `smart-selection-refactored/js/ai-selection.js` 1 - 51
* `smart-selection-refactored/js/ai-worker.js` 1 - 51
* `smart-selection-refactored/js/bg-remove.js` 1 - 61
* `smart-selection-refactored/js/ui.js` 1 - 51
* `smart-selection-refactored/index.html` 1 - 51
* `smart-selection-refactored/css/styles.css` 1 - 101

Completed reading all JavaScript, HTML, and CSS files from `smart-selection-refactored`. Now analyzing canvas interactions, image data flows, undo/redo paths, and BG removal assumptions.

---

# COMPREHENSIVE FILE ANALYSIS: smart-selection-refactored

## 1. app.js

**Purpose:** Application entry point. Wires all modules, registers event handlers, manages tool/mode selection, keyboard shortcuts, mouse interactions, and BG remove server lifecycle.

### Canvas/Selection Interactions:

* **`imageCanvas` reads:** Gets reference via `dom.imageCanvas()` for cursor control, pan/zoom events
* **`imageCanvas` writes:** No direct writes; delegated to `canvas.js` functions
* **`globalSelectionMask` reads:** Referenced in undo/reset logic
* **`globalSelectionMask` writes:** `state.setGlobalSelectionMask(new Uint8Array(...))` on app boot and after reset
* **Mouse events on `imageCanvas`:** Captures drag, pan, tool-specific interactions (marquee, lasso, quick, AI painting)

### Undo/Redo Paths:

* `undo()` / `redo()` called from keyboard (`Ctrl+Z`/`Y`) and button click handlers
* Both functions imported from `canvas.js` and executed directly
* Undo history cleared on image load and reset

### Image Loading:

* `loadImageFile(file)` imported from `canvas.js`, called on file input change
* Creates `FileReader`, loads image via `new Image()`, delegates to `canvas.js` for rendering

### Export:

* Export button opens menu with format selection (PNG/JPEG/WebP)
* Calls `exportResult()` from `bg-remove.js` with format, bg fill, and color

### BG Remove Assumptions:

* Server status checked on app boot and when BG Remove tool selected
* Result blob drawn onto main canvas via `drawResultOnCanvas()`
* Compare mode uses `getOriginalImageData()` and `setCompareActive()`

### Compare Feature:

* Uses `isCompareActive()`, `setCompareActive()`, `getOriginalImageData()`
* Compare button toggled based on whether result exists

---

## 2. state.js

**Purpose:** Pure state ownership. All mutable global state lives here as module-level variables with setter functions.

### Canvas Dimensions:

* `canvasWidth`, `canvasHeight` — kept in sync via `setCanvasDimensions(w, h)`
* Updated when image loads, never read from actual canvas elements

### Selection Mask:

* `globalSelectionMask` — `Uint8Array`, 1=selected, 0=unselected
* `setGlobalSelectionMask(mask)` — replaces entire mask
* `activeContours`, `boundaryPixels` — for rendering marching ants

### Undo/Redo (Selection):

* `undoStack`, `redoStack` — arrays of `Uint8Array` snapshots
* `snapshotForUndo()` — pushes current `globalSelectionMask` to `undoStack`, clears `redoStack`
* Max 30 items per stack

### Image Undo/Redo:

* `imageUndoStack`, `imageRedoStack` — store `{ imageData: ImageData, mask: Uint8Array }`
* `snapshotImageForUndo(imageData, mask)` — for BG remove state preservation
* Max 10 items per stack

### Zoom/Pan:

* `zoom` (0.1..16), `panX`, `panY`, `isPanning`
* `compareDivider` (0..1) — fraction of canvas width for compare slider

### Interaction State:

* `isDragging`, `dragStart`, `dragEnd` — for all selection tools
* `quickStrokePoints`, `lassoPoints`, `lassoActive` — tool-specific stroke tracking
* `aiHints`, `aiPainting`, `aiPaintType`, `aiLastPoint`, `aiWorker` — AI selection state

---

## 3. canvas.js

**Purpose:** Canvas rendering, image loading, zoom/pan, undo/redo, compare mode, overlay rendering, animation loop.

### Canvas Contexts:

* `imgCtx` — image canvas context (2D, `willReadFrequently: true`)
* `selectCtx` — selection overlay canvas context
* Exported via `getImgCtx()`, `getSelectCtx()`

### Direct Canvas Writes:

* **`loadImageFile()`:**
* `imgCanvas.width = selectCanvas.width = w`
* `imgCanvas.height = selectCanvas.height = h`
* `imgCtx.drawImage(img, 0, 0, w, h)` — draws loaded image
* `selectCtx.clearRect(0, 0, w, h)` — clears overlay


* **`renderDefaultScene()`:**
* `imgCtx.fillStyle`, `fillRect()`, `beginPath()`, `arc()`, `moveTo()`, `lineTo()`, `closePath()`, `fill()` — draws demo shapes
* `imgCtx.font`, `fillText()` — renders instructions
* Calls `resetSelectionOverlay()` after


* **`renderOverlay()`:**
* `selectCtx.clearRect()` — clears entire overlay
* `selectCtx.putImageData()` — renders selection mask as red overlay OR marching ants
* `selectCtx.strokeRect()`, `fillRect()`, `beginPath()`, `arc()`, `stroke()`, `fill()` — draws marquee and tool guides
* Sets `setLineDash()` for animated dashed lines


* **`undo()` / `redo()`:**
* `imgCtx.getImageData(0, 0, width, height)` — captures current image state
* `imgCtx.putImageData(snap.imageData, 0, 0)` — restores image from snapshot
* Also updates `globalSelectionMask`
* Calls `rebuildContoursFromGlobalMask()` to refresh overlay



### Image Data Reads:

* `getImageData()` called in `snapshotImageForUndo()` before BG remove
* Used in `undo()`/`redo()` to preserve/restore image

### Image Data Writes:

* `putImageData()` in `undo()` / `redo()` to restore saved image state
* Called after BG remove result is drawn via `drawResultOnCanvas()`

### Compare Mode:

* `_originalImageData` — stores full `ImageData` of original image before any BG removal
* `_compareActive` — boolean flag
* `setCompareActive(v)` — toggles compare UI (builds/destroys overlay)
* `_buildCompareUI()` — creates shell div, overlay canvas (`cmpOrigCanvas`), divider line, handle, labels
* `_renderDivider()` — clips original canvas based on `state.compareDivider` fraction
* Divider position dragged via mouse events captured globally

### Zoom/Pan:

* `zoomTo(newZoom, originX, originY)` — computes pan adjustment for zoom-to-point
* `zoomFit()` — fits entire image to container
* `zoomReset()` — sets zoom=1, pan=0,0
* `_applyTransform()` — applies CSS transform to `canvasWorkspace`: `translate(panX, panY) scale(zoom)`
* `clientToCanvas()` — converts mouse coordinates to canvas coordinates

### Overlay Rendering:

* Animated dashed line: `state.dashOffset` incremented each frame, used for `lineDashOffset`
* Selection visualization: red mask OR marching ants (based on overlayStyle select)
* Tool feedback: rectangle marquee, lasso path, quick selection brush circle, AI hint circles

### Animation Loop:

* `startAnimationLoop()` — RAF-driven animation
* Updates `state.dashOffset` and calls `renderOverlay()` every frame
* ~60 FPS, animates marching ants

### `resetSelectionOverlay()`:

* If any selection exists, snapshots it to undo stack
* Resets `globalSelectionMask` to all zeros
* Clears boundary pixels and contours
* Clears selection canvas with `clearRect()`

---

## 4. selection.js

**Purpose:** CPU-side selection algorithms — wand, quick, marquee, lasso, smart object, morphological cleanup, contour rebuilding.

### Canvas Image Data Reads:

* Every algorithm starts with:
```js
const data = getImgCtx().getImageData(0, 0, W, H).data

```


Retrieves full image pixel data (`Uint8ClampedArray`, RGBA interleaved)
* Color sampling: All algorithms read RGB values from `data[i*4]`, `data[i*4+1]`, `data[i*4+2]` to build Lab color space

### Mask Operations (`applyMaskOperation`):

* Snapshots current `globalSelectionMask` to undo stack
* Applies operation (add, subtract, replace) to all mask pixels
* Calls `rebuildContoursFromGlobalMask()` to update boundary pixels for marching ants

### `rebuildContoursFromGlobalMask()`:

* Scans entire `globalSelectionMask`
* Identifies boundary pixels (selected pixels adjacent to unselected)
* Updates `state.boundaryPixels` array
* Shows pixel stats in status bar

### Algorithms:

* **Magic Wand:** Flood-fill from seed, tolerance-based color matching, optional contiguous flag
* **Quick Selection:** Stroke-based, grows from brush stroke, edge-sensitive flood-fill
* **Rectangular Marquee:** Simple rectangle mask
* **Lasso:** Point-based polygon, scanline fill-rule inside/outside test
* **Object Marquee:** k-means clustering on border vs. core regions, treats as 2-class problem
* **Smart Object:** k-means clustering on inner vs. outer regions, 5 clusters each

### Color Space:

* All use Lab color space via `rgbToLab()` and `deltaE()` for perceptual distance
* `rgbToLab()` converts RGB → sRGB linear → XYZ → Lab
* `deltaE()` computes Euclidean distance in Lab

### Morphological Cleanup:

* `cleanBinaryMask()` — erosion + dilation passes to remove noise
* `keepLargestComponents()` — flood-fill connected components, sorts by size, keeps top N

---

## 5. ai-selection.js

**Purpose:** AI segmentation orchestration. Manages worker lifecycle, hint management, progress, UI state during AI processing.

### Canvas/Image Interaction:

* Reads `imageCanvas`: `dom.imageCanvas().getContext(...).getImageData(0, 0, width, height)`
* Passes full image pixel data and dimensions to worker
* AI hints: Stored in `state.aiHints` array as `{ x, y, type: 'fg'|'bg' }`
* Result mask: Received from worker as `Uint8Array`, passed to `applyMaskOperation()`

### Worker Lifecycle:

* Creates worker: `new Worker('./js/ai-worker.js')`
* Terminates old worker before spawning new: `state.aiWorker?.terminate()`
* Sets state during processing: `setCanvasPointerEvents(false)`, `showAiProgress()`

### Progress Handling:

* Worker sends `{ type: 'progress', value: 0..100 }` messages
* Displayed in `#aiProgress` bar via `showAiProgress()`

### Error Handling:

* If worker sends `!msg.mask`, shows error and re-enables canvas
* Result drawn via `applyMaskOperation(mask, state.currentMode)`

### Hint Management:

* `clearAiHints()` — resets `state.aiHints` to empty array
* Hints collected in `app.js` during mouse down/move on canvas

---

## 6. ai-worker.js

**Purpose:** Web Worker for AI segmentation. Pure histogram + flood-fill algorithm. No DOM access.

### Input:

* `{ pixels, width, height, fgHints, bgHints, sensitivity, refineEdge }`
* `pixels` — `Uint8ClampedArray` of full image (RGBA interleaved)
* `fgHints`, `bgHints` — arrays of `{ x, y, type }`
* `sensitivity` — 5..60 (user slider)
* `refineEdge` — boolean checkbox

### Algorithm:

* Mark hint regions (radius-based circular masks) into `fgSeedMask` and `bgSeedMask`
* Build color histograms from seed regions: FG histogram vs. BG histogram ($16^3$ bins)
* Initial mask: classify all pixels using histogram likelihood ratio
* Edge-aware flood-fill from FG seeds using gradient-based edge tolerance
* Refine histograms from first-pass mask
* Second flood-fill pass with refined histograms
* Morphological clean: 2 passes erode + dilate
* Optional edge refinement: feather borderline pixels based on refined histograms

### Output:

* Posts `{ type: 'done', mask: Uint8Array.buffer }` — final binary mask, transferred via buffer

### Progress Posts:

* Sends progress updates at key checkpoints: 5%, 10%, 20%, 40%, 55%, 70%, 85%, 92%, 100%

### No State Mutation:

* Worker is stateless; receives full pixel data every run
* Posts progress inline during computation

---

## 7. bg-remove.js

**Purpose:** BG Removal tool integration. Calls Flask backend, handles model selection, result compositing, export.

### Backend API:

* `BG_API` — detects port (7790 if served by `server.py`, else hardcoded `127.0.0.1:7790`)
* `/health` — health check (GET)
* `/remove` — POST with `FormData(image, model)` → returns PNG blob with transparency

### BG Remove Workflow:

* `runBgRemove()` called with callbacks (`onProgress`, `onDone`, `onError`)
* Snapshots current image state: `snapshotImageForUndo()`
* Stores original for compare mode: `setOriginalImageData(imgCtx.getImageData(...))`
* Sends current canvas as PNG blob to `/remove` endpoint
* Receives PNG with transparency → stored in `resultBlob`
* Calls `onDone(blob)`

### Result Compositing:

* `drawResultOnCanvas()` — draws checkerboard + result image onto main canvas
* `compositeWithBg(bgValue, bgColorHex)` — applies background fill (transparent, white, black, custom)
* Result composited to temporary canvas before export

### Export:

* `exportResult({ format, bgValue, bgColorHex })` — compiles final image, converts format
* Supported formats: PNG (lossless), JPEG (92% quality), WebP (92% quality)
* Downloads via blob URL + auto-click

### State:

* `resultBlob` — PNG from backend
* `compositeCanvas` — temp canvas with background fill applied
* Cleared via `clearResult()`

### Compare Mode Integration:

* `_originalImageData` set after BG remove starts (only once)
* Preserved in `imageUndoStack` as part of full state snapshots

---

## 8. ui.js

**Purpose:** UI synchronization layer. Owns DOM references, control value sync, status messages, mode/tool visibility.

### DOM References (via `dom` object):

* `imageCanvas()`, `canvasWorkspace()` — for cursor, size, transform
* `toleranceInput()`, `toleranceRange()` — synced via input listeners
* `brushSize()`, `brushSizeInput()` — synced
* `aiSensitivity()`, `aiSensitivityVal()` — synced
* Status, pixel stats, progress, controls

### `updateUIContext(tool)`:

* Shows/hides option groups based on active tool
* Sets tool name badge
* Applies AI theme colors
* Updates cursor style

### `updateUndoRedoBtns()`:

* Disables undo/redo buttons based on stack emptiness
* Reads `state.undoStack.length`, `state.redoStack.length`

### Tool-Specific UI:

* **Magic Wand:** tolerance, contiguous checkbox
* **Quick Selection:** brush size
* **AI:** sensitivity, refine edge, hint mode
* **BgRemove:** model select, server status, progress bar

### Input Sync:

* Range $\leftrightarrow$ Number inputs wired via event listeners
* Both stay in sync when either changes

### Progress:

* `showAiProgress(pct)` — shows progress bar
* `showStatus(text)`, `showPixelStats(text)` — updates footer

### Confirm Dialog:

* `showConfirm()` — custom modal dialog, returns `Promise<boolean>`
* Used for destructive reset action

---

## 9. index.html

**Purpose:** DOM structure, semantic layout, embedded styles via `<link>` to external CSS.

### Canvas Layout:

```html
<div class="canvas-workspace" id="canvasWorkspace">
  <canvas id="imageCanvas" width="900" height="550"></canvas>
  <canvas id="selectionCanvas" width="900" height="550"></canvas>
</div>

```

* Both canvases rendered at 900×550 by default
* `#selectionCanvas` positioned absolute, overlaid on top
* Zoom/pan applied via CSS transform on `canvasWorkspace`

### Compare UI (injected dynamically):

* `#compareShell` — div overlaid at `z-index: 20`
* Contains `#cmpOrigCanvas`, `#cmpLine`, `#cmpHandle`, labels
* All pointer events captured on shell for dragging divider

### Tool Options (dynamically shown/hidden):

* Grouped by `.opt-group` with `data-tools` attribute
* Visibility toggled based on active tool

### Export Menu (hidden by default):

* Background fill select, format buttons, download button
* Shown/hidden on export button click

### BgRemove Tool:

* Model selector, status dot/label, start/retry buttons
* Progress bar and label

### Toolbar:

* 8 tool radios (`wand`, `quick`, `rect-marquee`, `lasso`, `marquee`, `smart`, `ai`, `bgrm`)
* Each tool-radio + tool-label for SVG icon

### Confirm Dialog:

* Overlay div hidden by default
* Shown modally for destructive actions (reset)

---

## 10. styles.css

**Purpose:** All styling — layout, theming, responsive adjustments.

### Canvas Styling:

* `#imageCanvas` — `display: block; cursor: crosshair;`
* `#selectionCanvas` — `position: absolute; top: 0; left: 0; pointer-events: none;`
* `.canvas-workspace` — `position: relative; border: 1px solid var(--border-color);`

### Pan/Zoom:

* Canvas workspace has `will-change: transform` for GPU acceleration
* Transform applied inline: `translate(panX, panY) scale(zoom)`

### Compare Mode:

* `#compareShell` — `position: absolute; inset: 0; z-index: 20; overflow: hidden; cursor: ew-resize;`
* `#cmpOrigCanvas` — clipped via CSS `clip-path: inset(0 rightClip 0 0)`
* `#cmpLine` — 2px divider, white with shadow
* `#cmpHandle` — circular handle at divider with dragging feedback

### UI Theme:

* Dark theme (`--bg-dark`, `--bg-panel`, `--border-color`, `--text-main`)
* AI theme variant (`--ai-accent` `#7ec87e`, `--ai-bg` `#1e3a1e`, `--border-ai`)
* Options bar changes background when AI tool active

### Controls:

* Range inputs custom styled (webkit)
* Checkbox accent color matches tool
* Buttons transition color/opacity
* Disabled buttons at 0.4 opacity

---

# CRITICAL FLOW SUMMARIES

### Image Data Flow:

* **Load:** `FileReader` $\rightarrow$ `img.onload` $\rightarrow$ `imgCtx.drawImage()` $\rightarrow$ snapshot to `imageUndoStack`
* **Select:** algorithm reads `getImageData()` $\rightarrow$ computes mask $\rightarrow$ stores in `globalSelectionMask`
* **Undo:** `imageUndoStack.pop()` $\rightarrow$ `imgCtx.putImageData()` + restore `globalSelectionMask`
* **BgRemove:** current canvas $\rightarrow$ `toBlob()` $\rightarrow$ server $\rightarrow$ PNG blob $\rightarrow$ `imgCtx.drawImage(imageBitmap)`

### Canvas Dimension Sync:

* `state.canvasWidth`, `state.canvasHeight` are source of truth
* Updated only on image load: `state.setCanvasDimensions(w, h)`
* Physical canvas elements resized to match

### Mask Operations:

* `globalSelectionMask` is `Uint8Array` ($W \times H$, 1-indexed)
* Selection tools compute new masks independently
* `applyMaskOperation(newMask, mode)` merges via bitwise ops (add, subtract, replace)
* Always calls `rebuildContoursFromGlobalMask()` after

### BgRemove Assumptions:

* **Reads:** Full image pixels from main canvas via `getImageData()`
* **Writes:** PNG blob result drawn back to canvas via `drawResultOnCanvas()`
* Stores original before processing for compare mode
* Preserves in `imageUndoStack` so undo chain continues

### Compare Feature:

* `_originalImageData` captured ONCE after first BgRemove
* Stored separately from regular `imageUndoStack`
* Divider position in `state.compareDivider` (0..1 fraction)
* Clipping applied via CSS `clip-path` on overlay canvas
* All mouse events captured globally to allow dragging outside shell

---

# Phase 0 — Architecture Assessment & Plan

## Current Architecture Summary

### Everything treating `imageCanvas` as the document:

* `canvas.js` — `imgCtx.drawImage()`, `getImageData()`, `putImageData()`, all rendering
* `selection.js` — reads `getImageData()` from `imageCanvas` for every algorithm
* `ai-selection.js` — reads full `getImageData()` before spawning worker
* `bg-remove.js` — reads canvas via `toBlob()`, writes result back via `drawResultOnCanvas()`
* `canvas.js`/`snapshotImageForUndo()` — snapshots `getImageData()` of full canvas
* `canvas.js`/`undo()`/`redo()` — restores `putImageData()` directly to canvas

### Every `globalSelectionMask` read/write:

* `state.js` — owns it, setter/getter
* `canvas.js` — resets it, uses dimensions for allocation, reads in `resetSelectionOverlay()`
* `selection.js` — reads it in `rebuildContoursFromGlobalMask()`, writes via `applyMaskOperation()`
* `ai-selection.js` — reads to check if initialized
* `app.js` — initializes it to `new Uint8Array(900 * 550)` on boot and reset

### Every image pixel modification:

* `canvas.js` — `drawImage`, `fillRect`, `putImageData` (undo restore, BG draw)
* `bg-remove.js`/`drawResultOnCanvas()` — draws checkerboard + result image
* `selection.js` — read-only (no writes)
* `ai-selection.js` — read-only

### All undo/redo paths:

* **Selection undo:** `state.undoStack`/`redoStack` $\rightarrow$ `Uint8Array` snapshots $\rightarrow$ restored in `canvas.js`/`undo()`
* **Image undo:** `state.imageUndoStack`/`redoStack` $\rightarrow$ `{imageData, mask}` $\rightarrow$ restored in `canvas.js`/`undo()` (checks image stack first)
* BG Remove triggers `snapshotImageForUndo()` before processing

### Image loading path:

`FileReader` $\rightarrow$ `img.onload` $\rightarrow$ `canvas.js`/`loadImageFile()` $\rightarrow$ `imgCtx.drawImage()` + resize canvases + reset mask/stacks

### Export path:

`bg-remove.js`/`exportResult()` $\rightarrow$ `compositeWithBg()` $\rightarrow$ offscreen canvas $\rightarrow$ `canvas.toBlob()` $\rightarrow$ download

### BG Remove assumptions:

* Canvas IS the document — reads full canvas as PNG
* Writes result directly onto `imageCanvas` via `drawResultOnCanvas()`
* Stores original `ImageData` snapshot in `_originalImageData` (compare feature)

### Compare assumptions:

* `_originalImageData` is a raw `ImageData` of `imageCanvas` before BG Remove
* Overlay canvas clips it via CSS `clip-path`

---

## Impact Map — What Changes in Phase 1, What Doesn't

| Module | Phase 1 Change | Reason |
| --- | --- | --- |
| `document.js` | **NEW** | Document + layer model |
| `layers.js` | **NEW** | Layer store API |
| `renderer.js` | **NEW** | Renders document to `imageCanvas` |
| `canvas.js` | **MODIFIED** — `loadImageFile()` routes through document | Image load creates a layer |
| `state.js` | **MODIFIED** — add `activeDocumentId` or keep it in `document.js` | Minimal |
| `app.js` | **MODIFIED** — import renderer, init document on boot | Boot sequence |
| All others | **UNCHANGED** | `selection`, `ai-selection`, `bg-remove`, `ui`, `ai-worker` all untouched |

---

## Exact Data Flow After Phase 1

### User uploads image:

$\rightarrow$ `canvas.js`/`loadImageFile()`

$\rightarrow$ `document.js`: `createLayer({ type:'raster', imageData })`

$\rightarrow$ `document.js`: `setActiveLayer(layerId)`

$\rightarrow$ `renderer.js`: `render(document)` $\rightarrow$ `imgCtx.drawImage(layer.offscreenCanvas)`

$\rightarrow$ existing zoom/pan/mask reset unchanged

### User draws selection:

$\rightarrow$ selection algorithms read `imgCtx.getImageData()` as before (unchanged)

$\rightarrow$ `globalSelectionMask` updated as before (unchanged)

### BG Remove runs:

$\rightarrow$ `bg-remove.js` reads canvas via `toBlob()` — unchanged

$\rightarrow$ writes result back to canvas — unchanged

$\rightarrow$ Phase 2 will route this through a new layer instead

### Undo/Redo:

$\rightarrow$ Phase 1: `imageUndoStack` continues to snapshot/restore `ImageData` directly

$\rightarrow$ Phase 2 will extend this to layer-aware commands

### Canvas rendering:

$\rightarrow$ `renderer.js` composites visible layers $\rightarrow$ writes to `imageCanvas`

$\rightarrow$ selection overlay remains on `selectionCanvas` — untouched

---

## Architectural Details

### How `globalSelectionMask` is handled

Completely unchanged in Phase 1. It remains a flat `Uint8Array` on the document canvas dimensions. Phase 2 will conceptually attach it to the active layer, but the underlying array and all algorithms remain as-is.

### How BG Remove stays compatible

`bg-remove.js` is not touched in Phase 1. It continues reading/writing `imageCanvas` directly. The renderer will have a `dirtyFromExternal()` signal so after BG Remove draws its result, the document layer's cached content can be invalidated and synced — but that's Phase 2.

### How undo/redo is handled

Phase 1 doesn't change undo/redo behavior. The `imageUndoStack` continues snapshotting raw `ImageData`. Phase 2 introduces command-based layer operations, but the existing selection/image undo remains parallel and working.

### Performance

* Each layer stores an `OffscreenCanvas` (not a raw `ImageData` copy) — no unnecessary clones
* Renderer only re-composites when document changes (dirty flag)
* Thumbnails deferred to Phase 2
* No full-res copies on every interaction

---

## File Operations Summary

### Files to be added in Phase 1:

* `document.js` — document model + layer definitions
* `layers.js` — layer store API
* `renderer.js` — compositor

### Files modified in Phase 1:

* `canvas.js` — `loadImageFile()` creates a layer; `renderDefaultScene()` creates a layer; renderer called after
* `app.js` — import and init document + renderer on boot; reset clears document
* `index.html` — `<script type="module">` already imports `app.js`, no change needed

### Files NOT touched in Phase 1:

* `selection.js`, `ai-selection.js`, `bg-remove.js`, `ui.js`, `ai-worker.js`, `state.js`, `styles.css`