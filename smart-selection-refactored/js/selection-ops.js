/**
 * selection-ops.js — Selection-based pixel operations.
 *
 * Cutout:  extract selected pixels from active layer → new layer (same position).
 * Paint:   fill selection with solid color → new layer.
 * Delete:  erase selected pixels from active layer (destructive, undoable).
 *
 * All ops are undoable via historyManager.
 */

import * as state from './state.js';
import { layerStore } from './layers.js';
import { historyManager, _cloneContent } from './history.js';
import { requestRender } from './renderer.js';
import { repaint as repaintLayers } from './layers-panel.js';

// ─── Snapshot helper (mirrors layers-panel._snap + offsetX/Y) ─────────────────
function _snap(layer) {
    return {
        id:        layer.id,
        name:      layer.name,
        visible:   layer.visible,
        opacity:   layer.opacity,
        blendMode: layer.blendMode,
        locked:    layer.locked,
        offsetX:   layer.offsetX || 0,
        offsetY:   layer.offsetY || 0,
        content:   _cloneContent(layer.content),
    };
}

// ─── Guards ───────────────────────────────────────────────────────────────────
function _getActiveRasterLayer() {
    const layer = layerStore.getActiveLayer();
    if (!layer)                                              return { error: 'No active layer.' };
    if (layer.content.type !== 'raster' || !layer.content.imageData)
                                                             return { error: 'Active layer has no raster content.' };
    if (layer.locked)                                        return { error: 'Active layer is locked.' };
    return { layer };
}

function _hasSelection() {
    const mask = state.globalSelectionMask;
    if (!mask) return false;
    for (let i = 0; i < mask.length; i++) if (mask[i]) return true;
    return false;
}

// ─── Cutout ───────────────────────────────────────────────────────────────────
/**
 * Cut selected pixels from the active layer into a new layer above it.
 * Source pixels become transparent. New layer carries the extracted pixels at doc origin.
 * Returns null on success, or an error string.
 */
export function cutoutSelection() {
    if (!_hasSelection())                   return 'No active selection.';
    const { layer, error } = _getActiveRasterLayer();
    if (error)                              return error;

    const mask = state.globalSelectionMask;
    const srcData = layer.content.imageData;
    const W    = srcData.width;
    const H    = srcData.height;
    const offX = layer.offsetX || 0;
    const offY = layer.offsetY || 0;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;

    // Snapshot source before modification
    const srcBefore = _cloneContent(layer.content);

    // Build new ImageData (doc-sized, transparent) for extracted pixels
    const extractData = new ImageData(docW, docH);
    const srcPx = srcData.data;
    const extPx = extractData.data;

    for (let dy = 0; dy < H; dy++) {
        for (let dx = 0; dx < W; dx++) {
            const docX = dx + offX;
            const docY = dy + offY;
            if (docX < 0 || docY < 0 || docX >= docW || docY >= docH) continue;
            if (!mask[docY * docW + docX]) continue;

            const si = (dy * W + dx) * 4;
            const ei = (docY * docW + docX) * 4;

            extPx[ei]     = srcPx[si];
            extPx[ei + 1] = srcPx[si + 1];
            extPx[ei + 2] = srcPx[si + 2];
            extPx[ei + 3] = srcPx[si + 3];

            srcPx[si + 3] = 0; // erase from source
        }
    }

    // Push source change to history
    const srcAfter = _cloneContent(layer.content);
    historyManager.push({ kind: 'layerContent', layerId: layer.id, before: srcBefore, after: srcAfter });
    layerStore.updateLayerContent(layer.id, layer.content);

    // Create new layer above the source
    const newLayer = layerStore.createLayer({
        name:      layer.name + ' (cutout)',
        imageData: extractData,
        width:     docW,
        height:    docH,
    });
    newLayer.offsetX = 0;
    newLayer.offsetY = 0;

    // Push new layer creation to history
    historyManager.push({ kind: 'layerCreated', snapshot: _snap(newLayer) });

    requestRender();
    repaintLayers();
    return null;
}

// ─── Paint ────────────────────────────────────────────────────────────────────
/**
 * Fill the current selection with a solid color on a new layer.
 * @param {string} hexColor  '#rrggbb'
 * @param {number} opacity   0..1
 * Returns null on success, or an error string.
 */
export function paintSelection(hexColor, opacity = 1) {
    if (!_hasSelection()) return 'No active selection.';

    const mask = state.globalSelectionMask;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;

    const r = parseInt(hexColor.slice(1, 3), 16);
    const g = parseInt(hexColor.slice(3, 5), 16);
    const b = parseInt(hexColor.slice(5, 7), 16);
    const a = Math.round(Math.max(0, Math.min(1, opacity)) * 255);

    const paintData = new ImageData(docW, docH);
    const px = paintData.data;

    for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        const idx = i * 4;
        px[idx]     = r;
        px[idx + 1] = g;
        px[idx + 2] = b;
        px[idx + 3] = a;
    }

    const newLayer = layerStore.createLayer({
        name:      'Paint Fill',
        imageData: paintData,
        width:     docW,
        height:    docH,
    });
    newLayer.offsetX = 0;
    newLayer.offsetY = 0;

    historyManager.push({ kind: 'layerCreated', snapshot: _snap(newLayer) });

    requestRender();
    repaintLayers();
    return null;
}

// ─── Delete ───────────────────────────────────────────────────────────────────
/**
 * Erase selected pixels (alpha → 0) from the active layer.
 * Fully undoable via layerContent history entry.
 * Returns null on success, or an error string.
 */
export function deleteSelection() {
    if (!_hasSelection())                   return 'No active selection.';
    const { layer, error } = _getActiveRasterLayer();
    if (error)                              return error;

    const mask = state.globalSelectionMask;
    const srcData = layer.content.imageData;
    const W    = srcData.width;
    const H    = srcData.height;
    const offX = layer.offsetX || 0;
    const offY = layer.offsetY || 0;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;

    const before = _cloneContent(layer.content);
    const px     = srcData.data;

    for (let dy = 0; dy < H; dy++) {
        for (let dx = 0; dx < W; dx++) {
            const docX = dx + offX;
            const docY = dy + offY;
            if (docX < 0 || docY < 0 || docX >= docW || docY >= docH) continue;
            if (!mask[docY * docW + docX]) continue;
            px[(dy * W + dx) * 4 + 3] = 0;
        }
    }

    const after = _cloneContent(layer.content);
    historyManager.push({ kind: 'layerContent', layerId: layer.id, before, after });
    layerStore.updateLayerContent(layer.id, layer.content);

    requestRender();
    return null;
}
