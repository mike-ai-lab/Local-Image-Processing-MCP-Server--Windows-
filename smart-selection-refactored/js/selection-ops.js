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
import { getSelectionSourcePixels } from './renderer.js';

// ─── Snapshot helper ──────────────────────────────────────────────────────────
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

// ─── Flatten layer transform into content ─────────────────────────────────────
// When a layer has scale/rotation/flip, rasterize it to doc-space pixels
// so pixel operations work in the same coordinate space as the selection mask.
function _flattenTransform(layer) {
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;
    const sx  = (layer.scaleX  ?? 1) * (layer.flipH ? -1 : 1);
    const sy  = (layer.scaleY  ?? 1) * (layer.flipV ? -1 : 1);
    const rot = (layer.rotation || 0);
    const ox  = layer.offsetX || 0;
    const oy  = layer.offsetY || 0;
    const lw  = layer.content.imageData.width;
    const lh  = layer.content.imageData.height;
    const isIdentity = ox === 0 && oy === 0 && sx === 1 && sy === 1
                    && rot === 0 && lw === docW && lh === docH;
    if (isIdentity) return false; // nothing to flatten

    // Use getSelectionSourcePixels which already does this transform
    const composited = getSelectionSourcePixels();
    if (!composited) return false;

    // Replace layer content with doc-sized composited pixels, reset transform
    layer.content = { type: 'raster', imageData: composited, width: docW, height: docH };
    layer.offsetX = 0;
    layer.offsetY = 0;
    layer.scaleX  = 1;
    layer.scaleY  = 1;
    layer.rotation = 0;
    layer.flipH   = false;
    layer.flipV   = false;
    layerStore.updateLayerContent(layer.id, layer.content);
    layerStore.setLayerTransform(layer.id, { offsetX:0, offsetY:0, scaleX:1, scaleY:1, rotation:0, flipH:false, flipV:false });
    return true;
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

    // Flatten any scale/rotation so pixel ops match the selection mask coordinate space
    const srcBefore = _cloneContent(layer.content);
    const wasBefore = { offsetX: layer.offsetX||0, offsetY: layer.offsetY||0,
                        scaleX: layer.scaleX??1, scaleY: layer.scaleY??1,
                        rotation: layer.rotation||0, flipH: layer.flipH||false, flipV: layer.flipV||false };
    _flattenTransform(layer);

    // After flatten, layer content is doc-sized at origin
    const mask = state.globalSelectionMask;
    const srcData = layer.content.imageData;
    const W    = srcData.width;
    const H    = srcData.height;
    const offX = layer.offsetX || 0;
    const offY = layer.offsetY || 0;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;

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

// ─── Cutout same layer (erase in place) ───────────────────────────────────────
export function cutoutSameLayer() {
    // Same as deleteSelection — flatten transform then erase masked pixels
    return deleteSelection();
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

// ─── Paint same layer (composite color onto existing pixels) ──────────────────
/**
 * Fill selected pixels on the active layer directly.
 * Alpha-composites the fill color over existing pixels.
 */
export function paintSameLayer(hexColor, opacity = 1) {
    if (!_hasSelection()) return 'No active selection.';
    const { layer, error } = _getActiveRasterLayer();
    if (error) return error;

    const before = _cloneContent(layer.content);
    _flattenTransform(layer);

    const mask = state.globalSelectionMask;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;
    const srcData = layer.content.imageData;
    const px  = srcData.data;

    const r = parseInt(hexColor.slice(1, 3), 16);
    const g = parseInt(hexColor.slice(3, 5), 16);
    const b = parseInt(hexColor.slice(5, 7), 16);
    const fa = Math.max(0, Math.min(1, opacity));  // fill alpha 0..1

    const W    = srcData.width;
    const H    = srcData.height;
    const offX = layer.offsetX || 0;
    const offY = layer.offsetY || 0;

    for (let dy = 0; dy < H; dy++) {
        for (let dx = 0; dx < W; dx++) {
            const docX = dx + offX;
            const docY = dy + offY;
            if (docX < 0 || docY < 0 || docX >= docW || docY >= docH) continue;
            if (!mask[docY * docW + docX]) continue;
            const i  = (dy * W + dx) * 4;
            const ba = px[i + 3] / 255;  // existing alpha
            // Porter-Duff source-over
            const outA = fa + ba * (1 - fa);
            if (outA === 0) continue;
            px[i]     = Math.round((r * fa + px[i]     * ba * (1 - fa)) / outA);
            px[i + 1] = Math.round((g * fa + px[i + 1] * ba * (1 - fa)) / outA);
            px[i + 2] = Math.round((b * fa + px[i + 2] * ba * (1 - fa)) / outA);
            px[i + 3] = Math.round(outA * 255);
        }
    }

    const after = _cloneContent(layer.content);
    historyManager.push({ kind: 'layerContent', layerId: layer.id, before, after });
    layerStore.updateLayerContent(layer.id, layer.content);
    requestRender();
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

    // Flatten transform so pixel coords match the selection mask
    const before = _cloneContent(layer.content);
    _flattenTransform(layer);

    const mask    = state.globalSelectionMask;
    const srcData = layer.content.imageData;
    const W    = srcData.width;
    const H    = srcData.height;
    const offX = layer.offsetX || 0;
    const offY = layer.offsetY || 0;
    const docW = state.canvasWidth;
    const docH = state.canvasHeight;
    const px   = srcData.data;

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
