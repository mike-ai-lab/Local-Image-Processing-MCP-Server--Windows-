/**
 * move-tool.js — Layer Move Tool
 *
 * Handles mouse drag to reposition the active layer on the canvas.
 *
 * Behaviours:
 *   Plain drag         → free move (offsetX/offsetY updated live)
 *   Shift+drag         → constrain to horizontal OR vertical axis
 *   Ctrl+drag          → duplicate active layer first, then move the copy
 *
 * All moves are pushed to historyManager as 'layerMoved' commands (undo/redo).
 * During an active drag the offset is updated live via layerStore.setLayerOffset()
 * and requestRender() so the canvas tracks the cursor in real time.
 * The history entry is only pushed on mouseup (not on every mousemove).
 */

import { layerStore }    from './layers.js';
import { historyManager, _cloneContent } from './history.js';
import { requestRender } from './renderer.js';
import { updateUndoRedoBtns, showStatus, showPixelStats } from './ui.js';
import * as state from './state.js';

// ─── Drag state ───────────────────────────────────────────────────────────────
let _dragging      = false;
let _dragLayerId   = null;   // ID of the layer being moved (may be a new duplicate)
let _startCanvasX  = 0;
let _startCanvasY  = 0;
let _originOffsetX = 0;      // offset at drag start
let _originOffsetY = 0;
let _axisLocked    = null;   // null | 'x' | 'y'  (Shift-constrain)

// ─── Public API ───────────────────────────────────────────────────────────────

export function moveTool_mousedown(canvasPos, e) {
    const layer = layerStore.getActiveLayer();
    if (!layer || layer.locked) {
        showStatus('No active layer to move (or it is locked).');
        return;
    }

    _startCanvasX  = canvasPos.x;
    _startCanvasY  = canvasPos.y;
    _originOffsetX = layer.offsetX || 0;
    _originOffsetY = layer.offsetY || 0;
    _axisLocked    = null;
    _dragging      = true;

    if (e.ctrlKey || e.metaKey) {
        // ── Ctrl+drag: duplicate the layer first, move the copy ──────────────
        const dup = layerStore.duplicateLayer(layer.id);
        if (!dup) { _dragging = false; return; }

        // Push a layerCreated entry so Ctrl+Z removes the duplicate
        historyManager.push({
            kind     : 'layerCreated',
            snapshot : {
                id        : dup.id,
                name      : dup.name,
                visible   : dup.visible,
                opacity   : dup.opacity,
                blendMode : dup.blendMode,
                locked    : dup.locked,
                offsetX   : dup.offsetX || 0,
                offsetY   : dup.offsetY || 0,
                content   : _cloneContent(dup.content),
            },
            toolBefore : 'move',
            toolAfter  : 'move',
        });

        _dragLayerId   = dup.id;
        // Read origin from the duplicate (which now has the same offset as
        // the source — no visual jump on drag start)
        _originOffsetX = dup.offsetX || 0;
        _originOffsetY = dup.offsetY || 0;
        showStatus(`Duplicated "${layer.name}" → moving copy.`);
    } else {
        _dragLayerId = layer.id;
    }

    requestRender();
}

export function moveTool_mousemove(canvasPos, e) {
    if (!_dragging || !_dragLayerId) return;

    let dx = canvasPos.x - _startCanvasX;
    let dy = canvasPos.y - _startCanvasY;

    // Shift: lock to dominant axis after 4px threshold
    if (e.shiftKey) {
        if (_axisLocked === null && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
            _axisLocked = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        }
        if (_axisLocked === 'x') dy = 0;
        if (_axisLocked === 'y') dx = 0;
    } else {
        _axisLocked = null;   // Shift released mid-drag → free again
    }

    layerStore.setLayerOffset(
        _dragLayerId,
        _originOffsetX + dx,
        _originOffsetY + dy
    );
    requestRender();
}

export function moveTool_mouseup(canvasPos, e) {
    if (!_dragging || !_dragLayerId) return;
    _dragging = false;

    const layer = layerStore.getLayerById(_dragLayerId);
    if (!layer) return;

    const newOffX = layer.offsetX || 0;
    const newOffY = layer.offsetY || 0;

    // Only push history if position actually changed
    if (newOffX !== _originOffsetX || newOffY !== _originOffsetY) {
        historyManager.push({
            kind       : 'layerMoved',
            layerId    : _dragLayerId,
            beforeX    : _originOffsetX,
            beforeY    : _originOffsetY,
            afterX     : newOffX,
            afterY     : newOffY,
            toolBefore : 'move',
            toolAfter  : 'move',
        });
        updateUndoRedoBtns();
    }

    showPixelStats(`"${layer.name}" → offset (${newOffX}, ${newOffY})`);
    _dragLayerId = null;
}

export function moveTool_cancel() {
    // Called when tool is deactivated mid-drag
    if (_dragging && _dragLayerId) {
        layerStore.setLayerOffset(_dragLayerId, _originOffsetX, _originOffsetY);
        requestRender();
    }
    _dragging    = false;
    _dragLayerId = null;
}

export function isMoveDragging() { return _dragging; }
