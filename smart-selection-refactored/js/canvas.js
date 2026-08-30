/**
 * canvas.js — Canvas and image responsibilities.
 * Owns image loading, canvas sizing, coordinate helpers,
 * the animation loop, and overlay rendering.
 */

import * as state from './state.js';
import { dom, showPixelStats, showStatus, updateUndoRedoBtns } from './ui.js';
import { rebuildContoursFromGlobalMask } from './selection.js';

// ─── Canvas context accessors (initialized in initCanvas) ─────────────────────
let imgCtx    = null;
let selectCtx = null;

export function getImgCtx()    { return imgCtx; }
export function getSelectCtx() { return selectCtx; }

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initCanvas() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    imgCtx    = imgCanvas.getContext('2d', { willReadFrequently: true });
    selectCtx = selectCanvas.getContext('2d');
}

// ─── Default demo scene ───────────────────────────────────────────────────────
export function renderDefaultScene() {
    const imgCanvas = dom.imageCanvas();
    imgCtx.fillStyle = '#2d3748';
    imgCtx.fillRect(0, 0, imgCanvas.width, imgCanvas.height);
    imgCtx.fillStyle = '#e53e3e';
    imgCtx.beginPath(); imgCtx.arc(250, 275, 90, 0, Math.PI * 2); imgCtx.fill();
    imgCtx.fillStyle = '#ecc94b';
    imgCtx.fillRect(500, 180, 160, 200);
    imgCtx.fillStyle = '#38a169';
    imgCtx.beginPath(); imgCtx.moveTo(400, 100); imgCtx.lineTo(470, 220); imgCtx.lineTo(330, 220); imgCtx.closePath(); imgCtx.fill();
    imgCtx.fillStyle = '#a0aec0';
    imgCtx.font = '16px sans-serif';
    imgCtx.fillText('Click any shape to select, or drag marquee when Marquee mode is selected.', 180, 50);
    resetSelectionOverlay();
}

// ─── Reset overlay and mask ───────────────────────────────────────────────────
export function resetSelectionOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    if (state.globalSelectionMask && state.globalSelectionMask.some(v => v === 1)) {
        state.snapshotForUndo();
    }
    state.setGlobalSelectionMask(new Uint8Array(imgCanvas.width * imgCanvas.height));
    state.setActiveContours([]);
    state.setBoundaryPixels([]);
    selectCtx.clearRect(0, 0, selectCanvas.width, selectCanvas.height);
    showPixelStats('Selection cleared.');
}

// ─── Undo snapshot ────────────────────────────────────────────────────────────
// snapshotForUndo lives in state.js to avoid circular imports with selection.js

// ─── Undo / Redo ──────────────────────────────────────────────────────────────
export function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(state.globalSelectionMask.slice());
    state.setGlobalSelectionMask(state.undoStack.pop());
    rebuildContoursFromGlobalMask();
    updateUndoRedoBtns();
}

export function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(state.globalSelectionMask.slice());
    state.setGlobalSelectionMask(state.redoStack.pop());
    rebuildContoursFromGlobalMask();
    updateUndoRedoBtns();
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
            const w = Math.round(img.width  * ratio);
            const h = Math.round(img.height * ratio);
            imgCanvas.width = selectCanvas.width  = w;
            imgCanvas.height = selectCanvas.height = h;
            state.setCanvasDimensions(w, h);
            imgCtx.drawImage(img, 0, 0, w, h);
            state.undoStack.length = state.redoStack.length = 0;
            state.setGlobalSelectionMask(new Uint8Array(w * h));
            state.setActiveContours([]);
            state.setBoundaryPixels([]);
            state.setAiHints([]);
            selectCtx.clearRect(0, 0, w, h);
            updateUndoRedoBtns();
            showPixelStats(`Loaded image (${img.width}×${img.height}px → ${w}×${h}px)`);
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
}

