# Add a Production-Grade Photoshop-Like Layer System in Two Controlled Phases

You are modifying the existing application:

`C:\Users\Administrator\Local Image Processing MCP Server (Windows)\smart-selection-refactored`

First, inspect the ENTIRE existing codebase before changing anything.

The implementation must be completed in exactly two phases. Do not begin Phase 2 until I have manually verified Phase 1 and explicitly confirmed that you may continue.

This staged approach is mandatory so the implementation remains trackable, testable, and recoverable.

---

## Current architecture

The application is already modular:

* `index.html` — workspace/UI structure
* `css/styles.css` — styling
* `js/app.js` — application wiring/event handlers
* `js/state.js` — application state
* `js/canvas.js` — canvas rendering, image loading, zoom/pan, undo/redo, comparison
* `js/selection.js` — selection algorithms
* `js/ai-selection.js` — AI selection
* `js/bg-remove.js` — background-removal/result handling
* `js/ui.js` — UI helpers
* `js/ai-worker.js` — AI worker

Do NOT turn this back into a monolithic application.

---

# OVERALL OBJECTIVE

Add a real, extensible Photoshop-style layer system.

The goal is NOT simply to display a Layers panel.

The application must have an actual document/layer model so future features can safely build on it.

The Layers system must become the source of truth for document composition, while the canvas becomes a rendering surface.

---

# CRITICAL ARCHITECTURAL RULES

Do NOT implement this by:

* adding another giant section to `app.js`
* storing layers as miscellaneous DOM elements
* treating the current `imageCanvas` as one giant flattened image
* duplicating image data unnecessarily
* creating independent state variables scattered across modules
* hardcoding special cases for current tools
* coupling the Layers UI directly to canvas internals
* rewriting existing selection algorithms unnecessarily
* performing a giant rewrite without intermediate verification

Before writing code, inspect the existing architecture and explain the proposed design.

---

# REQUIRED TWO-PHASE PROCESS

## Phase 0 — Inspection and Planning Only

Before modifying any files:

1. Inspect all existing modules.
2. Identify every place that assumes `imageCanvas` is the document.
3. Identify every place that reads or writes `globalSelectionMask`.
4. Identify every place that modifies image pixels.
5. Identify all undo/redo paths.
6. Identify BG Remove's assumptions about the canvas.
7. Identify image loading and export paths.
8. Produce a short dependency/impact map.
9. Explain the exact files that will be added or changed.
10. Explain how the two implementation phases will be separated.

Do not modify files during Phase 0.

After presenting the inspection and plan, wait for my confirmation before beginning Phase 1.

---

# PHASE 1 — FOUNDATION AND SAFE DOCUMENT INTEGRATION

Phase 1 must establish the underlying document/layer architecture without attempting to complete the entire Layers feature.

The purpose of Phase 1 is to create a stable foundation that can be verified independently.

## Phase 1 goals

Implement:

1. Document model
2. Layer store/API
3. Renderer foundation
4. Existing image loading through the document/layer model
5. Minimal integration with existing canvas behavior
6. Compatibility preservation for current selection and image workflows

Do NOT implement the full Layers panel in Phase 1.

Do NOT implement advanced layer controls in Phase 1.

Do NOT integrate BG Remove as a layer in Phase 1 unless it is strictly necessary to preserve existing behavior. BG Remove should remain functionally unchanged until Phase 2.

Do NOT redesign the existing selection algorithms in Phase 1.

---

## Phase 1A — Document model

Create:

`js/document.js`

It should own the document/layer model.

Create a document structure conceptually equivalent to:

Document
├── canvas dimensions
├── background/transparency information
├── layers[]
└── activeLayerId

Each layer should have a stable unique ID and properties such as:

* id
* name
* type
* visible
* opacity
* blendMode
* image/content
* selection mask where applicable
* locked
* metadata

Initially support at minimum:

1. Raster/Image layer
2. Generated/Result layer where needed for future BG Remove integration
3. Empty/transparent layer

Do NOT over-engineer adjustment layers, masks, smart objects, text layers, or other advanced layer types yet.

The architecture should make them possible later without requiring another rewrite.

---

## Phase 1B — Layer store/API

Create:

`js/layers.js`

This module should provide controlled operations such as:

* `createLayer()`
* `deleteLayer()`
* `duplicateLayer()`
* `renameLayer()`
* `moveLayer()`
* `setActiveLayer()`
* `toggleVisibility()`
* `setOpacity()`
* `setBlendMode()`
* `toggleLock()`
* `getActiveLayer()`
* `getLayerById()`
* `reorderLayer()`

Even if some operations are not exposed in the UI during Phase 1, the API should be designed correctly.

Do not allow random modules to directly mutate the layer array.

All layer mutations must go through this API.

