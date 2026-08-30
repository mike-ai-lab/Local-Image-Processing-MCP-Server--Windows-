/**
 * align-tool.js — Layer alignment and fit/fill operations.
 *
 * All operations act on the active layer relative to the document bounds.
 * Every operation is a single layerTransform history command (fully undoable).
 *
 * Alignment operations (9 standard positions):
 *   Horizontal: left, center-h, right
 *   Vertical:   top,  center-v, bottom
 *   Combined:   top-left, top-center, top-right,
 *               mid-left, center,     mid-right,
 *               bot-left, bot-center, bot-right
 *
 * Fit/Fill:
 *   fit  — scale proportionally so the layer fits entirely within the doc
 *   fill — scale proportionally so the layer covers the entire doc
 *   Both options also center the layer after scaling.
 */

import { layerStore }    from './layers.js';
import { historyManager } from './history.js';
import { requestRender }  from './renderer.js';
import { updateUndoRedoBtns, showStatus } from './ui.js';
import { appDocument }   from './document.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Snapshot the current transform props of a layer for history. */
function _snapshot(layer) {
    return {
        offsetX  : layer.offsetX  || 0,
        offsetY  : layer.offsetY  || 0,
        scaleX   : layer.scaleX   ?? 1,
        scaleY   : layer.scaleY   ?? 1,
        rotation : layer.rotation || 0,
        flipH    : layer.flipH    || false,
        flipV    : layer.flipV    || false,
    };
}

/** Compute the effective rendered size of a layer (after scale). */
function _renderedSize(layer) {
    const lw = layer.content.width  || 0;
    const lh = layer.content.height || 0;
    return {
        w : lw * Math.abs(layer.scaleX ?? 1),
        h : lh * Math.abs(layer.scaleY ?? 1),
    };
}

/** Push transform to history and re-render. */
function _commit(layer, before, tool = 'move') {
    const after = _snapshot(layer);
    historyManager.push({
        kind       : 'layerTransform',
        layerId    : layer.id,
        before,
        after,
        toolBefore : tool,
        toolAfter  : tool,
    });
    requestRender();
    updateUndoRedoBtns();
}

// ─── Core align operation ─────────────────────────────────────────────────────

/**
 * Align the active layer within the document.
 * @param {'left'|'center-h'|'right'|'top'|'center-v'|'bottom'} axis
 */
export function alignLayer(axis) {
    const layer = layerStore.getActiveLayer();
    if (!layer || !layer.content.width) { showStatus('No active layer to align.'); return; }

    const doc  = appDocument;
    const dw   = doc.width;
    const dh   = doc.height;
    // Raw (unscaled) content dimensions — the renderer pivots around
    // (offsetX + rawW/2, offsetY + rawH/2) then applies scale.
    // So the visible left edge  = cx - rawW/2 * |scaleX|
    //    the visible right edge = cx + rawW/2 * |scaleX|
    // To align the visible bounds we must solve for offsetX, not the raw size.
    const rawW  = layer.content.width;
    const rawH  = layer.content.height;
    const { w: visW, h: visH } = _renderedSize(layer); // scaled visible size
    const before = _snapshot(layer);

    let ox = layer.offsetX || 0;
    let oy = layer.offsetY || 0;

    // offsetX = visibleLeft  - (rawW - visW) / 2
    // Because: cx = ox + rawW/2,  visibleLeft = cx - visW/2
    //   → ox = visibleLeft - rawW/2 + visW/2 = visibleLeft + (visW - rawW)/2
    switch (axis) {
        case 'left'     : ox = (visW - rawW) / 2;               break;
        case 'center-h' : ox = (dw - rawW) / 2;                 break;
        case 'right'    : ox = dw - visW + (visW - rawW) / 2;   break;
        case 'top'      : oy = (visH - rawH) / 2;               break;
        case 'center-v' : oy = (dh - rawH) / 2;                 break;
        case 'bottom'   : oy = dh - visH + (visH - rawH) / 2;   break;
    }

    layerStore.setLayerTransform(layer.id, { offsetX: ox, offsetY: oy });
    _commit(layerStore.getLayerById(layer.id), before);
    showStatus(`Aligned: ${axis}`);
}

// ─── Fit / Fill ───────────────────────────────────────────────────────────────

/**
 * Scale the active layer to fit inside OR fill the document, then center it.
 * @param {'fit'|'fill'} mode
 */
export function fitFillLayer(mode) {
    const layer = layerStore.getActiveLayer();
    if (!layer || !layer.content.width) { showStatus('No active layer to scale.'); return; }

    const doc    = appDocument;
    const dw     = doc.width;
    const dh     = doc.height;
    const lw     = layer.content.width;
    const lh     = layer.content.height;
    const before = _snapshot(layer);

    const ratioW = dw / lw;
    const ratioH = dh / lh;
    const scale  = mode === 'fit'
        ? Math.min(ratioW, ratioH)   // fit entirely inside
        : Math.max(ratioW, ratioH);  // fill and cover

    // Preserve flip direction
    const newSX  = Math.sign(layer.scaleX ?? 1) * scale || scale;
    const newSY  = Math.sign(layer.scaleY ?? 1) * scale || scale;

    // Center after scaling.
    // The renderer pivots around (offsetX + lw/2, offsetY + lh/2) then scales.
    // Visible centre must land at (dw/2, dh/2), so:
    //   offsetX + lw/2 = dw/2  →  offsetX = (dw - lw) / 2
    // The scale is applied around that pivot — centering is independent of scale.
    const newOX  = (dw - lw) / 2;
    const newOY  = (dh - lh) / 2;

    layerStore.setLayerTransform(layer.id, {
        scaleX  : newSX,
        scaleY  : newSY,
        offsetX : newOX,
        offsetY : newOY,
    });
    _commit(layerStore.getLayerById(layer.id), before);
    showStatus(`Layer scaled to ${mode} document.`);
}

// ─── Reset transform ──────────────────────────────────────────────────────────

export function resetLayerTransform() {
    const layer = layerStore.getActiveLayer();
    if (!layer) { showStatus('No active layer.'); return; }
    const before = _snapshot(layer);
    layerStore.setLayerTransform(layer.id, {
        offsetX: 0, offsetY: 0,
        scaleX: 1,  scaleY: 1,
        rotation: 0, flipH: false, flipV: false,
    });
    _commit(layerStore.getLayerById(layer.id), before);
    showStatus('Transform reset.');
}
