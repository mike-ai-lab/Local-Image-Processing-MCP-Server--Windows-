/**
 * crop-tool.js — Clean Photoshop-style crop tool rewrite.
 *
 * Architecture:
 *  - Visual overlay drawn on a dedicated canvas that sits over the workspace,
 *    sized to cover the full extended interaction zone.
 *  - ALL pointer events captured on a transparent interaction div
 *    (#cropHitZone) that covers the same extended area — so handles outside
 *    the document boundary are fully interactive.
 *  - Hit testing and crop rect state are always in document-pixel space,
 *    consistent with how the rest of the app works.
 *  - Zoom/pan are accounted for via docToScreen() helpers so handles are
 *    always visually correct regardless of zoom level.
 */

import * as state        from './state.js';
import { layerStore }    from './layers.js';
import { appDocument }   from './document.js';
import { historyManager, _cloneContent } from './history.js';
import { requestRender } from './renderer.js';
import { updateUndoRedoBtns, showStatus } from './ui.js';

// ── Callbacks injected by app.js to avoid circular imports ───────────────────
let _zoomFitCb      = null;
let _getZoomPanCb   = null;   // () => { zoom, panX, panY, containerRect, workspaceRect }

export function setCropZoomFitCallback(fn)    { _zoomFitCb    = fn; }
export function setCropZoomPanCallback(fn)    { _getZoomPanCb = fn; }

// ── Module state ──────────────────────────────────────────────────────────────
let _active   = false;
let _overlayCanvas = null;
let _hitZone       = null;   // transparent div for pointer capture
let _rafId         = null;

// Crop rect in document pixels (can extend outside 0..docW / 0..docH)
let _cx = 0, _cy = 0, _cw = 0, _ch = 0;
let _origW = 0, _origH = 0;

// Drag state
let _dragging   = false;
let _handle     = null;   // 'tl'|'tc'|'tr'|'ml'|'mr'|'bl'|'bc'|'br'|'move'|'new'
let _dragStartDoc = { x: 0, y: 0 };
let _dragSnap     = null;  // { cx, cy, cw, ch } at drag start

// Options
let _proportional = false;
let _wInput = null, _hInput = null;

// ── Public: init (called once at startup) ─────────────────────────────────────
export function initCropTool() {
    _wInput = document.getElementById('cropW');
    _hInput = document.getElementById('cropH');

    document.getElementById('cropLockBtn')?.addEventListener('click', (e) => {
        _proportional = !_proportional;
        e.currentTarget.classList.toggle('active', _proportional);
    });

    document.getElementById('cropSwapBtn')?.addEventListener('click', () => {
        const w = _cw, h = _ch;
        _cw = h; _ch = w;
        _syncInputs();
    });

    _wInput?.addEventListener('change', () => {
        const v = Math.max(1, parseInt(_wInput.value, 10) || _cw);
        _cw = v; _syncInputs();
    });
    _hInput?.addEventListener('change', () => {
        const v = Math.max(1, parseInt(_hInput.value, 10) || _ch);
        _ch = v; _syncInputs();
    });
}

// ── Public: activate / deactivate ─────────────────────────────────────────────
export function activateCrop() {
    if (_active) return;
    _active = true;
    _origW = state.canvasWidth;
    _origH = state.canvasHeight;
    _cx = 0; _cy = 0; _cw = _origW; _ch = _origH;

    _buildOverlay();
    _syncInputs();
    _startDraw();
    document.body.classList.add('tool-crop');
}

export function deactivateCrop(apply = true) {
    if (!_active) return;
    _active = false;
    _stopDraw();
    _destroyOverlay();
    document.body.classList.remove('tool-crop');
    if (apply) _doApply();
}

export function isCropActive() { return _active; }

// ── Coordinate helpers ────────────────────────────────────────────────────────
// Convert document-pixel coords → screen pixels relative to canvasWorkspace.
// We need zoom + pan from app.js since canvas.js owns them.
function _docToWorkspace(dx, dy) {
    const imgCanvas = document.getElementById('imageCanvas');
    if (!imgCanvas) return { x: dx, y: dy };
    // The imageCanvas sits at (0,0) inside canvasWorkspace.
    // canvasWorkspace is scaled by zoom around its own 50% 50% centre.
    // Since we're drawing ON canvasWorkspace in canvas-workspace local coords,
    // we just need to map doc-px → imageCanvas CSS pixels.
    const rect = imgCanvas.getBoundingClientRect();
    const wsRect = imgCanvas.parentElement.getBoundingClientRect();
    const scaleX = rect.width  / imgCanvas.width;
    const scaleY = rect.height / imgCanvas.height;
    return {
        x: (wsRect.left - rect.left) / scaleX * -1 + dx * (rect.width / imgCanvas.width) + (wsRect.left - rect.left) / scaleX,
        y: (wsRect.top  - rect.top ) / scaleY * -1 + dy * (rect.height / imgCanvas.height) + (wsRect.top  - rect.top ) / scaleY,
    };
}

