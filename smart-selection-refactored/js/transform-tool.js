/**
 * transform-tool.js — Interactive Free Transform.
 *
 * Fixes applied:
 *   - Cursor set on selectionCanvas (it sits on top, intercepts all mouse events)
 *   - Rotation cursor zone: hovering near a corner OUTSIDE the box → rotate cursor
 *   - Proportional lock reads state.transformProportional (checkbox) OR Shift key
 *   - Handle hit radius 14px (easy to grab), visual size 9px squares
 *   - Drag cursor: 'grabbing' for rotate/body-move, resize cursor for scale handles
 */

import { layerStore }     from './layers.js';
import { historyManager } from './history.js';
import { requestRender }  from './renderer.js';
import { updateUndoRedoBtns, showStatus } from './ui.js';
import * as state         from './state.js';

// ─── Module state ─────────────────────────────────────────────────────────────
let _active         = false;
let _dragging       = false;
let _handle         = null;
let _startMouse     = null;
let _startState     = null;
let _live           = null;
let _snapOnActivate = null;

// ─── Canvas reference helper ──────────────────────────────────────────────────
// selectionCanvas sits on TOP — all cursor changes must go there
function _cvs() { return document.getElementById('selectionCanvas'); }
function _setCursor(c) { const cv = _cvs(); if (cv) cv.style.cursor = c; }

// ─── Helpers ──────────────────────────────────────────────────────────────────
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

/** Rotate a vector (x,y) by angle defined by cos/sin */
function _rot(x, y, cos, sin) {
    return { x: x * cos - y * sin, y: x * sin + y * cos };
}

// ─── Handle geometry ──────────────────────────────────────────────────────────
export function getTransformHandles() {
    const layer = layerStore.getActiveLayer();
    if (!layer || !layer.content || !layer.content.width) return null;

    const lw  = layer.content.width;
    const lh  = layer.content.height;
    const ox  = layer.offsetX  || 0;
    const oy  = layer.offsetY  || 0;
    const sx  = (layer.scaleX  ?? 1) * (layer.flipH ? -1 : 1);
    const sy  = (layer.scaleY  ?? 1) * (layer.flipV ? -1 : 1);
    const rot = ((layer.rotation || 0) * Math.PI) / 180;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const cx  = ox + lw / 2;
    const cy  = oy + lh / 2;
    const hw  = lw / 2 * Math.abs(sx);
    const hh  = lh / 2 * Math.abs(sy);

    const localPts = {
        tl: { x: -hw, y: -hh }, tc: { x: 0,   y: -hh }, tr: { x:  hw, y: -hh },
        ml: { x: -hw, y:   0 },                           mr: { x:  hw, y:   0 },
        bl: { x: -hw, y:  hh }, bc: { x: 0,   y:  hh }, br: { x:  hw, y:  hh },
    };

    const out = {};
    for (const [k, p] of Object.entries(localPts)) {
        const r = _rot(p.x, p.y, cos, sin);
        out[k]  = { x: cx + r.x, y: cy + r.y };
    }

    // Rotation handle: 32px above tc in local space
    const rotLocal = _rot(0, -hh - 32, cos, sin);
    out.rot = { x: cx + rotLocal.x, y: cy + rotLocal.y };

    out._cx = cx; out._cy = cy;
    out._hw = hw; out._hh = hh;
    out._rot = rot;
    return out;
}

// ─── Hit test ─────────────────────────────────────────────────────────────────
const HIT_R       = 14;  // scale/edge handle hit radius (px)
const ROT_INNER   = 10;  // inner dead zone near corner (inside = scale, not rotate)
const ROT_OUTER   = 28;  // outer ring where hovering corner zone → rotate cursor

/**
 * Returns: 'tl'|'tc'|'tr'|'ml'|'mr'|'bl'|'bc'|'br' for scale handles,
 *          'rot-tl'|'rot-tr'|'rot-bl'|'rot-br' for rotation zones near corners,
 *          'rot' for the explicit rotation handle,
 *          'body' if inside the bounding box, null if outside everything.
 */
