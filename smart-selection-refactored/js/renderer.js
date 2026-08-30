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
            _invalidateThumb(id);
            _compositeDirty = true;
        }
        if (type === 'reset') {
            _cache.clear();
            _thumbCache.clear();
            _compositeDirty = true;
        }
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
        const surface = _getLayerSurface(layer);
        if (!surface) continue;

        const lw = layer.content.width  || surface.width;
        const lh = layer.content.height || surface.height;
        const ox = layer.offsetX  || 0;
        const oy = layer.offsetY  || 0;
        const sx = (layer.scaleX  ?? 1) * (layer.flipH ? -1 : 1);
        const sy = (layer.scaleY  ?? 1) * (layer.flipV ? -1 : 1);
        const rot = ((layer.rotation || 0) * Math.PI) / 180;

        _imgCtx.save();
        _imgCtx.globalAlpha              = layer.opacity;
        _imgCtx.globalCompositeOperation = layer.blendMode || 'source-over';

        // Translate to the layer centre (offset + half-layer), rotate, scale, draw
        const cx = ox + lw / 2;
        const cy = oy + lh / 2;
        _imgCtx.translate(cx, cy);
        if (rot !== 0) _imgCtx.rotate(rot);
        if (sx !== 1 || sy !== 1) _imgCtx.scale(sx, sy);
        _imgCtx.drawImage(surface, -lw / 2, -lh / 2);

        _imgCtx.restore();
    }
}

// ─── Selection source pixels ──────────────────────────────────────────────────
/**
 * Returns pixel data in DOCUMENT space (full canvas W×H) for selection algorithms.
 *
 * Always returns an ImageData of exactly (doc.width × doc.height) so that:
 *  - selection mask indices map 1:1 to canvas pixel coordinates
 *  - overlay rendering (renderOverlay) is always consistent
 *  - algorithms receive coordinates that match what the user clicked
 *
 * For the active raster layer: painted at its offsetX/offsetY onto a
 * blank document-sized surface. Pixels outside the layer bounds are
 * transparent (0,0,0,0) — algorithms treat fully-transparent as unselectable.
 *
 * Fallback: composite canvas readback when there is no active raster layer.
 */
export function getSelectionSourcePixels() {
    const doc    = appDocument;
    const W      = doc.width;
    const H      = doc.height;
    const active = doc.getActiveLayer();

    if (active?.content?.type === 'raster' && active.content.imageData) {
        const { imageData, width: lw, height: lh } = active.content;
        const ox  = active.offsetX  || 0;
        const oy  = active.offsetY  || 0;
        const sx  = (active.scaleX  ?? 1) * (active.flipH ? -1 : 1);
        const sy  = (active.scaleY  ?? 1) * (active.flipV ? -1 : 1);
        const rot = ((active.rotation || 0) * Math.PI) / 180;
        const isIdentity = ox === 0 && oy === 0 && sx === 1 && sy === 1 && rot === 0
                        && lw === W && lh === H;

        // Fast path: no transform and layer fills the document
        if (isIdentity) return imageData;

        // Stamp layer at its transform onto a blank doc-sized surface
        let surface;
        if (typeof OffscreenCanvas !== 'undefined') {
            surface = new OffscreenCanvas(W, H);
        } else {
            surface = document.createElement('canvas');
            surface.width = W; surface.height = H;
        }
        const ctx = surface.getContext('2d');
        const src = _getLayerSurface(active);
        if (src) {
            const cx = ox + lw / 2;
            const cy = oy + lh / 2;
            ctx.translate(cx, cy);
            if (rot !== 0) ctx.rotate(rot);
            if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
            ctx.drawImage(src, -lw / 2, -lh / 2);
        }
        return ctx.getImageData(0, 0, W, H);
    }

    // Fallback: composite readback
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

// ─── Thumbnail generation ─────────────────────────────────────────────────────
const _thumbCache = new Map();

/**
 * Returns a 48×48 dataURL thumbnail for a layer. Lazy — only rebuilt when
 * the layer surface has been marked dirty. Returns null for empty layers.
 */
export function getLayerThumbnail(layerId) {
    const layer = appDocument.getLayerById(layerId);
    if (!layer || layer.content.type === 'empty' || !layer.content.imageData) return null;

    const cached      = _thumbCache.get(layerId);
    const surfEntry   = _cache.get(layerId);
    const needsRebuild = !cached || (surfEntry?.dirty);

    if (needsRebuild) _buildThumbnail(layer);
    return _thumbCache.get(layerId)?.dataURL ?? null;
}

function _buildThumbnail(layer) {
    const { width, height } = layer.content;
    const SIZE = 48;

    let thumb;
    if (typeof OffscreenCanvas !== 'undefined') {
        thumb = new OffscreenCanvas(SIZE, SIZE);
    } else {
        thumb = document.createElement('canvas');
        thumb.width  = SIZE;
        thumb.height = SIZE;
    }
    const ctx = thumb.getContext('2d');

    // Checkerboard background (transparency indicator)
    const cell = 6;
    for (let y = 0; y < SIZE; y += cell) {
        for (let x = 0; x < SIZE; x += cell) {
            ctx.fillStyle = ((x / cell + y / cell) % 2 === 0) ? '#555' : '#333';
            ctx.fillRect(x, y, cell, cell);
        }
    }

    // Scale layer surface to fit
    const ratio = Math.min(SIZE / width, SIZE / height);
    const dw    = Math.round(width  * ratio);
    const dh    = Math.round(height * ratio);
    const dx    = Math.round((SIZE - dw) / 2);
    const dy    = Math.round((SIZE - dh) / 2);

    const surface = _getLayerSurface(layer);
    if (surface) ctx.drawImage(surface, dx, dy, dw, dh);

    // OffscreenCanvas.toDataURL is not available — use HTMLCanvasElement fallback
    let dataURL;
    if (thumb instanceof OffscreenCanvas) {
        const fb = document.createElement('canvas');
        fb.width = SIZE; fb.height = SIZE;
        fb.getContext('2d').drawImage(thumb, 0, 0);
        dataURL = fb.toDataURL('image/png');
    } else {
        dataURL = thumb.toDataURL('image/png');
    }

    _thumbCache.set(layer.id, { dataURL, dirty: false });
}

// Mark thumbnail dirty when layer content changes (called by onChange handler)
function _invalidateThumb(layerId) {
    const t = _thumbCache.get(layerId);
    if (t) t.dirty = true;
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