// Convert a client-space mouse position → document pixel coords.
// This matches clientToCanvas() in canvas.js exactly.
function _clientToDoc(clientX, clientY) {
    const imgCanvas = document.getElementById('imageCanvas');
    if (!imgCanvas) return { x: 0, y: 0 };
    const rect = imgCanvas.getBoundingClientRect();
    return {
        x: (clientX - rect.left) * (imgCanvas.width  / rect.width),
        y: (clientY - rect.top ) * (imgCanvas.height / rect.height),
    };
}

// ── Overlay: visual canvas + transparent hit zone ─────────────────────────────
// How it works:
//   The overlay canvas is appended to `.canvas-container` (not canvasWorkspace)
//   so it can cover the full visible area including outside the doc.
//   It's drawn in screen pixels. We redraw every frame using getBoundingClientRect
//   of imageCanvas to map doc-coords → screen pixels correctly at any zoom.
//
//   The hit zone is a transparent div, also on canvas-container, that captures
//   all pointer events so handles outside the doc are clickable.

const _ZONE_PAD = 80; // px of extra interactive area around the workspace

function _buildOverlay() {
    const container = document.querySelector('.canvas-container');
    if (!container) return;

    // Overlay canvas — drawn in container-local pixels
    const cv = document.createElement('canvas');
    cv.id = 'cropOverlayCanvas';
    cv.style.cssText = [
        'position:absolute',
        'inset:0',
        'pointer-events:none',
        'z-index:25',
        'width:100%',
        'height:100%',
    ].join(';');
    container.appendChild(cv);
    _overlayCanvas = cv;

    // Size canvas resolution to match container
    _resizeOverlay();

    // Hit zone — covers the full container area so handles outside doc are clickable
    const hz = document.createElement('div');
    hz.id = 'cropHitZone';
    hz.style.cssText = [
        'position:absolute',
        'inset:0',
        'z-index:24',
        'cursor:crosshair',
        'touch-action:none',
    ].join(';');
    container.appendChild(hz);
    _hitZone = hz;

    // Wire pointer events on the hit zone
    hz.addEventListener('mousedown',  _onMouseDown);
    hz.addEventListener('mousemove',  _onMouseMove);
    hz.addEventListener('mouseup',    _onMouseUp);
    hz.addEventListener('mouseleave', _onMouseLeave);
    window.addEventListener('mousemove', _onWindowMouseMove);
    window.addEventListener('mouseup',   _onWindowMouseUp);
}

function _resizeOverlay() {
    if (!_overlayCanvas) return;
    const container = document.querySelector('.canvas-container');
    if (!container) return;
    const r = container.getBoundingClientRect();
    _overlayCanvas.width  = Math.round(r.width);
    _overlayCanvas.height = Math.round(r.height);
}

function _destroyOverlay() {
    if (_overlayCanvas) { _overlayCanvas.remove(); _overlayCanvas = null; }
    if (_hitZone) {
        _hitZone.removeEventListener('mousedown',  _onMouseDown);
        _hitZone.removeEventListener('mousemove',  _onMouseMove);
        _hitZone.removeEventListener('mouseup',    _onMouseUp);
        _hitZone.removeEventListener('mouseleave', _onMouseLeave);
        _hitZone.remove();
        _hitZone = null;
    }
    window.removeEventListener('mousemove', _onWindowMouseMove);
    window.removeEventListener('mouseup',   _onWindowMouseUp);
}

// ── RAF draw loop ─────────────────────────────────────────────────────────────
function _startDraw() {
    const loop = () => {
        if (!_active) return;
        _resizeOverlay();
        _drawOverlay();
        _rafId = requestAnimationFrame(loop);
    };
    _rafId = requestAnimationFrame(loop);
}

function _stopDraw() {
    if (_rafId) { cancelAnimationFrame(_rafId); _rafId = null; }
}

