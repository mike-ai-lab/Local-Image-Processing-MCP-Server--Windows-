/**
 * document.js — Document model and layer definitions.
 *
 * Owns the document/layer data structure. Has NO knowledge of:
 *   - DOM or canvas elements
 *   - rendering primitives (OffscreenCanvas, ctx, etc.)
 *   - UI or event handling
 *
 * Layer content is stored as a typed content descriptor:
 *   { type: 'raster',  imageData: ImageData, width, height }
 *   { type: 'empty',   width, height }
 *   (future: 'result', 'mask', 'vector', 'adjustment')
 *
 * Index 0 = bottom layer (Photoshop convention).
 * Layers are rendered bottom-to-top.
 */

// ─── Layer types ──────────────────────────────────────────────────────────────
export const LayerType = Object.freeze({
    RASTER : 'raster',
    EMPTY  : 'empty',
    // Reserved for Phase 2:
    // RESULT : 'result',
    // MASK   : 'mask',
});

// ─── ID generator ─────────────────────────────────────────────────────────────
let _nextId = 1;
function _genId() { return 'layer_' + (_nextId++); }

// ─── Layer factory ────────────────────────────────────────────────────────────
/**
 * Create a new layer descriptor.
 * @param {object} opts
 * @param {string} [opts.name]
 * @param {string} [opts.type]       - LayerType constant
 * @param {ImageData} [opts.imageData] - for raster layers
 * @param {number} [opts.width]
 * @param {number} [opts.height]
 * @returns {Layer}
 */
export function createLayerDescriptor({ name, type = LayerType.RASTER, imageData, width, height } = {}) {
    const w = width  || (imageData ? imageData.width  : 0);
    const h = height || (imageData ? imageData.height : 0);
    return {
        id        : _genId(),
        name      : name || 'Layer',
        type,
        visible   : true,
        opacity   : 1.0,
        blendMode : 'source-over',
        locked    : false,
        offsetX   : 0,   // canvas-space pixel offset from origin (move tool)
        offsetY   : 0,
        // ── Non-destructive transform (free transform tool) ──────────────────
        scaleX    : 1.0,   // horizontal scale factor (negative = flip)
        scaleY    : 1.0,   // vertical scale factor   (negative = flip)
        rotation  : 0,     // degrees, clockwise
        flipH     : false, // horizontal flip (applied on top of scaleX)
        flipV     : false, // vertical flip   (applied on top of scaleY)
        content   : type === LayerType.RASTER
            ? { type: LayerType.RASTER, imageData, width: w, height: h }
            : { type: LayerType.EMPTY,  width: w, height: h },
    };
}

// ─── Document class ───────────────────────────────────────────────────────────
export class Document {
    constructor() {
        this.width         = 900;
        this.height        = 550;
        this.layers        = [];   // index 0 = bottom
        this.activeLayerId = null;
        this._listeners    = [];
    }

    /** Register a change listener: fn(changeType, layerId?) */
    onChange(fn) {
        this._listeners.push(fn);
        return () => { this._listeners = this._listeners.filter(f => f !== fn); };
    }

    _emit(changeType, layerId) {
        for (const fn of this._listeners) fn(changeType, layerId);
    }

    // ─── Dimensions ──────────────────────────────────────────────────────────
    setDimensions(w, h) {
        this.width  = w;
        this.height = h;
        this._emit('dimensions');
    }

    // ─── Layer ordering ───────────────────────────────────────────────────────
    /** Returns layers from bottom to top (index 0 = bottom). */
    getLayersBottomToTop() {
        return this.layers;
    }

    /** Returns layers in render order (bottom first). */
    getRenderOrder() {
        return this.layers.filter(l => l.visible);
    }

    // ─── Active layer ─────────────────────────────────────────────────────────
    setActiveLayer(id) {
        if (this.layers.find(l => l.id === id)) {
            this.activeLayerId = id;
            this._emit('activeLayer', id);
        }
    }

    getActiveLayer() {
        return this.layers.find(l => l.id === this.activeLayerId) || null;
    }

    getLayerById(id) {
        return this.layers.find(l => l.id === id) || null;
    }

    // ─── Mutations (internal — use layers.js API externally) ─────────────────
    _addLayer(layer, index) {
        if (index === undefined) {
            this.layers.push(layer);
        } else {
            this.layers.splice(index, 0, layer);
        }
        this._emit('layerAdded', layer.id);
        return layer;
    }

    _removeLayer(id) {
        const idx = this.layers.findIndex(l => l.id === id);
        if (idx === -1) return false;
        this.layers.splice(idx, 1);
        if (this.activeLayerId === id) {
            this.activeLayerId = this.layers.length ? this.layers[Math.min(idx, this.layers.length - 1)].id : null;
        }
        this._emit('layerRemoved', id);
        return true;
    }

    _updateLayer(id, props) {
        const layer = this.getLayerById(id);
        if (!layer) return;
        Object.assign(layer, props);
        this._emit('layerUpdated', id);
    }

    _updateLayerContent(id, content) {
        const layer = this.getLayerById(id);
        if (!layer) return;
        layer.content = content;
        this._emit('layerContentUpdated', id);
    }

    _moveLayer(id, newIndex) {
        const idx = this.layers.findIndex(l => l.id === id);
        if (idx === -1) return;
        const [layer] = this.layers.splice(idx, 1);
        this.layers.splice(newIndex, 0, layer);
        this._emit('layerReordered', id);
    }

    // ─── Reset ────────────────────────────────────────────────────────────────
    reset(w = 900, h = 550) {
        this.layers        = [];
        this.activeLayerId = null;
        this.width         = w;
        this.height        = h;
        this._emit('reset');
    }
}

// ─── Singleton document instance ──────────────────────────────────────────────
export const appDocument = new Document();
