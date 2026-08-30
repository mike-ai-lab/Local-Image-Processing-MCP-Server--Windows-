/**
 * canvas.js — Canvas, image, zoom/pan, compare.
 *
 * Phase 2A changes:
 *   - renderRaw() removed. No direct writes to imageCanvas anywhere in this file.
 *   - renderDefaultScene() replaced by initEmptyDocument() which creates a real
 *     empty document layer and renders it through renderer.render().
 *   - undo()/redo() now delegate exclusively to historyManager. The legacy
 *     imageUndoStack / imageRedoStack are gone.
 *   - snapshotImageForUndo() is gone. Layer content changes must push
 *     { kind: 'layerContent', ... } commands to historyManager directly.
 *   - setOriginalImageData() / getOriginalImageData() remain for Compare mode
 *     (stored as a plain ImageData reference from the original layer content).
 */

import * as state from './state.js';
import { dom, showPixelStats, showStatus, updateUndoRedoBtns } from './ui.js';
import { rebuildContoursFromGlobalMask } from './selection.js';
import { layerStore, LayerType } from './layers.js';
import { render, requestRender, initRenderer } from './renderer.js';
import { historyManager } from './history.js';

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
    initRenderer(imgCanvas);
}

// ─── Empty document initialisation (replaces renderDefaultScene) ──────────────
/**
 * Creates an empty transparent layer in the document so there is always an
 * active layer for the selection tools to query. Renders through the normal
 * document → renderer → imageCanvas path.
 *
 * This replaces the old renderRaw()-based demo scene. The canvas is blank
 * (transparent) until the user loads an image.
 */
export function initEmptyDocument() {
    layerStore.reset(900, 550);
    layerStore.createEmptyLayer('Background');
    state.setCanvasDimensions(900, 550);
    const selectCanvas = document.getElementById('selectionCanvas');
    selectCanvas.width  = 900;
    selectCanvas.height = 550;
    render();   // synchronous on first paint — no content to composite
    resetSelectionOverlay();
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

// ─── Reset overlay ────────────────────────────────────────────────────────────
export function resetSelectionOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');

    // Only push to history if there was actually an active selection
    const hadSelection = state.globalSelectionMask &&
                         state.globalSelectionMask.some(v => v === 1);
    const before = hadSelection ? state.globalSelectionMask.slice() : null;

    state.setGlobalSelectionMask(new Uint8Array(imgCanvas.width * imgCanvas.height));
    state.setActiveContours([]); state.setBoundaryPixels([]);
    selectCanvas.getContext('2d').clearRect(0, 0, selectCanvas.width, selectCanvas.height);

    if (hadSelection) {
        historyManager.push({
            kind:       'selection',
            before,
            after:      state.globalSelectionMask.slice(),
            toolBefore: state.currentTool,
            toolAfter:  state.currentTool,
        });
    }

    showPixelStats('Selection cleared.');
}

// ─── Undo / Redo ──────────────────────────────────────────────────────────────
/**
 * Both functions delegate entirely to historyManager.
 * Ctrl+Z, Ctrl+Y, and the toolbar buttons all call these.
 * There is no other undo mechanism.
 */
export function undo() {
    historyManager.undo();
    showStatus('Undo.');
}

export function redo() {
    historyManager.redo();
    showStatus('Redo.');
}

