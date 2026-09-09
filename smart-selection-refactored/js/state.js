/**
 * state.js — Application state ownership.
 * All mutable global state lives here. Import and mutate via the exported
 * references. No UI or algorithm logic belongs here.
 *
 * HISTORY NOTE (Phase 2A):
 * The legacy undoStack, redoStack, imageUndoStack, imageRedoStack and
 * snapshotForUndo / snapshotImageForUndo have been REMOVED.
 * All undo/redo is now managed exclusively by historyManager in history.js.
 */

// ─── Document open state ──────────────────────────────────────────────────────
// false = no document open (welcome screen); true = document is active
export let documentOpen        = false;
export let documentResolution  = 72;    // PPI — informational, stored for display
export let documentBgColor     = null;  // null = transparent, '#ffffff' etc. for filled

export function setDocumentOpen(v)       { documentOpen = v; }
export function setDocumentResolution(v) { documentResolution = v; }
export function setDocumentBgColor(c)    { documentBgColor = c; }

// ─── Tool / Mode ─────────────────────────────────────────────────────────────── Layer boundary overlay toggle ───────────────────────────────────────────
export let showLayerBounds = false;
export function setShowLayerBounds(v) { showLayerBounds = v; }

// ─── Transform proportional lock ──────────────────────────────────────────────
export let transformProportional = false;
export function setTransformProportional(v) { transformProportional = v; }

// ─── Tool / Mode ──────────────────────────────────────────────────────────────
export let currentTool = 'none';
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
export let lastSelectionMask   = null;   // saved on every non-empty selection → enables Reselect

export function setGlobalSelectionMask(mask) { globalSelectionMask = mask; }
export function setActiveContours(c)         { activeContours = c; }
export function setBoundaryPixels(b)         { boundaryPixels = b; }
export function setLastSelectionMask(mask)   { lastSelectionMask = mask ? mask.slice() : null; }

// ─── Zoom / Pan (view transform) ──────────────────────────────────────────────
export let zoom    = 1.0;
export let panX    = 0;
export let panY    = 0;
export let isPanning = false;

export function setZoom(v)       { zoom = Math.max(0.1, Math.min(16, v)); }
export function setPan(x, y)     { panX = x; panY = y; }
export function setIsPanning(v)  { isPanning = v; }

// ─── Compare divider position (0..1, fraction of canvas width) ───────────────
export let compareDivider = 0.5;
export function setCompareDivider(v) { compareDivider = Math.max(0.01, Math.min(0.99, v)); }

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
