# Smart Selection Refactor — Kiro Development Context & Handoff

## 1. Project

Project directory:

`C:\Users\Administrator\Local Image Processing MCP Server (Windows)\smart-selection-refactored`

This is an existing browser-based Smart Selection / image-processing application.

The current goal is to evolve it into a properly architected, scalable Photoshop-like image editor, starting with a real document/layer architecture.

**Important:** The goal is NOT to keep adding UI features on top of the existing canvas architecture. The underlying document architecture must be correct first.

---

# 2. Where We Started

Originally, `imageCanvas` effectively acted as the application's document.

Important existing behavior:

* `canvas.js` owned most canvas rendering.
* Selection algorithms read directly from `imageCanvas`.
* `globalSelectionMask` represented the current selection.
* Selection undo/redo used `undoStack` / `redoStack`.
* BG Remove used separate `imageUndoStack` / `imageRedoStack`.
* BG Remove directly modified `imageCanvas`.
* Compare stored original `ImageData`.
* Export operated from the canvas/result state.

This architecture worked, but it was becoming unsuitable for adding real layers.

The concern was that simply adding a Layers panel would create a fragile UI sitting on top of a single flattened canvas.

Therefore we decided to introduce a proper document/layer foundation BEFORE implementing the Layers UI.

---

# 3. Architectural Principle

The permanent architecture should be:

```text
Document
   ↓
Layer Store
   ↓
Renderer
   ↓
imageCanvas
```

The document/layer system is the source of truth.

`imageCanvas` is a rendering/output surface, not the document itself.

The Layers UI must eventually communicate with the Layer Store rather than directly manipulating canvas pixels or document internals.

---

# 4. Phase 1 — COMPLETED AND VERIFIED

Phase 1 introduced the document/layer foundation without implementing a Layers UI.

### New files

```text
js/document.js
js/layers.js
js/renderer.js
```

### Modified files

```text
js/canvas.js
js/app.js
```

### Intentionally unchanged

```text
js/state.js
js/selection.js
js/ai-selection.js
js/ai-worker.js
js/bg-remove.js
js/ui.js
css/styles.css
index.html
```

---

# 5. Phase 1 Architecture

## document.js

Owns the document model.

Conceptually:

```text
Document
 ├── id
 ├── dimensions
 ├── layers[]
 └── activeLayerId
```

Layer descriptors contain concepts such as:

```text
id
name
type
visible
opacity
blendMode
locked
content
```

The document model must NOT contain DOM or canvas references.

Raster content is represented as data rather than an `OffscreenCanvas`.

Example conceptual content:

```js
{
    type: 'raster',
    imageData,
    width,
    height
}
```

Future layer types may eventually exist, but they are NOT being implemented yet.

---

## layers.js

Provides the controlled Layer Store API.

All layer mutations should go through this abstraction.

Conceptual operations include:

```text
createLayer
deleteLayer
duplicateLayer
renameLayer
moveLayer
setActiveLayer
toggleVisibility
setOpacity
setBlendMode
toggleLock
reorderLayer
reset
```

Layer index convention:

```text
index 0 = bottom layer
```

There must not be arbitrary external code doing:

```js
document.layers.push(...)
```

The Layer Store is the controlled mutation boundary.

---

## renderer.js

Owns rendering/compositing.

Responsibilities:

* composite visible layers
* respect layer order
* respect opacity
* eventually respect blend mode
* render document state to `imageCanvas`
* maintain rendering caches internally if useful

The document does NOT own rendering surfaces.

`OffscreenCanvas`, if used, is an internal renderer implementation detail.

There is currently a temporary:

```text
renderRaw()
```

mechanism used only by the old demo scene.

This is a temporary bootstrap shim and MUST NOT become a second permanent rendering architecture.

It should be removed/replaced in Phase 2.

---

# 6. Phase 1 Image Flow

Image loading now conceptually follows:

```text
loadImageFile(file)
    ↓
read image
    ↓
create raster layer
    ↓
layerStore
    ↓
document
    ↓
renderer.render()
    ↓
imageCanvas
```

Uploading another image during Phase 1 replaces/resets the current document.

It does NOT create a second layer yet.

Multi-layer behavior belongs to Phase 2.

---

# 7. Selection Architecture

`globalSelectionMask` intentionally remained global during Phase 1.

We did NOT duplicate a full-resolution mask into every layer.

The selection algorithms remain compatible with the existing architecture.

A semantic seam named:

```text
getSelectionSourcePixels()
```

was introduced/planned in the renderer architecture.

Important:

Do NOT call this "active layer pixels" unless it actually represents the active layer.

For Phase 1 it may effectively represent the currently rendered image/composite.

Per-layer selection behavior is NOT being implemented yet.

---

# 8. Temporary Legacy Paths

Phase 1 intentionally did NOT rewrite everything.

Two legacy paths remain:

## A. Image undo/redo

Existing image undo/redo can still directly restore canvas pixels using:

```text
putImageData()
```

This is temporary.

After such an operation, the document layer may be stale.

This is known and documented.

Do NOT introduce canvas → document synchronization to hide this.

Phase 2 must replace this with document-aware history.

---

## B. BG Remove

Current BG Remove still:

```text
reads imageCanvas
    ↓
sends image to backend
    ↓
receives result
    ↓
writes result directly to imageCanvas
```

This is also temporary.

After BG Remove, the document model may be stale.

Do NOT add a synchronization mechanism.

Phase 2 must replace this with a document-aware layer operation.