// ─── Image loading ────────────────────────────────────────────────────────────
export function loadImageFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
            const selectCanvas = document.getElementById('selectionCanvas');
            const ratio = Math.min(900 / img.width, 550 / img.height);
            const w = Math.round(img.width * ratio), h = Math.round(img.height * ratio);

            // ── 1. Draw to temp canvas to capture ImageData ───────────────────
            const tmp    = document.createElement('canvas');
            tmp.width    = w; tmp.height = h;
            const tmpCtx = tmp.getContext('2d');
            tmpCtx.drawImage(img, 0, 0, w, h);
            const imageData = tmpCtx.getImageData(0, 0, w, h);

            // ── 2. Reset document and create the base raster layer ────────────
            layerStore.reset(w, h);
            const layer = layerStore.createLayer({
                name      : file.name || 'Layer 1',
                type      : LayerType.RASTER,
                imageData,
                width     : w,
                height    : h,
            });

            // ── 3. Sync canvas dimensions ─────────────────────────────────────
            state.setCanvasDimensions(w, h);
            selectCanvas.width  = w;
            selectCanvas.height = h;

            // ── 4. Render document → imageCanvas ─────────────────────────────
            render();

            // Mark workspace so the canvas drop hint is hidden
            document.getElementById('canvasWorkspace').classList.add('has-image');

            // ── 5. Reset selection and interaction state ──────────────────────
            // Clear history first, then push the image load as the first entry.
            // This means undo can always return to the blank canvas state.
            historyManager.clear();
            state.setGlobalSelectionMask(new Uint8Array(w * h));
            state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);
            selectCtx.clearRect(0, 0, w, h);

            // Push the image load as the first undoable action.
            // before = null (no content before load), after = loaded imageData.
            // toolBefore/toolAfter = current tool (file picker doesn't change tools).
            historyManager.push({
                kind:       'layerContent',
                layerId:    layer.id,
                before:     null,
                after:      { type: 'raster', imageData: new ImageData(
                                  new Uint8ClampedArray(imageData.data), w, h),
                              width: w, height: h },
                toolBefore: state.currentTool,
                toolAfter:  state.currentTool,
            });

            // ── 6. Reset compare state ────────────────────────────────────────
            _originalImageData = null;
            setCompareActive(false);
            const compareBtn = document.getElementById('compareBtn');
            if (compareBtn) { compareBtn.disabled = true; compareBtn.classList.remove('active-compare'); }

            updateUndoRedoBtns();
            showPixelStats(`Loaded: ${img.width}×${img.height}px → ${w}×${h}px (${file.name || 'Layer 1'})`);
            setTimeout(zoomFit, 50);
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
}

// ─── Compare — draggable divider slider ───────────────────────────────────────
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

    const shell = document.createElement('div');
    shell.id = 'compareShell';
    shell.style.cssText = [
        'position:absolute', 'inset:0', 'z-index:20',
        'overflow:hidden', 'user-select:none', 'cursor:ew-resize'
    ].join(';');

    const origCvs = document.createElement('canvas');
    origCvs.id = 'cmpOrigCanvas';
    origCvs.width  = imgCanvas.width;
    origCvs.height = imgCanvas.height;
    origCvs._drawn = false;
    origCvs.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;';

    const line = document.createElement('div');
    line.id = 'cmpLine';
    line.style.cssText = [
        'position:absolute', 'top:0', 'width:2px', 'height:100%',
        'background:rgba(255,255,255,0.95)',
        'box-shadow:0 0 0 1px rgba(0,0,0,0.35),0 0 14px rgba(0,0,0,0.5)',
        'transform:translateX(-50%)', 'pointer-events:none', 'will-change:left'
    ].join(';');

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

    const lblL = _makeLabel('Original', false);
    const lblR = _makeLabel('Result', true);
    lblR.style.left = 'auto';
    lblR.style.right = '10px';

    shell.append(origCvs, line, handle, lblL, lblR);
    ws.appendChild(shell);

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
    const shell = document.getElementById('compareShell');
    if (!shell || _cmpDragging) return;
    const r    = shell.getBoundingClientRect();
    const xPct = (e.clientX - r.left) / r.width;
    const near = Math.abs(xPct - state.compareDivider) < 0.07;
    shell.style.cursor = near ? 'ew-resize' : 'default';
}

window.addEventListener('mousemove', e => {
    if (!_cmpDragging) return;
    _moveDividerTo(e.clientX);
});

window.addEventListener('mouseup', () => {
    if (!_cmpDragging) return;
    _cmpDragging = false;
    _setHandleActive(false);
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
    const frac = state.compareDivider;
    const pct  = (frac * 100).toFixed(3) + '%';

    const origCvs = document.getElementById('cmpOrigCanvas');
    if (!origCvs) return;
    if (!origCvs._drawn) {
        origCvs.getContext('2d').putImageData(_originalImageData, 0, 0);
        origCvs._drawn = true;
    }

    const rightClip = (100 - frac * 100).toFixed(3) + '%';
    origCvs.style.clipPath = `inset(0 ${rightClip} 0 0)`;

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
