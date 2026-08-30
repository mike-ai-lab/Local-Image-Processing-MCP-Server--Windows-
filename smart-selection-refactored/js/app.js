/**
 * app.js — Application entry point.
 * Initializes all modules, registers all event handlers, starts the app.
 * No algorithms here — just wiring.
 */

import * as state from './state.js';
import { dom, updateUIContext, updateUndoRedoBtns, setModeVisually, wireInputSync, showStatus } from './ui.js';
import { initCanvas, renderDefaultScene, resetSelectionOverlay, loadImageFile, startAnimationLoop, undo, redo } from './canvas.js';
import { applyMaskOperation, computeMagicWandMask, computeQuickSelectionMask, computeRectMarqueeMask, computeLassoMask, extractObjectBoundaryMask, smartObjectSelect } from './selection.js';
import { runAiSelect, clearAiHints } from './ai-selection.js';

// ─── Boot ─────────────────────────────────────────────────────────────────────
initCanvas();
wireInputSync();
renderDefaultScene();
state.setGlobalSelectionMask(new Uint8Array(900 * 550));
updateUIContext(state.currentTool);
updateUndoRedoBtns();
startAnimationLoop();

// ─── Tool radio changes ───────────────────────────────────────────────────────
document.querySelectorAll('input[name="tool"]').forEach(radio => {
    radio.addEventListener('change', e => {
        if (!e.target.checked) return;
        state.setCurrentTool(e.target.value);
        // Clear AI hints when leaving AI tool
        if (e.target.value !== 'ai') {
            state.setAiHints([]);
        }
        updateUIContext(state.currentTool);
    });
});

// ─── Mode radio changes ───────────────────────────────────────────────────────
document.querySelectorAll('input[name="mode"]').forEach(radio => {
    radio.addEventListener('change', e => {
        if (e.target.checked) state.setCurrentMode(e.target.value);
    });
});

// ─── Header buttons ───────────────────────────────────────────────────────────
document.getElementById('clearBtn').addEventListener('click', resetSelectionOverlay);
document.getElementById('undoBtn').addEventListener('click', undo);
document.getElementById('redoBtn').addEventListener('click', redo);

// ─── Image loader ─────────────────────────────────────────────────────────────
dom.imageLoader().addEventListener('change', e => loadImageFile(e.target.files[0]));

// ─── AI controls ─────────────────────────────────────────────────────────────
dom.aiRecomputeBtn().addEventListener('click', runAiSelect);
dom.aiClearHintsBtn().addEventListener('click', clearAiHints);