// ── Map doc rect → container-local screen rect ────────────────────────────────
function _docRectToScreen(dx, dy, dw, dh) {
    const imgCanvas = document.getElementById('imageCanvas');
    const container = document.querySelector('.canvas-container');
    if (!imgCanvas || !container) return null;

    const imgRect = imgCanvas.getBoundingClientRect();
    const conRect = container.getBoundingClientRect();

    const scaleX = imgRect.width  / imgCanvas.width;
    const scaleY = imgRect.height / imgCanvas.height;

    const left   = imgRect.left - conRect.left;
    const top    = imgRect.top  - conRect.top;

    return {
        x:  left + dx * scaleX,
        y:  top  + dy * scaleY,
        w:  dw   * scaleX,
        h:  dh   * scaleY,
        scaleX,
        scaleY,
        imgLeft: left,
        imgTop:  top,
        imgW:    imgRect.width,
        imgH:    imgRect.height,
    };
}

// ── Draw ──────────────────────────────────────────────────────────────────────
function _drawOverlay() {
    if (!_overlayCanvas) return;
    const cv  = _overlayCanvas;
    const ctx = cv.getContext('2d');
    const W   = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);

    const sr = _docRectToScreen(_cx, _cy, _cw, _ch);
    if (!sr) return;

    const { x: sx, y: sy, w: sw, h: sh } = sr;
    const { imgLeft, imgTop, imgW, imgH } = sr;

    // ── Shade area outside crop ───────────────────────────────────────────
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.beginPath();
    // Shade the entire overlay minus the crop rect
    ctx.rect(0, 0, W, H);
    ctx.rect(sx, sy, sw, sh);
    ctx.fill('evenodd');

    // ── Doc boundary dashed outline (when crop expands beyond doc) ────────
    if (_cx < 0 || _cy < 0 || _cx + _cw > _origW || _cy + _ch > _origH) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth   = 1;
        ctx.strokeRect(imgLeft + 0.5, imgTop + 0.5, imgW - 1, imgH - 1);
        ctx.restore();
    }

    // ── Rule-of-thirds grid inside crop ──────────────────────────────────
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth   = 0.5;
    ctx.setLineDash([]);
    for (let i = 1; i < 3; i++) {
        const gx = sx + sw * i / 3;
        const gy = sy + sh * i / 3;
        ctx.beginPath();
        ctx.moveTo(gx, sy); ctx.lineTo(gx, sy + sh);
        ctx.moveTo(sx, gy); ctx.lineTo(sx + sw, gy);
        ctx.stroke();
    }
    ctx.restore();

    // ── Crop border ───────────────────────────────────────────────────────
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([]);
    ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);

    // ── Corner L-brackets (Ps-style thick corner marks) ──────────────────
    const BL = Math.min(20, sw * 0.25, sh * 0.25); // bracket length
    const BT = 3;                                    // bracket thickness
    ctx.fillStyle = '#ffffff';
    const corners = [
        [sx,      sy,      BL,  BT,  BT,  BL ],  // tl
        [sx+sw-BL,sy,      BL,  BT,  -BT, BL ],  // tr
        [sx,      sy+sh-BL,BL,  -BT, BT,  -BL],  // bl
        [sx+sw-BL,sy+sh-BL,BL,  -BT, -BT, -BL],  // br
    ];
    for (const [bx, by, hw, ht, vw, vh] of corners) {
        ctx.fillRect(bx,        by,         hw,  ht); // horizontal bar
        ctx.fillRect(bx,        by,         vw,  vh); // vertical bar
    }

    // ── Edge mid handles ──────────────────────────────────────────────────
    const MHS = 4; // half-size of mid handle
    const midHandles = [
        { x: sx + sw / 2, y: sy       },  // tc
        { x: sx + sw / 2, y: sy + sh  },  // bc
        { x: sx,          y: sy + sh / 2 },// ml
        { x: sx + sw,     y: sy + sh / 2 },// mr
    ];
    for (const { x: hx, y: hy } of midHandles) {
        ctx.fillStyle   = '#ffffff';
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.lineWidth   = 1;
        ctx.fillRect  (hx - MHS, hy - MHS, MHS * 2, MHS * 2);
        ctx.strokeRect(hx - MHS, hy - MHS, MHS * 2, MHS * 2);
    }
}

// ── Handle geometry in screen space ──────────────────────────────────────────
const _HIT_PX = 12; // hit radius in screen pixels

function _screenHandles() {
    const sr = _docRectToScreen(_cx, _cy, _cw, _ch);
    if (!sr) return [];
    const { x: sx, y: sy, w: sw, h: sh } = sr;
    const mx = sx + sw / 2, my = sy + sh / 2;
    return [
        { id: 'tl', x: sx,  y: sy  }, { id: 'tc', x: mx,  y: sy  }, { id: 'tr', x: sx+sw, y: sy  },
        { id: 'ml', x: sx,  y: my  },                                 { id: 'mr', x: sx+sw, y: my  },
        { id: 'bl', x: sx,  y: sy+sh}, { id: 'bc', x: mx,  y: sy+sh}, { id: 'br', x: sx+sw, y: sy+sh},
    ];
}

