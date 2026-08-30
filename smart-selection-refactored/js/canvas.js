/**
 * canvas.js — Canvas, image, zoom/pan, undo/redo, compare.
 */

import * as state from './state.js';
import { dom, showPixelStats, showStatus, updateUndoRedoBtns } from './ui.js';
import { rebuildContoursFromGlobalMask } from './selection.js';

// ─── Canvas contexts ──────────────────────────────────────────────────────────
let imgCtx    = null;
let selectCtx = null;

export function getImgCtx()    { return imgCtx; }
export function getSelectCtx() { return selectCtx; }

// ─── Compare state ────────────────────────────────────────────────────────────
let _originalImageData = null;
let _compareActive     = false;
let _cmpDragging       = false;
let _cmpRAF            = null;

export function getOriginalImageData()  { return _originalImageData; }
export function setOriginalImageData(d) { _originalImageData = d; }
export function isCompareActive()       { return _compareActive; }

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initCanvas() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    imgCtx    = imgCanvas.getContext('2d', { willReadFrequently: true });
    selectCtx = selectCanvas.getContext('2d');
}

// ─── View transform ───────────────────────────────────────────────────────────
function _applyTransform() {
    const ws = document.getElementById('canvasWorkspace');
    ws.style.transform       = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    ws.style.transformOrigin = '50% 50%';
    document.getElementById('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
}

export function clientToCanvas(clientX, clientY) {
    const imgCanvas = dom.imageCanvas();
    const rect = imgCanvas.getBoundingClientRect();
    return {
        x: Math.floor((clientX - rect.left) * (imgCanvas.width  / rect.width)),
        y: Math.floor((clientY - rect.top)  * (imgCanvas.height / rect.height))
    };
}

// ─── Zoom API ─────────────────────────────────────────────────────────────────
export function zoomTo(newZoom, originX, originY) {
    const container = document.querySelector('.canvas-container');
    const cr  = container.getBoundingClientRect();
    const ws  = document.getElementById('canvasWorkspace');
    const wr  = ws.getBoundingClientRect();
    const cx  = wr.left + wr.width  / 2 - cr.left;
    const cy  = wr.top  + wr.height / 2 - cr.top;
    const ox  = (originX !== undefined ? originX - cr.left : cr.width  / 2) - cx;
    const oy  = (originY !== undefined ? originY - cr.top  : cr.height / 2) - cy;
    const old = state.zoom;
    state.setZoom(newZoom);
    const s = state.zoom / old;
    state.setPan(state.panX + ox - ox * s, state.panY + oy - oy * s);
    _applyTransform();
}

export function zoomFit() {
    const container = document.querySelector('.canvas-container');
    const imgCanvas = dom.imageCanvas();
    const cr = container.getBoundingClientRect();
    state.setZoom(Math.min((cr.width - 40) / imgCanvas.width, (cr.height - 40) / imgCanvas.height, 1));
    state.setPan(0, 0);
    _applyTransform();
}

export function zoomReset() {
    state.setZoom(1); state.setPan(0, 0); _applyTransform();
}

// ─── Default demo scene ───────────────────────────────────────────────────────
export function renderDefaultScene() {
    const imgCanvas = dom.imageCanvas();
    imgCtx.fillStyle = '#2d3748'; imgCtx.fillRect(0, 0, imgCanvas.width, imgCanvas.height);
    imgCtx.fillStyle = '#e53e3e'; imgCtx.beginPath(); imgCtx.arc(250, 275, 90, 0, Math.PI * 2); imgCtx.fill();
    imgCtx.fillStyle = '#ecc94b'; imgCtx.fillRect(500, 180, 160, 200);
    imgCtx.fillStyle = '#38a169';
    imgCtx.beginPath(); imgCtx.moveTo(400, 100); imgCtx.lineTo(470, 220); imgCtx.lineTo(330, 220);
    imgCtx.closePath(); imgCtx.fill();
    imgCtx.fillStyle = '#a0aec0'; imgCtx.font = '16px sans-serif';
    imgCtx.fillText('Click any shape to select, or drag marquee when Marquee mode is selected.', 180, 50);
    resetSelectionOverlay();
}

// ─── Reset overlay ────────────────────────────────────────────────────────────
export function resetSelectionOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    if (state.globalSelectionMask && state.globalSelectionMask.some(v => v === 1)) state.snapshotForUndo();
    state.setGlobalSelectionMask(new Uint8Array(imgCanvas.width * imgCanvas.height));
    state.setActiveContours([]); state.setBoundaryPixels([]);
    selectCtx.clearRect(0, 0, selectCanvas.width, selectCanvas.height);
    showPixelStats('Selection cleared.');
}