The intended direction is for BG Remove to produce a new layer/result rather than destroying or bypassing the document model.

---

# 9. Phase 1 Bug That Was Found And FIXED

During verification, Undo initially became disabled after using selection tools.

Root cause:

`state.snapshotForUndo()` correctly pushed snapshots into:

```text
undoStack
```

but the UI button state was not refreshed after `applyMaskOperation()`.

The fix was made in:

```text
js/selection.js
```

`applyMaskOperation()` now calls:

```text
updateUndoRedoBtns()
```

after applying the mask.

This was manually tested.

Undo was confirmed working again across the selection tools.

Do NOT undo or replace this fix.

---

# 10. Phase 1 Verification

Phase 1 was manually verified.

Confirmed:

* image loading works
* selection tools work
* Undo works for selection tools
* BG Remove Undo was repaired and tested
* Phase 1 architecture exists
* no Layers UI was added
* no synchronization hack was added

Phase 1 is therefore considered:

**VERIFIED**

---

# 11. Important Design Decision About Demo Scene

The old demo scene currently uses:

```text
renderRaw()
```

This is only scaffolding.

It is NOT intended to become part of the permanent architecture.

Phase 2 should eventually remove the demo scene or replace it with a document-aware empty/initial layer.

Do not expand `renderRaw()` usage.

---

# 12. CURRENT DEVELOPMENT POSITION

The next task is:

# PHASE 2 — ARCHITECTURE PLAN

The Layers UI must NOT be coded immediately.

The next step is to design the actual layer system architecture first.

The developer should produce an architecture plan and wait for approval before modifying the code.

---

# 13. Phase 2 Objective

Implement a genuine Photoshop-like layer system on top of the Phase 1 foundation.

The priority is:

```text
CORRECT DOCUMENT MODEL
        ↓
CORRECT LAYER OPERATIONS
        ↓
CORRECT RENDERING
        ↓
CORRECT HISTORY
        ↓
LAYERS UI
```

NOT:

```text
Layers UI
    ↓
try to make old canvas architecture behave like layers
```

---

# 14. Phase 2 Must Address

The architecture plan must explain:

### Layer model

* raster layer structure
* content ownership
* layer IDs
* names
* visibility
* opacity
* blend mode
* locked state
* ordering
* active layer

### Layer operations

* create
* delete
* duplicate
* rename
* reorder
* move up/down
* visibility
* opacity
* locking
* active-layer changes

### Renderer

* layer compositing
* invalidation
* caching
* rendering order
* transparency
* performance with large images

### BG Remove

Replace the current legacy canvas write.

Desired conceptual direction:

```text
BG Remove
    ↓
result content
    ↓
new raster/result layer
    ↓
document
    ↓
renderer
```

The original layer should remain available rather than being destructively replaced.

### History

Replace the temporary image undo/redo model with document-aware history.

History must eventually handle things such as:

```text
create layer
delete layer
duplicate layer
rename layer
reorder layer
visibility
opacity
blend mode
lock state
content changes
BG Remove result layer
```

Do not simply add another collection of unrelated undo stacks.

The history architecture must be designed coherently.

### Selection

Do not immediately create per-layer selection masks.

First determine how selection should interact with the active raster layer and rendered document.

Avoid unnecessary full-resolution duplication.

### Thumbnails

Design how layer thumbnails will be generated and cached without repeatedly performing expensive full-resolution operations.

### UI

The Layers panel must communicate through the Layer Store.

The UI must NOT:

* directly mutate document arrays
* directly manipulate canvas pixels
* implement its own layer state
* duplicate renderer logic

---

# 15. Explicitly Deferred

Do NOT implement these during the initial Layers phase:

* adjustment layers
* smart objects
* vector layers
* text layers
* clipping masks
* masks as independent layer types
* filters
* effects
* advanced blend systems
* non-destructive adjustment stacks
* animation/timeline

The architecture should leave room for these later, but they should not be implemented now.

---

# 16. Critical Rule

Do not create a superficial Layers panel just to make the application look like Photoshop.

The layer system must be real.

For example, clicking:

```text
Eye
```

must actually change document state → renderer → canvas.

Changing:

```text
Opacity
```

must actually affect rendering.

Reordering layers must actually change compositing order.

Deleting a layer must actually remove document content.

Duplicating a layer must create an independent layer/content state.

Locked layers must prevent inappropriate edits.

Undo/redo must restore document state correctly.

---

# 17. Required Next Response

Before changing code, provide:

1. Phase 2 architecture
2. File/module map
3. Layer data model
4. Layer content strategy
5. Renderer strategy
6. History strategy
7. BG Remove migration strategy
8. Selection interaction strategy
9. Thumbnail strategy
10. UI ↔ Layer Store boundary
11. Performance/memory strategy
12. Migration sequence
13. Testing strategy
14. Explicitly deferred functionality

Then STOP.

Do not implement Phase 2 until the architecture plan has been reviewed and explicitly approved.

---

# 18. Recovery Instruction

This document replaces the lost previous Kiro conversation.

Do not assume that previous chat messages are available.

Read the current codebase as the source of truth and use this document as the architectural history.

First:

1. Read this document completely.
2. Inspect the current Phase 1 files.
3. Verify that the implementation matches this handoff.
4. Do NOT rewrite Phase 1 unnecessarily.
5. Do NOT start coding Phase 2.
6. Produce the Phase 2 architecture plan.
7. Stop and wait for approval.

The correct stopping point is:

**Phase 1 VERIFIED → Phase 2 ARCHITECTURE PLAN PENDING APPROVAL**