export function hitTestHandles(pt) {
    const handles = getTransformHandles();
    if (!handles) return null;

    // 1. Explicit rotation handle (circle above tc)
    const rdx = pt.x - handles.rot.x, rdy = pt.y - handles.rot.y;
    if (rdx*rdx + rdy*rdy <= HIT_R * HIT_R) return 'rot';

    // 2. Scale / edge handles
    for (const key of ['tl','tc','tr','ml','mr','bl','bc','br']) {
        const h = handles[key];
        const dx = pt.x - h.x, dy = pt.y - h.y;
        if (dx*dx + dy*dy <= HIT_R * HIT_R) return key;
    }

    // 3. Rotation zone near corners: point is in outer ring around a corner
    for (const key of ['tl','tr','bl','br']) {
        const h = handles[key];
        const dx = pt.x - h.x, dy = pt.y - h.y;
        const d2 = dx*dx + dy*dy;
        if (d2 > ROT_INNER * ROT_INNER && d2 <= ROT_OUTER * ROT_OUTER) return 'rot-' + key;
    }

    // 4. Inside bounding box → body move
    const layer = layerStore.getActiveLayer();
    if (layer) {
        const lw  = layer.content.width, lh = layer.content.height;
        const rot = ((layer.rotation || 0) * Math.PI) / 180;
        const cosI = Math.cos(-rot), sinI = Math.sin(-rot);
        const cx  = (layer.offsetX || 0) + lw / 2;
        const cy  = (layer.offsetY || 0) + lh / 2;
        const hw  = lw / 2 * Math.abs(layer.scaleX ?? 1);
        const hh  = lh / 2 * Math.abs(layer.scaleY ?? 1);
        const local = _rot(pt.x - cx, pt.y - cy, cosI, sinI);
        if (Math.abs(local.x) <= hw && Math.abs(local.y) <= hh) return 'body';
    }

    return null;
}

// ─── Cursor mapping ───────────────────────────────────────────────────────────
// Rotation-aware resize cursors: base angle + layer rotation
const CORNER_ANGLES = { tl: 315, tr: 45, bl: 225, br: 135 };
const EDGE_ANGLES   = { tc: 0, bc: 180, ml: 270, mr: 90 };

function _resizeCursor(handle, rotDeg) {
    const base = CORNER_ANGLES[handle] ?? EDGE_ANGLES[handle] ?? 0;
    const a    = ((base + rotDeg) % 360 + 360) % 360;
    if (a < 22.5  || a >= 337.5) return 'n-resize';
    if (a < 67.5)                return 'ne-resize';
    if (a < 112.5)               return 'e-resize';
    if (a < 157.5)               return 'se-resize';
    if (a < 202.5)               return 's-resize';
    if (a < 247.5)               return 'sw-resize';
    if (a < 292.5)               return 'w-resize';
    return 'nw-resize';
}

export function getCursorForHandle(handle, rotDeg = 0) {
    if (!handle || handle === 'body') return 'move';
    if (handle === 'rot' || handle.startsWith('rot-')) return 'crosshair';
    return _resizeCursor(handle, rotDeg);
}

// ─── Tool lifecycle ───────────────────────────────────────────────────────────
export function transformTool_activate() {
    _active = true;
    const layer = layerStore.getActiveLayer();
    if (layer) _snapOnActivate = _snapshot(layer);
    _setCursor('default');
}

export function transformTool_deactivate() {
    _active = false; _dragging = false;
    _handle = null; _live = null;
    _startState = null; _snapOnActivate = null;
    _setCursor('default');
}

export function isTransformActive() { return _active; }

// ─── Cancel ───────────────────────────────────────────────────────────────────
export function transformTool_cancel() {
    if (!_active || !_snapOnActivate) return;
    const layer = layerStore.getActiveLayer();
    if (layer) { layerStore.setLayerTransform(layer.id, _snapOnActivate); requestRender(); }
    _dragging = false; _handle = null; _live = null;
    _setCursor('default');
    showStatus('Transform cancelled.');
}