// ─── Image undo snapshot ──────────────────────────────────────────────────────
export function snapshotImageForUndo() {
    const imgCanvas = dom.imageCanvas();
    state.snapshotImageForUndo(
        imgCtx.getImageData(0, 0, imgCanvas.width, imgCanvas.height),
        state.globalSelectionMask
    );
    updateUndoRedoBtns();
}

// ─── Undo / Redo ──────────────────────────────────────────────────────────────
export function undo() {
    if (state.imageUndoStack.length) {
        const snap = state.imageUndoStack.pop();
        const imgCanvas = dom.imageCanvas();
        state.imageRedoStack.push({
            imageData: imgCtx.getImageData(0, 0, imgCanvas.width, imgCanvas.height),
            mask: state.globalSelectionMask ? state.globalSelectionMask.slice() : null
        });
        imgCtx.putImageData(snap.imageData, 0, 0);
        if (snap.mask) state.setGlobalSelectionMask(snap.mask);
        rebuildContoursFromGlobalMask(); updateUndoRedoBtns();
        showStatus('Undo: restored image state.'); return;
    }
    if (!state.undoStack.length) return;
    state.redoStack.push(state.globalSelectionMask.slice());
    state.setGlobalSelectionMask(state.undoStack.pop());
    rebuildContoursFromGlobalMask(); updateUndoRedoBtns();
}

export function redo() {
    if (state.imageRedoStack.length) {
        const snap = state.imageRedoStack.pop();
        const imgCanvas = dom.imageCanvas();
        state.imageUndoStack.push({
            imageData: imgCtx.getImageData(0, 0, imgCanvas.width, imgCanvas.height),
            mask: state.globalSelectionMask ? state.globalSelectionMask.slice() : null
        });
        imgCtx.putImageData(snap.imageData, 0, 0);
        if (snap.mask) state.setGlobalSelectionMask(snap.mask);
        rebuildContoursFromGlobalMask(); updateUndoRedoBtns();
        showStatus('Redo: re-applied image state.'); return;
    }
    if (!state.redoStack.length) return;
    state.undoStack.push(state.globalSelectionMask.slice());
    state.setGlobalSelectionMask(state.redoStack.pop());
    rebuildContoursFromGlobalMask(); updateUndoRedoBtns();
}

// ─── Image loading ────────────────────────────────────────────────────────────
export function loadImageFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
            const imgCanvas    = dom.imageCanvas();
            const selectCanvas = document.getElementById('selectionCanvas');
            const ratio = Math.min(900 / img.width, 550 / img.height);
            const w = Math.round(img.width * ratio), h = Math.round(img.height * ratio);
            imgCanvas.width = selectCanvas.width  = w;
            imgCanvas.height = selectCanvas.height = h;
            state.setCanvasDimensions(w, h);
            imgCtx.drawImage(img, 0, 0, w, h);
            state.undoStack.length = state.redoStack.length = 0;
            state.imageUndoStack.length = state.imageRedoStack.length = 0;
            state.setGlobalSelectionMask(new Uint8Array(w * h));
            state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);
            selectCtx.clearRect(0, 0, w, h);
            _originalImageData = null;
            setCompareActive(false);
            const compareBtn = document.getElementById('compareBtn');
            if (compareBtn) { compareBtn.disabled = true; compareBtn.classList.remove('active-compare'); }
            updateUndoRedoBtns();
            showPixelStats(`Loaded image (${img.width}x${img.height}px -> ${w}x${h}px)`);
            setTimeout(zoomFit, 50);
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
}

// ─── Compare — draggable divider slider ───────────────────────────────────────
//
// A div shell (#compareShell) is injected over the canvasWorkspace at z-index 20.
// Inside it: an original-image canvas clipped to the left of the divider,
// a 2px bar, a circular drag handle, and two labels.
// Divider fraction (0..1) lives in state.compareDivider.
// All pointer events go on the shell — drag captured at window level.

export function setCompareActive(v) {
    _compareActive = v;
    if (v && _originalImageData) {
        _buildCompareUI();
    } else {
        _destroyCompareUI();
    }
}

