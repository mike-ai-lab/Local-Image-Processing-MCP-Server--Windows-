/**
 * renderer.js — Document compositor.
 *
 * Responsibility:
 *   Document layers (bottom→top) → composite → write to imageCanvas
 *
 * The renderer is the ONLY module that writes to imageCanvas.
 * All other modules must use requestRender() to schedule an update.
 *
 * requestRender() batches multiple rapid calls into one animation frame.
 * render() performs the actual composite synchronously (use for init only).
 *
 * getSelectionSourcePixels():
 *   Returns the active raster layer's ImageData directly.
 *   This is the authoritative editable pixel source for all selection tools.
 *   Falls back to a composite canvas readback ONLY if no active raster layer
 *   exists — this fallback is documented and must not be silently expanded.
 *
 * renderRaw() has been REMOVED (was a Phase 1 temporary bootstrap shim).
 * The demo scene is now replaced by a proper empty document layer.
 */

import { appDocument, LayerType } from './document.js';

// ─── Canvas refs (set on init) ────────────────────────────────────────────────
let _imgCtx    = null;
let _imgCanvas = null;

// ─── Per-layer offscreen surface cache (private) ──────────────────────────────
// Map<layerId, { surface: OffscreenCanvas | HTMLCanvasElement, dirty: boolean }>
const _cache = new Map();

// ─── RAF-based dirty rendering ────────────────────────────────────────────────
let _compositeDirty = false;
let _rafPending     = false;

/**
 * Schedule a render on the next animation frame.
 * Safe to call many times per frame — only one render will occur.
 */
export function requestRender() {
    _compositeDirty = true;
    if (!_rafPending) {
        _rafPending = true;
        requestAnimationFrame(() => {
            _rafPending = false;
            if (_compositeDirty) render();
        });
    }
}

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initRenderer(imgCanvas) {
    _imgCanvas = imgCanvas;
    _imgCtx    = imgCanvas.getContext('2d', { willReadFrequently: true });

    // Invalidate surface cache on content change; clear everything on reset
    appDocument.onChange((type, id) => {
        if (type === 'layerContentUpdated' && id) {
            const entry = _cache.get(id);
            if (entry) entry.dirty = true;
            _compositeDirty = true;
        }
        if (type === 'reset') {
            _cache.clear();
            _compositeDirty = true;
        }
        // Property changes (opacity, visibility, blendMode) only need composite redo
        if (type === 'layerUpdated' || type === 'layerAdded' || type === 'layerRemoved'
                || type === 'layerReordered' || type === 'activeLayer') {
            _compositeDirty = true;
        }
    });
}

// ─── Render ───────────────────────────────────────────────────────────────────
/**
 * Composite all visible layers and write the result to imageCanvas.
 * This is the ONLY path that writes to imageCanvas.
 * Prefer requestRender() over calling this directly.
 */
export function render() {
    if (!_imgCtx) return;
    _compositeDirty = false;
    const doc = appDocument;
    const W   = doc.width;
    const H   = doc.height;

    if (_imgCanvas.width !== W || _imgCanvas.height !== H) {
        _imgCanvas.width  = W;
        _imgCanvas.height = H;
    }

    _imgCtx.clearRect(0, 0, W, H);

    const visibleLayers = doc.getRenderOrder();
    for (const layer of visibleLayers) {
        _imgCtx.save();
        _imgCtx.globalAlpha              = layer.opacity;
        _imgCtx.globalCompositeOperation = layer.blendMode || 'source-over';

        const surface = _getLayerSurface(layer);
        if (surface) {
            _imgCtx.drawImage(surface, 0, 0);
        }

        _imgCtx.restore();
    }
}

// ─── Selection source pixels ──────────────────────────────────────────────────
/**
 * Returns the pixel data that selection algorithms operate against.
 *
 * AUTHORITATIVE SOURCE: the active raster layer's ImageData.
 * This allows selection tools to operate on the actual editable layer content
 * rather than a flattened composite of all layers.
 *
 * FALLBACK: composite canvas readback, used ONLY when:
 *   - there is no active layer, OR
 *   - the active layer has no raster ImageData (e.g. it is an empty layer)
 * The fallback is logged to the console so it is never silent.
 * It must not be expanded — if you need composite selection, make it explicit.
 */
export function getSelectionSourcePixels() {
    const active = appDocument.getActiveLayer();
    if (active?.content?.type === 'raster' && active.content.imageData) {
        return active.content.imageData;
    }
    // Fallback: read composite from imageCanvas
    // This path is only valid when there is no active raster layer.
    if (_imgCtx && _imgCanvas) {
        console.warn('[renderer] getSelectionSourcePixels: no active raster layer — falling back to composite readback.');
        return _imgCtx.getImageData(0, 0, _imgCanvas.width, _imgCanvas.height);
    }
    return null;
}

// ─── Cache invalidation (call after external content change) ─────────────────
export function invalidateLayer(layerId) {
    const entry = _cache.get(layerId);
    if (entry) entry.dirty = true;
    _compositeDirty = true;
}

// ─── Private: get or build the offscreen surface for a layer ─────────────────
function _getLayerSurface(layer) {
    if (layer.content.type === LayerType.EMPTY) return null;

    let entry = _cache.get(layer.id);

    if (!entry || entry.dirty) {
        const { imageData, width, height } = layer.content;
        if (!imageData) return null;

        let surface;
        if (typeof OffscreenCanvas !== 'undefined') {
            surface = new OffscreenCanvas(width, height);
        } else {
            surface = document.createElement('canvas');
            surface.width  = width;
            surface.height = height;
        }
        surface.getContext('2d').putImageData(imageData, 0, 0);
        _cache.set(layer.id, { surface, dirty: false });
        return surface;
    }

    return entry.surface;
}