Define clearly whether index 0 is the bottom or top layer and use that convention everywhere.

---

## Phase 1C — Renderer foundation

Create a dedicated renderer if appropriate:

`js/renderer.js`

Its responsibility:

Document layers
→ composite in correct order
→ render final result to canvas

The renderer foundation must support:

* visibility
* opacity
* transparency
* explicit layer order
* future blend mode support
* rendering the current document to the existing canvas

Do not destroy the existing selection overlay architecture.

Selection visualization must remain an independent overlay above the rendered document.

Avoid continuously copying huge ImageData buffers unless necessary.

---

## Phase 1D — Existing image loading

When the user uploads an image:

Do NOT continue treating the image as merely the contents of `imageCanvas`.

Instead:

1. Create an Image/Raster layer.
2. Store its content in the document layer.
3. Make it the active layer.
4. Render the document.
5. Preserve existing selection behavior.
6. Preserve existing zoom and pan behavior.
7. Preserve existing export behavior.
8. Preserve existing reset behavior.

The current application must continue to work even though the document model is now the source of truth.

---

## Phase 1E — Compatibility requirements

During Phase 1:

* Existing selection tools must continue working.
* `globalSelectionMask` may remain in place temporarily.
* Existing BG Remove behavior must continue working.
* Existing undo/redo behavior must not be silently broken.
* Existing comparison behavior must continue working.
* Existing canvas coordinate transformations must continue working.
* Existing AI selection behavior must continue working.

Do not attempt to solve every architectural issue in Phase 1.

The goal is a safe foundation, not feature completeness.

---

## Phase 1 acceptance criteria

Phase 1 is complete only when all of the following are true:

* The application launches without errors.
* Existing image upload still works.
* Uploaded images are represented internally as document layers.
* The document has explicit dimensions and layer ordering.
* The active layer is tracked.
* The renderer can render the document to the existing canvas.
* The existing canvas still displays the uploaded image correctly.
* Existing selection tools still work.
* AI selection still works.
* BG Remove still works as it did before.
* Zoom and pan still work.
* Compare still works.
* Export still works.
* Reset still works.
* No giant monolithic module has been created.
* No unnecessary full-resolution image copies are created.
* No existing functionality has been silently removed.

At the end of Phase 1:

1. Run a regression test.
2. Report the files changed.
3. Report the tests performed.
4. Report any known limitations.
5. Stop and wait for my explicit confirmation.

Do not begin Phase 2 automatically.

---

# REQUIRED USER CHECKPOINT AFTER PHASE 1

After completing Phase 1, respond with a concise implementation report containing:

1. Summary of the architecture implemented.
2. Files added.
3. Files modified.
4. How image loading now flows through the document model.
5. How rendering now flows through the renderer.
6. How existing selection behavior was preserved.
7. Regression tests performed.
8. Known limitations.
9. Exact instructions for me to verify the application manually.

Then stop.

Wait for my explicit message:

`PHASE 1 VERIFIED — PROCEED TO PHASE 2`

Do not interpret any other message as permission to begin Phase 2.

---

# PHASE 2 — USER-FACING LAYERS SYSTEM AND FULL INTEGRATION

Begin Phase 2 only after I explicitly send:

`PHASE 1 VERIFIED — PROCEED TO PHASE 2`

Phase 2 must implement the user-facing Layers system and complete integration with the existing application.

---

## Phase 2A — Layers panel UI

Create:

`js/layers-ui.js`

Add a Photoshop-inspired Layers panel to the workspace.

The panel should initially contain:

* layer thumbnails
* layer names
* visibility toggle
* active-layer highlight
* opacity control
* add layer button
* delete layer button
* duplicate layer button
* rename support
* drag/reorder support
* lock toggle

Keep the UI visually consistent with the existing dark Selection Studio interface.

Do NOT create a huge Photoshop clone.

The first version should be compact and functional.

Do not create UI controls before the underlying operation exists.

Do not add placeholder buttons that do nothing.

---

## Phase 2B — Basic layer operations

Expose and connect the layer operations:

* add empty layer
* select active layer
* rename layer
* hide/show layer
* change opacity
* change blend mode where supported
* reorder layers
* duplicate layer
* delete layer
* lock/unlock layer

All operations must use the layer store/API.

The UI must not directly mutate document internals.

The renderer must update only when the document actually changes.

---

## Phase 2C — Selection integration

The current application has:

* Magic Wand
* Quick Selection
* Rectangular Marquee
* Lasso
* Object Marquee
* Smart Object
* AI Select

The selection system currently uses:

`globalSelectionMask`

Do NOT immediately redesign the selection algorithms.

Make selection operate against the active raster layer.

For the first implementation:

`globalSelectionMask`

may remain as the active selection mask, but it must no longer be conceptually tied to the entire document.