function _buildCompareUI() {
    _destroyCompareUI();
    const ws = document.getElementById('canvasWorkspace');
    const imgCanvas = dom.imageCanvas();

    // Shell — covers workspace exactly, intercepts pointer events
    const shell = document.createElement('div');
    shell.id = 'compareShell';
    shell.style.cssText = [
        'position:absolute', 'inset:0', 'z-index:20',
        'overflow:hidden', 'user-select:none', 'cursor:ew-resize'
    ].join(';');

    // Original image canvas — logical size matches imageCanvas
    const origCvs = document.createElement('canvas');
    origCvs.id = 'cmpOrigCanvas';
    origCvs.width  = imgCanvas.width;
    origCvs.height = imgCanvas.height;
    origCvs._drawn = false;
    // Fill shell via CSS — the workspace transform handles zoom/pan scaling
    origCvs.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;';

    // Divider line
    const line = document.createElement('div');
    line.id = 'cmpLine';
    line.style.cssText = [
        'position:absolute', 'top:0', 'width:2px', 'height:100%',
        'background:rgba(255,255,255,0.95)',
        'box-shadow:0 0 0 1px rgba(0,0,0,0.35),0 0 14px rgba(0,0,0,0.5)',
        'transform:translateX(-50%)', 'pointer-events:none', 'will-change:left'
    ].join(';');

    // Drag handle — circular pill at midpoint of line
    const handle = document.createElement('div');
    handle.id = 'cmpHandle';
    handle.style.cssText = [
        'position:absolute', 'top:50%',
        'transform:translate(-50%,-50%)',
        'width:40px', 'height:40px', 'border-radius:50%',
        'background:#fff',
        'box-shadow:0 2px 14px rgba(0,0,0,0.45)',
        'display:flex', 'align-items:center', 'justify-content:center',
        'pointer-events:none',
        'transition:box-shadow .12s,transform .12s',
        'will-change:left'
    ].join(';');
    handle.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2.5" stroke-linecap="round"><path d="M9 4L5 12l4 8"/><path d="M15 4l4 8-4 8"/></svg>';

    // Labels
    const lblL = _makeLabel('Original', false);
    const lblR = _makeLabel('Result', true);
    lblR.style.left = 'auto';
    lblR.style.right = '10px';

    shell.append(origCvs, line, handle, lblL, lblR);
    ws.appendChild(shell);

    // All pointer events handled on the shell
    shell.addEventListener('mousedown', _onCmpDown);
    shell.addEventListener('mousemove', _onCmpHover);

    _renderDivider();
}

function _makeLabel(text, green) {
    const l = document.createElement('div');
    l.textContent = text;
    l.style.cssText = [
        'position:absolute', 'top:10px', 'left:10px',
        'background:rgba(0,0,0,0.65)',
        'color:' + (green ? '#7ec87e' : '#fff'),
        'font:bold 11px/1 sans-serif',
        'padding:4px 9px', 'border-radius:3px',
        'pointer-events:none', 'letter-spacing:.03em'
    ].join(';');
    return l;
}

function _onCmpDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    _cmpDragging = true;
    _setHandleActive(true);
    _moveDividerTo(e.clientX);
}

function _onCmpHover(e) {
    // Change cursor to default when far from the handle, ew-resize when near
    const shell = document.getElementById('compareShell');
    if (!shell || _cmpDragging) return;
    const r    = shell.getBoundingClientRect();
    const xPct = (e.clientX - r.left) / r.width;
    const near = Math.abs(xPct - state.compareDivider) < 0.07;
    shell.style.cursor = near ? 'ew-resize' : 'default';
}

// Capture globally so mouse leaving the shell mid-drag keeps working
window.addEventListener('mousemove', e => {
    if (!_cmpDragging) return;
    _moveDividerTo(e.clientX);
});

window.addEventListener('mouseup', () => {
    if (!_cmpDragging) return;
    _cmpDragging = false;
    _setHandleActive(false);
    // Restore cursor on shell
    const shell = document.getElementById('compareShell');
    if (shell) shell.style.cursor = 'ew-resize';
});

function _moveDividerTo(clientX) {
    const shell = document.getElementById('compareShell');
    if (!shell) return;
    const r    = shell.getBoundingClientRect();
    const frac = (clientX - r.left) / r.width;
    state.setCompareDivider(frac);
    if (!_cmpRAF) _cmpRAF = requestAnimationFrame(() => { _cmpRAF = null; _renderDivider(); });
}