// ─── Commit ───────────────────────────────────────────────────────────────────
export function transformTool_commit() {
    if (!_active) return;
    const layer = layerStore.getActiveLayer();
    if (!layer || !_snapOnActivate) return;
    const after   = _snapshot(layer);
    const changed = Object.keys(after).some(k => after[k] !== _snapOnActivate[k]);
    if (changed) {
        historyManager.push({
            kind: 'layerTransform', layerId: layer.id,
            before: { ..._snapOnActivate }, after,
            toolBefore: 'transform', toolAfter: 'transform',
        });
        updateUndoRedoBtns();
    }
    _snapOnActivate = { ...after };
    _live = null;
    showStatus('Transform applied.');
}

// ─── Flip ─────────────────────────────────────────────────────────────────────
function _doFlip(prop) {
    const layer = layerStore.getActiveLayer();
    if (!layer) return;
    const before = _snapshot(layer);
    layerStore.setLayerTransform(layer.id, { [prop]: !layer[prop] });
    historyManager.push({
        kind: 'layerTransform', layerId: layer.id,
        before, after: _snapshot(layerStore.getActiveLayer()),
        toolBefore: 'transform', toolAfter: 'transform',
    });
    requestRender(); updateUndoRedoBtns();
    _snapOnActivate = _snapshot(layerStore.getActiveLayer());
}
export function transformTool_flipH() { _doFlip('flipH'); }
export function transformTool_flipV() { _doFlip('flipV'); }

// ─── Mouse down ───────────────────────────────────────────────────────────────
export function transformTool_mousedown(pos, e) {
    if (!_active) return false;
    const layer = layerStore.getActiveLayer();
    if (!layer || !layer.content.width) return false;

    const handles = getTransformHandles();
    const rotDeg  = layer.rotation || 0;
    const hit     = hitTestHandles(pos);
    if (!hit) return false;

    _dragging   = true;
    _handle     = hit;
    _startMouse = { ...pos };
    _startState = _snapshot(layer);
    _live       = { ..._startState };

    // Set drag cursor immediately
    if (hit === 'body') {
        _setCursor('move');
    } else if (hit === 'rot' || hit.startsWith('rot-')) {
        _setCursor('grabbing');
        // Store rotation start angle
        const cx = _startState.offsetX + layer.content.width  / 2;
        const cy = _startState.offsetY + layer.content.height / 2;
        _startState._startAngle = Math.atan2(pos.y - cy, pos.x - cx);
        _startState._baseRot    = _startState.rotation;
    } else {
        _setCursor(getCursorForHandle(hit, rotDeg));
        // For corner rotation zones that slipped through as scale — shouldn't happen, but guard
    }

    return true;
}