function _hitHandleScreen(sx, sy) {
    const container = document.querySelector('.canvas-container');
    if (!container) return null;
    const cr = container.getBoundingClientRect();
    const lx = sx - cr.left, ly = sy - cr.top;
    for (const h of _screenHandles()) {
        if (Math.abs(lx - h.x) <= _HIT_PX && Math.abs(ly - h.y) <= _HIT_PX) return h.id;
    }
    return null;
}

function _insideCropScreen(sx, sy) {
    const sr = _docRectToScreen(_cx, _cy, _cw, _ch);
    if (!sr) return false;
    const container = document.querySelector('.canvas-container');
    if (!container) return false;
    const cr = container.getBoundingClientRect();
    const lx = sx - cr.left, ly = sy - cr.top;
    return lx > sr.x && lx < sr.x + sr.w && ly > sr.y && ly < sr.y + sr.h;
}

// ── Cursor map ────────────────────────────────────────────────────────────────
const _CURSORS = {
    tl: 'nwse-resize', tr: 'nesw-resize', bl: 'nesw-resize', br: 'nwse-resize',
    tc: 'ns-resize',   bc: 'ns-resize',   ml: 'ew-resize',   mr: 'ew-resize',
};

function _getCursor(clientX, clientY) {
    const h = _hitHandleScreen(clientX, clientY);
    if (h) return _CURSORS[h] || 'crosshair';
    if (_insideCropScreen(clientX, clientY)) return 'move';
    return 'crosshair';
}

// ── Pointer event handlers ────────────────────────────────────────────────────
function _onMouseDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const pos = _clientToDoc(e.clientX, e.clientY);
    _dragStartDoc = pos;
    _dragSnap = { cx: _cx, cy: _cy, cw: _cw, ch: _ch };

    const h = _hitHandleScreen(e.clientX, e.clientY);
    if (h) {
        _handle = h;
    } else if (_insideCropScreen(e.clientX, e.clientY)) {
        _handle = 'move';
    } else {
        // Start drawing a new crop rect from this point
        _cx = pos.x; _cy = pos.y; _cw = 0; _ch = 0;
        _dragSnap = { cx: pos.x, cy: pos.y, cw: 0, ch: 0 };
        _handle = 'br';
        _dragStartDoc = pos;
    }
    _dragging = true;
}

function _onMouseMove(e) {
    if (!_dragging) {
        if (_hitZone) _hitZone.style.cursor = _getCursor(e.clientX, e.clientY);
        return;
    }
    _updateDrag(e.clientX, e.clientY);
}

function _onMouseUp(e) {
    if (!_dragging) return;
    _dragging = false;
    _handle   = null;
    // Ensure minimum size — if drag produced a tiny box, snap back to full doc
    if (_cw < 4 && _ch < 4) {
        _cx = 0; _cy = 0; _cw = _origW; _ch = _origH;
        _syncInputs();
    }
}

function _onMouseLeave(e) {
    if (!_dragging && _hitZone) _hitZone.style.cursor = 'crosshair';
}

// Window-level handlers keep drag working even if mouse leaves the hit zone
function _onWindowMouseMove(e) {
    if (!_dragging) return;
    _updateDrag(e.clientX, e.clientY);
}

function _onWindowMouseUp(e) {
    if (!_dragging) return;
    _dragging = false;
    _handle   = null;
    if (_cw < 4 && _ch < 4) {
        _cx = 0; _cy = 0; _cw = _origW; _ch = _origH;
        _syncInputs();
    }
}

function _updateDrag(clientX, clientY) {
    const pos = _clientToDoc(clientX, clientY);
    const dx  = pos.x - _dragStartDoc.x;
    const dy  = pos.y - _dragStartDoc.y;
    const s   = _dragSnap;

    if (_handle === 'move') {
        _cx = s.cx + dx;
        _cy = s.cy + dy;
    } else {
        _resizeHandle(_handle, dx, dy, s);
    }

    // Clamp minimum size
    _cw = Math.max(1, _cw);
    _ch = Math.max(1, _ch);
    _syncInputs();

    // Update cursor
    if (_hitZone) _hitZone.style.cursor = _getCursor(clientX, clientY);
}