function _setHandleActive(on) {
    const h = document.getElementById('cmpHandle');
    if (!h) return;
    h.style.boxShadow = on
        ? '0 2px 22px rgba(0,0,0,0.6),0 0 0 3px rgba(255,255,255,0.35)'
        : '0 2px 14px rgba(0,0,0,0.45)';
    h.style.transform = on
        ? 'translate(-50%,-50%) scale(1.12)'
        : 'translate(-50%,-50%)';
}

function _renderDivider() {
    if (!_compareActive || !_originalImageData) return;
    const imgCanvas = dom.imageCanvas();
    const W = imgCanvas.width, H = imgCanvas.height;
    const frac = state.compareDivider;
    const pct  = (frac * 100).toFixed(3) + '%';

    // Draw full original onto the overlay canvas (done once, or on first call)
    const origCvs = document.getElementById('cmpOrigCanvas');
    if (!origCvs) return;
    if (!origCvs._drawn) {
        const ctx = origCvs.getContext('2d');
        ctx.putImageData(_originalImageData, 0, 0);
        origCvs._drawn = true;
    }

    // CSS clip-path cuts the right side so the result canvas shows through underneath
    // inset(top right bottom left) — clip right portion = (1-frac)*100%
    const rightClip = (100 - frac * 100).toFixed(3) + '%';
    origCvs.style.clipPath = `inset(0 ${rightClip} 0 0)`;

    // Reposition line and handle
    const line   = document.getElementById('cmpLine');
    const handle = document.getElementById('cmpHandle');
    if (line)   line.style.left   = pct;
    if (handle) handle.style.left = pct;
}

function _destroyCompareUI() {
    const s = document.getElementById('compareShell');
    if (s) s.remove();
    _cmpDragging = false;
    if (_cmpRAF) { cancelAnimationFrame(_cmpRAF); _cmpRAF = null; }
}