// ─── Overlay rendering ────────────────────────────────────────────────────────
export function renderOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    const overlayStyle = dom.overlayStyle().value;
    const W = imgCanvas.width, H = imgCanvas.height;

    selectCtx.clearRect(0, 0, selectCanvas.width, selectCanvas.height);

    // Selection mask overlay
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

    // Drag rectangle preview (rect-marquee, marquee, smart)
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
        selectCtx.lineWidth = 1.5;
        selectCtx.setLineDash([5, 3]);
        selectCtx.lineDashOffset = -state.dashOffset * 2;
        selectCtx.fillRect(x, y, w, h);
        selectCtx.strokeRect(x, y, w, h);
        selectCtx.restore();
    }

    // Lasso path preview
    if (state.currentTool === 'lasso' && state.lassoActive && state.lassoPoints.length > 1) {
        selectCtx.save();
        selectCtx.beginPath();
        selectCtx.moveTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        for (let i = 1; i < state.lassoPoints.length; i++)
            selectCtx.lineTo(state.lassoPoints[i].x, state.lassoPoints[i].y);
        selectCtx.lineTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        selectCtx.strokeStyle    = 'rgba(255,255,255,0.85)';
        selectCtx.lineWidth      = 1.5;
        selectCtx.setLineDash([5, 3]);
        selectCtx.lineDashOffset = -state.dashOffset * 2;
        selectCtx.stroke();
        // Close-point dot
        selectCtx.beginPath();
        selectCtx.arc(state.lassoPoints[0].x, state.lassoPoints[0].y, 4, 0, Math.PI * 2);
        selectCtx.fillStyle = 'rgba(255,220,0,0.9)';
        selectCtx.setLineDash([]);
        selectCtx.fill();
        selectCtx.restore();
    }

    // Quick selection brush circle
    if (state.isDragging && state.currentTool === 'quick') {
        selectCtx.save();
        selectCtx.strokeStyle = 'rgba(255,255,255,0.85)';
        selectCtx.lineWidth   = 1.5;
        selectCtx.setLineDash([]);
        const r = parseInt(dom.brushSize().value, 10);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, r, 0, Math.PI * 2);
        selectCtx.stroke();
        selectCtx.restore();
    }

    // AI painting cursor
    if (state.aiPainting && state.currentTool === 'ai') {
        selectCtx.save();
        selectCtx.strokeStyle = state.aiPaintType === 'fg' ? 'rgba(80,220,80,0.9)' : 'rgba(220,60,60,0.9)';
        selectCtx.lineWidth   = 2;
        selectCtx.setLineDash([]);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, 10, 0, Math.PI * 2);
        selectCtx.stroke();
        selectCtx.restore();
    }

    // AI hint dots
    if (state.currentTool === 'ai' && state.aiHints.length > 0) {
        selectCtx.save();
        selectCtx.setLineDash([]);
        for (const h of state.aiHints) {
            const isFg = h.type === 'fg';
            selectCtx.beginPath();
            selectCtx.arc(h.x, h.y, 7, 0, Math.PI * 2);
            selectCtx.strokeStyle = isFg ? 'rgba(255,255,255,0.7)' : 'rgba(255,180,180,0.7)';
            selectCtx.lineWidth   = 1.5;
            selectCtx.stroke();
            selectCtx.beginPath();
            selectCtx.arc(h.x, h.y, 5, 0, Math.PI * 2);
            selectCtx.fillStyle = isFg ? 'rgba(60,210,60,0.95)' : 'rgba(210,50,50,0.95)';
            selectCtx.fill();
        }
        selectCtx.restore();
    }

    // AI empty-state prompt overlay
    if (state.currentTool === 'ai' && state.aiHints.length === 0 && !state.aiPainting) {
        const cx = selectCanvas.width / 2, cy = selectCanvas.height / 2;
        selectCtx.save();
        selectCtx.fillStyle = 'rgba(0,0,0,0.45)';
        if (selectCtx.roundRect) {
            selectCtx.roundRect(cx - 200, cy - 42, 400, 84, 8);
        } else {
            selectCtx.rect(cx - 200, cy - 42, 400, 84);
        }
        selectCtx.fill();
        selectCtx.fillStyle  = '#7ec87e';
        selectCtx.font       = 'bold 13px sans-serif';
        selectCtx.textAlign  = 'center';
        selectCtx.fillText('✦ AI Select', cx, cy - 18);
        selectCtx.fillStyle  = '#ccc';
        selectCtx.font       = '12px sans-serif';
        selectCtx.fillText('Click on your subject to start selection', cx, cy + 4);
        selectCtx.fillStyle  = '#888';
        selectCtx.font       = '11px sans-serif';
        selectCtx.fillText('Shift+drag = add more  ·  Alt+drag = remove  ·  Click to re-seed', cx, cy + 24);
        selectCtx.textAlign  = 'left';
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