function _resizeHandle(handle, dx, dy, s) {
    let nx1 = s.cx, ny1 = s.cy, nx2 = s.cx + s.cw, ny2 = s.cy + s.ch;

    if (handle === 'tl' || handle === 'ml' || handle === 'bl') nx1 = s.cx + dx;
    if (handle === 'tr' || handle === 'mr' || handle === 'br') nx2 = s.cx + s.cw + dx;
    if (handle === 'tl' || handle === 'tc' || handle === 'tr') ny1 = s.cy + dy;
    if (handle === 'bl' || handle === 'bc' || handle === 'br') ny2 = s.cy + s.ch + dy;

    if (_proportional) {
        const aspect = _origW / _origH;
        const isCorner = handle === 'tl' || handle === 'tr' || handle === 'bl' || handle === 'br';
        if (isCorner) {
            const fw = Math.abs(nx2 - nx1);
            const fh = fw / aspect;
            if      (handle === 'br') { ny2 = ny1 + fh; }
            else if (handle === 'bl') { ny2 = ny1 + fh; }
            else if (handle === 'tr') { ny1 = ny2 - fh; }
            else if (handle === 'tl') { ny1 = ny2 - fh; }
        }
    }

    // Flip if dragged past opposite edge
    if (nx2 < nx1) { [nx1, nx2] = [nx2, nx1]; }
    if (ny2 < ny1) { [ny1, ny2] = [ny2, ny1]; }

    _cx = nx1; _cy = ny1; _cw = nx2 - nx1; _ch = ny2 - ny1;
}

// ── Sync W/H inputs ───────────────────────────────────────────────────────────
function _syncInputs() {
    if (_wInput) _wInput.value = Math.round(_cw);
    if (_hInput) _hInput.value = Math.round(_ch);
}

// ── Apply ──────────────────────────────────────────────────────────────────────
function _doApply() {
    const newX = Math.round(_cx);
    const newY = Math.round(_cy);
    const newW = Math.max(1, Math.round(_cw));
    const newH = Math.max(1, Math.round(_ch));
    const oldW = _origW, oldH = _origH;

    // No-op: crop box exactly matches the original document
    if (newX === 0 && newY === 0 && newW === oldW && newH === oldH) return;

    const allLayers = layerStore.getAllLayers();

    const before = allLayers.map(l => ({
        id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
        blendMode: l.blendMode, locked: l.locked,
        content: _cloneContent(l.content),
        offsetX: l.offsetX || 0, offsetY: l.offsetY || 0,
    }));

    // Remap each layer into new canvas space
    allLayers.forEach(layer => {
        if (!layer.content?.imageData) return;
        const lw = layer.content.width, lh = layer.content.height;
        const ox = layer.offsetX || 0, oy = layer.offsetY || 0;

        const tc    = document.createElement('canvas');
        tc.width    = newW; tc.height = newH;
        const tctx  = tc.getContext('2d');

        const tmp   = document.createElement('canvas');
        tmp.width   = lw; tmp.height = lh;
        tmp.getContext('2d').putImageData(layer.content.imageData, 0, 0);

        // Shift layer so it aligns with new origin
        tctx.drawImage(tmp, ox - newX, oy - newY);

        layer.content.imageData = tctx.getImageData(0, 0, newW, newH);
        layer.content.width     = newW;
        layer.content.height    = newH;
        layer.offsetX = 0;
        layer.offsetY = 0;
    });

    // Resize document canvases
    const imgCanvas    = document.getElementById('imageCanvas');
    const selectCanvas = document.getElementById('selectionCanvas');
    if (imgCanvas)    { imgCanvas.width    = newW; imgCanvas.height    = newH; }
    if (selectCanvas) { selectCanvas.width = newW; selectCanvas.height = newH; }

    appDocument.setDimensions(newW, newH);
    state.setCanvasDimensions(newW, newH);
    state.setGlobalSelectionMask(new Uint8Array(newW * newH));

    const after = layerStore.getAllLayers().map(l => ({
        id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
        blendMode: l.blendMode, locked: l.locked,
        content: _cloneContent(l.content),
        offsetX: l.offsetX || 0, offsetY: l.offsetY || 0,
    }));

    historyManager.push({
        kind:   'crop',
        before: { layers: before, w: oldW, h: oldH },
        after:  { layers: after,  w: newW, h: newH },
    });

    requestRender();
    updateUndoRedoBtns();
    showStatus(`Canvas cropped: ${newW}×${newH}px`);

    if (_zoomFitCb) setTimeout(_zoomFitCb, 50);
}

// ── Legacy exports kept for app.js compatibility ──────────────────────────────
// app.js routes mousedown/move/up on imageCanvas to these — they're now no-ops
// since we handle events on the hit zone directly.
export function cropTool_mousedown() {}
export function cropTool_mousemove() {}
export function cropTool_mouseup()   {}
export function cropTool_getCursor() { return 'crosshair'; }