// ─── Overlay rendering ────────────────────────────────────────────────────────
export function renderOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    const overlayStyle = dom.overlayStyle().value;
    const W = imgCanvas.width, H = imgCanvas.height;

    selectCtx.clearRect(0, 0, selectCanvas.width, selectCanvas.height);

    if (state.globalSelectionMask) {
        if (overlayStyle === 'mask') {
            const id = selectCtx.createImageData(W, H);
            const buf = id.data;
            for (let i = 0; i < state.globalSelectionMask.length; i++) {
                if (state.globalSelectionMask[i] === 1) {
                    const bi = i * 4;
                    buf[bi] = 220; buf[bi+1] = 30; buf[bi+2] = 30; buf[bi+3] = 140;
                }
            }
            selectCtx.putImageData(id, 0, 0);
        } else if (state.boundaryPixels.length > 0) {
            const dashPeriod = 8;
            const offset = Math.floor(state.dashOffset) % dashPeriod;
            const id = selectCtx.createImageData(W, H);
            const buf = id.data;
            for (let i = 0; i < state.boundaryPixels.length; i++) {
                const fi = state.boundaryPixels[i];
                const phase = (i + offset) % dashPeriod;
                const v = phase < 4 ? 255 : 0;
                const bi = fi * 4;
                buf[bi] = v; buf[bi+1] = v; buf[bi+2] = v; buf[bi+3] = 255;
            }
            selectCtx.putImageData(id, 0, 0);
        }
    }

    if (state.isDragging && (state.currentTool === 'rect-marquee' || state.currentTool === 'marquee' || state.currentTool === 'smart')) {
        const x = Math.min(state.dragStart.x, state.dragEnd.x);
        const y = Math.min(state.dragStart.y, state.dragEnd.y);
        const w = Math.abs(state.dragEnd.x - state.dragStart.x);
        const h = Math.abs(state.dragEnd.y - state.dragStart.y);
        selectCtx.save();
        if (state.currentTool === 'rect-marquee') {
            selectCtx.strokeStyle = 'rgba(255,255,255,0.9)';
            selectCtx.fillStyle   = 'rgba(255,255,255,0.06)';
        } else {
            selectCtx.strokeStyle = 'rgba(0,200,255,0.9)';
            selectCtx.fillStyle   = 'rgba(0,150,255,0.1)';
        }
        selectCtx.lineWidth = 1.5; selectCtx.setLineDash([5, 3]);
        selectCtx.lineDashOffset = -state.dashOffset * 2;
        selectCtx.fillRect(x, y, w, h); selectCtx.strokeRect(x, y, w, h);
        selectCtx.restore();
    }

    if (state.currentTool === 'lasso' && state.lassoActive && state.lassoPoints.length > 1) {
        selectCtx.save();
        selectCtx.beginPath();
        selectCtx.moveTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        for (let i = 1; i < state.lassoPoints.length; i++)
            selectCtx.lineTo(state.lassoPoints[i].x, state.lassoPoints[i].y);
        selectCtx.lineTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        selectCtx.strokeStyle = 'rgba(255,255,255,0.85)'; selectCtx.lineWidth = 1.5;
        selectCtx.setLineDash([5, 3]); selectCtx.lineDashOffset = -state.dashOffset * 2;
        selectCtx.stroke();
        selectCtx.setLineDash([]);
        selectCtx.beginPath();
        selectCtx.arc(state.lassoPoints[0].x, state.lassoPoints[0].y, 4, 0, Math.PI * 2);
        selectCtx.fillStyle = 'rgba(255,220,0,0.9)'; selectCtx.fill();
        selectCtx.restore();
    }

    if (state.isDragging && state.currentTool === 'quick') {
        selectCtx.save();
        selectCtx.strokeStyle = 'rgba(255,255,255,0.85)';
        selectCtx.lineWidth = 1.5; selectCtx.setLineDash([]);
        const r = parseInt(dom.brushSize().value, 10);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, r, 0, Math.PI * 2);
        selectCtx.stroke(); selectCtx.restore();
    }

    if (state.aiPainting && state.currentTool === 'ai') {
        selectCtx.save();
        selectCtx.strokeStyle = state.aiPaintType === 'fg' ? 'rgba(80,220,80,0.9)' : 'rgba(220,60,60,0.9)';
        selectCtx.lineWidth = 2; selectCtx.setLineDash([]);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, 10, 0, Math.PI * 2);
        selectCtx.stroke(); selectCtx.restore();
    }

    if (state.currentTool === 'ai' && state.aiHints.length > 0) {
        selectCtx.save(); selectCtx.setLineDash([]);
        for (const h of state.aiHints) {
            const isFg = h.type === 'fg';
            selectCtx.beginPath(); selectCtx.arc(h.x, h.y, 7, 0, Math.PI * 2);
            selectCtx.strokeStyle = isFg ? 'rgba(255,255,255,0.7)' : 'rgba(255,180,180,0.7)';
            selectCtx.lineWidth = 1.5; selectCtx.stroke();
            selectCtx.beginPath(); selectCtx.arc(h.x, h.y, 5, 0, Math.PI * 2);
            selectCtx.fillStyle = isFg ? 'rgba(60,210,60,0.95)' : 'rgba(210,50,50,0.95)';
            selectCtx.fill();
        }
        selectCtx.restore();
    }

    if (state.currentTool === 'ai' && state.aiHints.length === 0 && !state.aiPainting) {
        const cx = selectCanvas.width / 2, cy = selectCanvas.height / 2;
        selectCtx.save();
        selectCtx.fillStyle = 'rgba(0,0,0,0.45)';
        if (selectCtx.roundRect) selectCtx.roundRect(cx - 200, cy - 42, 400, 84, 8);
        else selectCtx.rect(cx - 200, cy - 42, 400, 84);
        selectCtx.fill();
        selectCtx.fillStyle = '#7ec87e'; selectCtx.font = 'bold 13px sans-serif';
        selectCtx.textAlign = 'center'; selectCtx.fillText('✦ AI Select', cx, cy - 18);
        selectCtx.fillStyle = '#ccc'; selectCtx.font = '12px sans-serif';
        selectCtx.fillText('Click on your subject to start selection', cx, cy + 4);
        selectCtx.fillStyle = '#888'; selectCtx.font = '11px sans-serif';
        selectCtx.fillText('Shift+drag = add more  · Alt+drag = remove  · Click to re-seed', cx, cy + 24);
        selectCtx.textAlign = 'left'; selectCtx.restore();
    }
}

// ─── Animation loop ───────────────────────────────────────────────────────────
export function startAnimationLoop() {
    function animate(ts) {
        if (!state.lastTimestamp) state.setLastTimestamp(ts);
        state.setDashOffset((state.dashOffset + (ts - state.lastTimestamp) * 0.012) % 8);
        state.setLastTimestamp(ts);
        renderOverlay();
        requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);
}