Design document/layer selection ownership so future layer-specific masks can be introduced cleanly.

Do not break the current selection tools.

If a layer is locked, selection-based pixel modifications must be prevented or handled clearly.

---

## Phase 2D — Background removal integration

The current BG Remove system produces a new image result and currently draws it directly onto `imageCanvas`.

Change this architecture.

BG Remove should produce a layer/result that can be inserted into the document.

Preferred behavior:

Original Image
↓
BG Remove
↓
new raster/result layer containing the transparent result

Do NOT permanently destroy the original layer.

The user must be able to:

* hide the original
* hide the BG-removed result
* reorder them
* delete the result
* continue editing

Preserve the existing Compare functionality, but adapt it to the document/layer architecture instead of relying on the canvas being the only source of image data.

---

## Phase 2E — Undo/redo

Create or integrate an extensible command/history architecture.

At minimum, layer operations should be undoable:

* create
* delete
* duplicate
* rename
* reorder
* visibility
* opacity
* lock
* active-layer changes where appropriate

Existing selection undo/redo must continue working.

Do not introduce massive ImageData snapshots for every small layer UI change.

Use command/state snapshots intelligently.

Do not silently replace working history behavior without testing it.

---

## Phase 2F — Performance

The application processes images and AI selections, so avoid unnecessary full-resolution copies.

Do NOT:

* clone every layer's ImageData on every UI interaction
* rerender every layer unnecessarily
* encode/decode PNGs for ordinary layer operations
* create dozens of canvases just to display thumbnails
* perform expensive work on the main thread unnecessarily

Layer thumbnails should be generated efficiently and cached.

Rendering should happen only when the document actually changes.

---

# PREFERRED FILE STRUCTURE

Prefer this structure:

js/
├── app.js
├── state.js
├── document.js
├── layers.js
├── layers-ui.js
├── renderer.js
├── canvas.js
├── selection.js
├── ai-selection.js
├── ai-worker.js
├── bg-remove.js
└── ui.js

Do not create unnecessary modules.

If an existing module already owns a responsibility, reuse or refactor it instead of duplicating functionality.

Do not create one enormous `layers.js` containing model, rendering, UI, history, and image processing.

---

# IMPORTANT SAFETY REQUIREMENTS

At every stage:

* Do not perform a giant rewrite.
* Do not silently break existing functionality.
* Do not expose partially implemented features.
* Do not add fake layer thumbnails.
* Do not create placeholder buttons.
* Do not rewrite working selection algorithms simply to make the layer panel easier.
* Do not put the entire layer system inside `app.js`.
* Do not claim completion until the existing application has been regression-tested.
* Keep Phase 1 and Phase 2 changes clearly separated.
* Do not begin Phase 2 without explicit confirmation.

---

# FINAL ACCEPTANCE CRITERIA

The complete feature is NOT finished merely because a Layers panel appears.

The following must work after Phase 2:

* Upload image → creates image layer
* Add empty layer
* Select layer
* Rename layer
* Hide/show layer
* Change opacity
* Reorder layers
* Duplicate layer
* Delete layer
* Lock layer
* Render correct composite
* Existing selection tools continue working
* AI Select continues working
* BG Remove creates a separate result layer
* Original image remains available
* Undo/redo works across layer operations
* Zoom/pan still works
* Compare still works
* Export still works
* Reset still works

---

# REQUIRED RESPONSE FORMAT

## Before Phase 1

Provide:

1. Current architecture assessment.
2. Exact files you will add or change.
3. Dependency/impact map.
4. Data-flow diagram:

User action
→ document/layer state
→ renderer
→ canvas
→ selection overlay

5. How existing `globalSelectionMask` will be handled.
6. How BG Remove will remain compatible during Phase 1.
7. How BG Remove will become a layer during Phase 2.
8. How undo/redo will be handled.
9. How performance problems will be avoided.
10. Confirmation that you will stop after Phase 1.

Then wait for my confirmation to begin Phase 1.

## After Phase 1

Provide:

1. Implementation summary.
2. Files added.
3. Files modified.
4. Tests performed.
5. Manual verification instructions.
6. Known limitations.
7. Confirmation that Phase 2 has NOT started.

Then stop and wait for:

`PHASE 1 VERIFIED — PROCEED TO PHASE 2`

## After Phase 2

Provide:

1. Complete implementation summary.
2. Files added.
3. Files modified.
4. Layer data-flow explanation.
5. Selection integration explanation.
6. BG Remove integration explanation.
7. Undo/redo explanation.
8. Performance considerations.
9. Regression test results.
10. Known limitations or future improvements.

The priority is:

ARCHITECTURAL CORRECTNESS > FEATURE COUNT > VISUAL POLISH.

I would rather have a smaller, solid layer foundation than a beautiful Layers panel that becomes technically unmaintainable.
