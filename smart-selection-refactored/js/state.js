/**
 * state.js — Application state ownership.
 * All mutable global state lives here. Import and mutate via the exported
 * references. No UI or algorithm logic belongs here.
 */

// ─── Tool / Mode ──────────────────────────────────────────────────────────────
export let currentTool = 'wand';
export let currentMode = 'replace';

export function setCurrentTool(t) { currentTool = t; }
export function setCurrentMode(m) { currentMode = m; }

// ─── Canvas dimensions (kept in sync with actual canvas elements) ─────────────
export let canvasWidth  = 900;
export let canvasHeight = 550;

export function setCanvasDimensions(w, h) {
    canvasWidth  = w;
    canvasHeight = h;
}

// ─── Selection mask ───────────────────────────────────────────────────────────
export let globalSelectionMask = null;
export let activeContours      = [];
export let boundaryPixels      = [];

export function setGlobalSelectionMask(mask) { globalSelectionMask = mask; }
export function setActiveContours(c)         { activeContours = c; }
export function setBoundaryPixels(b)         { boundaryPixels = b; }

// ─── Undo / Redo ──────────────────────────────────────────────────────────────
export const undoStack  = [];
export const redoStack  = [];
export const MAX_HISTORY = 30;

/**
 * Snapshot the current globalSelectionMask onto the undo stack.
 * Lives here (not canvas.js) to avoid a circular import with selection.js.
 */
export function snapshotForUndo() {
    if (!globalSelectionMask) return;
    undoStack.push(globalSelectionMask.slice());
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
    // ui.updateUndoRedoBtns() is called by callers that have access to ui
}

// ─── Animation ────────────────────────────────────────────────────────────────
export let dashOffset    = 0;
export let lastTimestamp = 0;

export function setDashOffset(v)    { dashOffset = v; }
export function setLastTimestamp(v) { lastTimestamp = v; }

// ─── Drag / interaction ───────────────────────────────────────────────────────
export let isDragging = false;
export let dragStart  = { x: 0, y: 0 };
export let dragEnd    = { x: 0, y: 0 };

export function setIsDragging(v) { isDragging = v; }
export function setDragStart(p)  { dragStart = p; }
export function setDragEnd(p)    { dragEnd = p; }

// ─── Quick Selection stroke ───────────────────────────────────────────────────
export let quickStrokePoints = [];
export function setQuickStrokePoints(pts) { quickStrokePoints = pts; }

// ─── Lasso ────────────────────────────────────────────────────────────────────
export let lassoPoints = [];
export let lassoActive = false;

export function setLassoPoints(pts) { lassoPoints = pts; }
export function setLassoActive(v)   { lassoActive = v; }

// ─── AI Select ────────────────────────────────────────────────────────────────
export let aiHints     = [];
export let aiWorker    = null;
export let aiPainting  = false;
export let aiPaintType = 'fg';
export let aiLastPoint = null;

export function setAiHints(h)     { aiHints = h; }
export function setAiWorker(w)    { aiWorker = w; }
export function setAiPainting(v)  { aiPainting = v; }
export function setAiPaintType(t) { aiPaintType = t; }
export function setAiLastPoint(p) { aiLastPoint = p; }