// ─── Keyboard shortcuts ───────────────────────────────────────────────────────
window.addEventListener('keydown', e => {
    if (state.currentTool !== 'ai') {
        if (e.key === 'Shift') setModeVisually('add');
        if (e.key === 'Alt')   { setModeVisually('subtract'); e.preventDefault(); }
    } else {
        if (e.key === 'Shift') dom.aiHintMode().value = 'fg';
        if (e.key === 'Alt')   { dom.aiHintMode().value = 'bg'; e.preventDefault(); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Z')) { e.preventDefault(); redo(); }
});

window.addEventListener('keyup', e => {
    if (state.currentTool !== 'ai') {
        if (e.key === 'Shift' || e.key === 'Alt') setModeVisually('replace');
    } else {
        if (e.key === 'Shift' || e.key === 'Alt') dom.aiHintMode().value = 'fg';
    }
});

// ─── Canvas mouse events ──────────────────────────────────────────────────────
const imgCanvas = dom.imageCanvas();

imgCanvas.addEventListener('mousedown', e => {
    const rect = imgCanvas.getBoundingClientRect();
    const pos  = { x: Math.floor(e.clientX - rect.left), y: Math.floor(e.clientY - rect.top) };
    state.setDragStart(pos);
    state.setDragEnd({ ...pos });
    state.setIsDragging(true);

    if (state.currentTool === 'quick') {
        state.setQuickStrokePoints([{ ...pos }]);
    }

    if (state.currentTool === 'lasso') {
        state.setLassoPoints([{ ...pos }]);
        state.setLassoActive(true);
    }

    if (state.currentTool === 'ai') {
        const paintType = e.shiftKey ? 'fg' : (e.altKey ? 'bg' : dom.aiHintMode().value);
        state.setAiPaintType(paintType);
        state.setAiPainting(true);
        state.setAiLastPoint({ ...pos });

        if (!e.shiftKey && !e.altKey && dom.aiHintMode().value === 'fg' && !e.ctrlKey) {
            state.setAiHints([{ x: pos.x, y: pos.y, type: 'fg' }]);
        } else {
            state.setAiHints([...state.aiHints, { x: pos.x, y: pos.y, type: paintType }]);
        }
    }
});

imgCanvas.addEventListener('mousemove', e => {
    // AI cursor title hint
    if (state.currentTool === 'ai') {
        if (e.shiftKey)    imgCanvas.title = 'Foreground hint (Shift+drag)';
        else if (e.altKey) imgCanvas.title = 'Background hint (Alt+drag)';
        else               imgCanvas.title = 'Click to seed subject';
    }

    if (!state.isDragging) return;
    const rect = imgCanvas.getBoundingClientRect();
    const pos  = { x: Math.floor(e.clientX - rect.left), y: Math.floor(e.clientY - rect.top) };
    state.setDragEnd(pos);

    if (state.currentTool === 'quick') {
        const last = state.quickStrokePoints[state.quickStrokePoints.length - 1];
        const dx = pos.x - last.x, dy = pos.y - last.y;
        if (dx*dx + dy*dy >= 64) state.setQuickStrokePoints([...state.quickStrokePoints, { ...pos }]);
    }

    if (state.currentTool === 'lasso' && state.lassoActive) {
        const last = state.lassoPoints[state.lassoPoints.length - 1];
        const dx = pos.x - last.x, dy = pos.y - last.y;
        if (dx*dx + dy*dy >= 9) state.setLassoPoints([...state.lassoPoints, { ...pos }]);
    }

    if (state.currentTool === 'ai' && state.aiPainting) {
        const dx = pos.x - state.aiLastPoint.x, dy = pos.y - state.aiLastPoint.y;
        if (dx*dx + dy*dy >= 100) {
            state.setAiHints([...state.aiHints, { x: pos.x, y: pos.y, type: state.aiPaintType }]);
            state.setAiLastPoint({ ...pos });
        }
    }
});

imgCanvas.addEventListener('mouseup', e => {
    if (!state.isDragging) return;
    state.setIsDragging(false);

    const rect = imgCanvas.getBoundingClientRect();
    const pos  = { x: Math.floor(e.clientX - rect.left), y: Math.floor(e.clientY - rect.top) };
    state.setDragEnd(pos);

    const tol = parseInt(dom.toleranceInput().value, 10);

    if (state.currentTool === 'wand') {
        applyMaskOperation(
            computeMagicWandMask(state.dragStart.x, state.dragStart.y, tol, dom.contiguousCheck().checked),
            state.currentMode
        );

    } else if (state.currentTool === 'quick') {
        const pts = state.quickStrokePoints.length ? state.quickStrokePoints : [{ ...pos }];
        applyMaskOperation(
            computeQuickSelectionMask(pts, parseInt(dom.brushSize().value, 10)),
            state.currentMode
        );
        state.setQuickStrokePoints([]);

    } else if (state.currentTool === 'rect-marquee') {
        let rx = Math.min(state.dragStart.x, pos.x);
        let ry = Math.min(state.dragStart.y, pos.y);
        let rw = Math.abs(pos.x - state.dragStart.x);
        let rh = Math.abs(pos.y - state.dragStart.y);
        if (e.shiftKey) { const s = Math.min(rw, rh); rw = s; rh = s; }
        if (rw > 1 && rh > 1) applyMaskOperation(computeRectMarqueeMask(rx, ry, rw, rh), state.currentMode);

    } else if (state.currentTool === 'lasso') {
        state.setLassoActive(false);
        if (state.lassoPoints.length >= 3) {
            applyMaskOperation(computeLassoMask(state.lassoPoints), state.currentMode);
        }
        state.setLassoPoints([]);

    } else if (state.currentTool === 'marquee') {
        const r = {
            x: Math.min(state.dragStart.x, pos.x), y: Math.min(state.dragStart.y, pos.y),
            w: Math.abs(pos.x - state.dragStart.x), h: Math.abs(pos.y - state.dragStart.y)
        };
        applyMaskOperation(extractObjectBoundaryMask(r), state.currentMode);

    } else if (state.currentTool === 'smart') {
        const r = {
            x: Math.min(state.dragStart.x, pos.x), y: Math.min(state.dragStart.y, pos.y),
            w: Math.abs(pos.x - state.dragStart.x), h: Math.abs(pos.y - state.dragStart.y)
        };
        showStatus('Analyzing…');
        setTimeout(() => {
            applyMaskOperation(smartObjectSelect(r), state.currentMode);
            showStatus('Smart Object selection complete.');
        }, 0);

    } else if (state.currentTool === 'ai') {
        state.setAiPainting(false);

        if (state.aiPaintType === 'bg' && state.aiHints.filter(h => h.type === 'bg').length > 0) {
            const bgPts = state.aiHints.filter(h => h.type === 'bg');
            const subtractMask = computeQuickSelectionMask(bgPts, 12);
            setModeVisually('subtract');
            applyMaskOperation(subtractMask, 'subtract');
        } else {
            setModeVisually('replace');
            runAiSelect();
        }
    }
});