// ─── Mouse move ───────────────────────────────────────────────────────────────
export function transformTool_mousemove(pos, e) {
    if (!_active) return false;
    const layer = layerStore.getActiveLayer();
    if (!layer || !layer.content.width) return false;

    if (!_dragging) {
        // Update hover cursor
        const hit    = hitTestHandles(pos);
        const rotDeg = layer.rotation || 0;
        _setCursor(hit ? getCursorForHandle(hit, rotDeg) : 'default');
        return false;
    }

    const lw = layer.content.width;
    const lh = layer.content.height;
    const dx = pos.x - _startMouse.x;
    const dy = pos.y - _startMouse.y;

    // ── Body move ──────────────────────────────────────────────────────────────
    if (_handle === 'body') {
        let ox = _startState.offsetX + dx;
        let oy = _startState.offsetY + dy;
        if (e.shiftKey) {
            if (Math.abs(dx) >= Math.abs(dy)) oy = _startState.offsetY;
            else                               ox = _startState.offsetX;
        }
        _live = { ..._startState, offsetX: ox, offsetY: oy };

    // ── Rotate (explicit handle or corner zone) ────────────────────────────────
    } else if (_handle === 'rot' || _handle.startsWith('rot-')) {
        const cx  = _startState.offsetX + lw / 2;
        const cy  = _startState.offsetY + lh / 2;
        const ang = Math.atan2(pos.y - cy, pos.x - cx);
        let deg   = _startState._baseRot + (ang - _startState._startAngle) * (180 / Math.PI);
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        _live = { ..._startState, rotation: deg };
        _setCursor('grabbing');

    // ── Scale ──────────────────────────────────────────────────────────────────
    } else {
        const rot      = (_startState.rotation * Math.PI) / 180;
        const cos      = Math.cos(-rot), sin = Math.sin(-rot);
        const localD   = _rot(dx, dy, cos, sin);

        const sx0 = Math.abs(_startState.scaleX);
        const sy0 = Math.abs(_startState.scaleY);
        const hw0 = lw / 2 * sx0;
        const hh0 = lh / 2 * sy0;

        let newHW = hw0, newHH = hh0;

        switch (_handle) {
            case 'tr': newHW = Math.max(4, hw0 + localD.x); newHH = Math.max(4, hh0 - localD.y); break;
            case 'tl': newHW = Math.max(4, hw0 - localD.x); newHH = Math.max(4, hh0 - localD.y); break;
            case 'br': newHW = Math.max(4, hw0 + localD.x); newHH = Math.max(4, hh0 + localD.y); break;
            case 'bl': newHW = Math.max(4, hw0 - localD.x); newHH = Math.max(4, hh0 + localD.y); break;
            case 'tc': newHH = Math.max(4, hh0 - localD.y); break;
            case 'bc': newHH = Math.max(4, hh0 + localD.y); break;
            case 'ml': newHW = Math.max(4, hw0 - localD.x); break;
            case 'mr': newHW = Math.max(4, hw0 + localD.x); break;
        }

        // Proportional: checkbox OR Shift key
        const prop = state.transformProportional || e.shiftKey;
        if (prop) {
            const ratio = lh / lw;   // original aspect ratio
            const isH   = ['tc','bc'].includes(_handle);
            const isV   = ['ml','mr'].includes(_handle);
            if (isH)       { newHW = newHH / ratio; }
            else if (isV)  { newHH = newHW * ratio; }
            else {
                // Corner: drive from the axis with larger relative change
                const rw = newHW / hw0, rh = newHH / hh0;
                const r  = (rw + rh) / 2;
                newHW = hw0 * r; newHH = hh0 * r;
            }
        }

        const signX = (_startState.flipH ? -1 : 1) * Math.sign(_startState.scaleX || 1);
        const signY = (_startState.flipV ? -1 : 1) * Math.sign(_startState.scaleY || 1);
        const newSX = (newHW / (lw / 2)) * signX;
        const newSY = (newHH / (lh / 2)) * signY;

        // Keep the opposite handle fixed by adjusting offset
        const dw   = newHW - hw0;
        const dh   = newHH - hh0;
        const cos2 = Math.cos(rot), sin2 = Math.sin(rot);
        let newOX  = _startState.offsetX;
        let newOY  = _startState.offsetY;

        switch (_handle) {
            case 'tr': { const r = _rot(-dw,  dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'tl': { const r = _rot( dw,  dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'br': { const r = _rot(-dw, -dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'bl': { const r = _rot( dw, -dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'tc': { const r = _rot(  0,  dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'bc': { const r = _rot(  0, -dh, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'ml': { const r = _rot( dw,   0, cos2, sin2); newOX += r.x; newOY += r.y; break; }
            case 'mr': { const r = _rot(-dw,   0, cos2, sin2); newOX += r.x; newOY += r.y; break; }
        }

        _live = { ..._startState, scaleX: newSX, scaleY: newSY, offsetX: newOX, offsetY: newOY };
    }

    layerStore.setLayerTransform(layer.id, _live);
    requestRender();
    return true;
}

// ─── Mouse up ─────────────────────────────────────────────────────────────────
export function transformTool_mouseup(pos, e) {
    if (!_dragging) return false;
    _dragging = false;
    // Update activation snapshot so Escape cancels to before this drag
    const layer = layerStore.getActiveLayer();
    if (layer) {
        _snapOnActivate = _snapshot(layer);
        // Restore hover cursor
        const hit    = hitTestHandles(pos);
        const rotDeg = layer.rotation || 0;
        _setCursor(hit ? getCursorForHandle(hit, rotDeg) : 'default');
    }
    _live = null;
    return true;
}

export function isDragging() { return _dragging; }
