/**
 * layers.js — Layer store / controlled mutation API.
 *
 * ALL layer mutations must go through this module.
 * No other module may directly modify appDocument.layers[].
 *
 * Index 0 = bottom layer (Photoshop convention).
 *
 * Exports a single `layerStore` object with all operations.
 * Internally delegates to appDocument for state storage.
 */

import { appDocument, createLayerDescriptor, LayerType } from './document.js';

export { LayerType };

const doc = appDocument;

export const layerStore = {

    // ─── Init / Reset ─────────────────────────────────────────────────────────
    init() {
        // Nothing to initialise beyond the document singleton
    },

    reset(w, h) {
        doc.reset(w, h);
    },

    // ─── Create ───────────────────────────────────────────────────────────────
    /**
     * Create a new layer and add it above the current active layer.
     * Returns the new layer.
     */
    createLayer({ name, type = LayerType.RASTER, imageData, width, height } = {}) {
        const layer = createLayerDescriptor({ name, type, imageData,
            width  : width  || doc.width,
            height : height || doc.height,
        });
        // Insert above current active layer, or at top if none
        const activeIdx = doc.layers.findIndex(l => l.id === doc.activeLayerId);
        const insertAt  = activeIdx >= 0 ? activeIdx + 1 : doc.layers.length;
        doc._addLayer(layer, insertAt);
        doc.setActiveLayer(layer.id);
        return layer;
    },

    /**
     * Create an empty transparent layer with a unique auto-incremented name.
     */
    createEmptyLayer(name) {
        const finalName = name || _uniqueLayerName(doc.layers);
        return this.createLayer({ name: finalName, type: LayerType.EMPTY });
    },

    // ─── Delete ───────────────────────────────────────────────────────────────
    deleteLayer(id) {
        return doc._removeLayer(id);
    },

    // ─── Duplicate ────────────────────────────────────────────────────────────
    duplicateLayer(id) {
        const src = doc.getLayerById(id);
        if (!src) return null;
        // Deep-copy content
        let contentCopy;
        if (src.content.type === LayerType.RASTER && src.content.imageData) {
            const src_d = src.content.imageData;
            const copy  = new ImageData(
                new Uint8ClampedArray(src_d.data),
                src_d.width, src_d.height
            );
            contentCopy = { type: LayerType.RASTER, imageData: copy, width: copy.width, height: copy.height };
        } else {
            contentCopy = { ...src.content };
        }
        const dup = createLayerDescriptor({
            name      : src.name + ' copy',
            type      : src.content.type,
            imageData : contentCopy.imageData,
            width     : contentCopy.width,
            height    : contentCopy.height,
        });
        dup.opacity   = src.opacity;
        dup.blendMode = src.blendMode;
        dup.visible   = src.visible;
        dup.locked    = src.locked;
        // Preserve the source layer's canvas offset so the duplicate
        // starts at the exact same visual position (no jump on Ctrl+drag)
        dup.offsetX   = src.offsetX || 0;
        dup.offsetY   = src.offsetY || 0;
        const srcIdx = doc.layers.findIndex(l => l.id === id);
        doc._addLayer(dup, srcIdx + 1);
        doc.setActiveLayer(dup.id);
        return dup;
    },

    // ─── Rename ───────────────────────────────────────────────────────────────
    renameLayer(id, name) {
        doc._updateLayer(id, { name });
    },

    // ─── Move / Reorder ───────────────────────────────────────────────────────
    /** Move layer to absolute index (0 = bottom). */
    moveLayer(id, newIndex) {
        const clamped = Math.max(0, Math.min(doc.layers.length - 1, newIndex));
        doc._moveLayer(id, clamped);
    },

    /** Move layer one step toward the top. */
    moveLayerUp(id) {
        const idx = doc.layers.findIndex(l => l.id === id);
        if (idx < doc.layers.length - 1) doc._moveLayer(id, idx + 1);
    },

    /** Move layer one step toward the bottom. */
    moveLayerDown(id) {
        const idx = doc.layers.findIndex(l => l.id === id);
        if (idx > 0) doc._moveLayer(id, idx - 1);
    },

    // ─── Active layer ─────────────────────────────────────────────────────────
    setActiveLayer(id) {
        doc.setActiveLayer(id);
    },

    getActiveLayer() {
        return doc.getActiveLayer();
    },

    getLayerById(id) {
        return doc.getLayerById(id);
    },

    getAllLayers() {
        return doc.getLayersBottomToTop();
    },

    // ─── Visibility ───────────────────────────────────────────────────────────
    toggleVisibility(id) {
        const layer = doc.getLayerById(id);
        if (layer) doc._updateLayer(id, { visible: !layer.visible });
    },

    setVisible(id, visible) {
        doc._updateLayer(id, { visible });
    },

    // ─── Opacity ──────────────────────────────────────────────────────────────
    setOpacity(id, opacity) {
        doc._updateLayer(id, { opacity: Math.max(0, Math.min(1, opacity)) });
    },

    // ─── Blend mode ───────────────────────────────────────────────────────────
    setBlendMode(id, blendMode) {
        doc._updateLayer(id, { blendMode });
    },

    // ─── Lock ─────────────────────────────────────────────────────────────────
    toggleLock(id) {
        const layer = doc.getLayerById(id);
        if (layer) doc._updateLayer(id, { locked: !layer.locked });
    },

    // ─── Offset (move tool) ───────────────────────────────────────────────────
    setLayerOffset(id, offsetX, offsetY) {
        doc._updateLayer(id, { offsetX, offsetY });
    },

    // ─── Non-destructive transform (free transform tool) ─────────────────────
    /**
     * Apply any combination of transform properties to a layer.
     * All properties are optional — only provided keys are changed.
     * @param {string} id
     * @param {{ offsetX?, offsetY?, scaleX?, scaleY?, rotation?, flipH?, flipV? }} props
     */
    setLayerTransform(id, props) {
        const allowed = ['offsetX','offsetY','scaleX','scaleY','rotation','flipH','flipV'];
        const update  = {};
        for (const k of allowed) {
            if (props[k] !== undefined) update[k] = props[k];
        }
        if (Object.keys(update).length) doc._updateLayer(id, update);
    },

    // ─── Content update ───────────────────────────────────────────────────────
    /**
     * Replace the content of a layer.
     * Used by canvas.js after BG Remove (Phase 2) or undo restore.
     */
    updateLayerContent(id, content) {
        doc._updateLayerContent(id, content);
    },

    // ─── Document dimensions ──────────────────────────────────────────────────
    setDimensions(w, h) {
        doc.setDimensions(w, h);
    },

    get width()  { return doc.width; },
    get height() { return doc.height; },
};

// ─── Unique layer name generator ──────────────────────────────────────────────
// Scans existing layer names for "New Layer N" pattern and returns the next
// available name. Never returns a name already in use.
function _uniqueLayerName(layers) {
    const base    = 'New Layer';
    const used    = new Set(layers.map(l => l.name));
    if (!used.has(base)) return base;
    let n = 1;
    while (used.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
}
