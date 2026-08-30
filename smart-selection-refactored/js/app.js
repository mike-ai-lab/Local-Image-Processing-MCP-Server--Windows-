/**
 * app.js — Application entry point.
 * Initializes all modules, registers all event handlers, starts the app.
 * No algorithms here — just wiring.
 *
 * Phase 2A/2B changes:
 *   - renderDefaultScene() replaced by initEmptyDocument()
 *   - All undo/redo goes through historyManager (via canvas.undo/redo)
 *   - Removed all references to legacy state stacks
 *   - Phase 2B: BG Remove creates a new layer; Compare button tracks hasResult()
 */

import * as state from './state.js';
import { dom, updateUIContext, updateUndoRedoBtns, setModeVisually, wireInputSync, showStatus, showConfirm } from './ui.js';
import { initCanvas, initEmptyDocument, resetSelectionOverlay, loadImageFile, startAnimationLoop, undo, redo, zoomTo, zoomFit, zoomReset, clientToCanvas, setCompareActive, isCompareActive, getOriginalImageData } from './canvas.js';
import { applyMaskOperation, computeMagicWandMask, computeQuickSelectionMask, computeRectMarqueeMask, computeLassoMask, extractObjectBoundaryMask, smartObjectSelect } from './selection.js';
import { runAiSelect, clearAiHints } from './ai-selection.js';
import { checkBackendStatus, runBgRemove, exportResult, exportCanvas, drawResultOnCanvas, hasResult, clearResult } from './bg-remove.js';
import { layerStore } from './layers.js';
import { requestRender } from './renderer.js';
import { historyManager } from './history.js';
import { initLayersPanel, repaint as repaintLayers } from './layers-panel.js';

// ─── Compare button state helper ──────────────────────────────────────────────
// Called after every undo/redo so the Compare button reflects whether the
// result layer is still in the document.
function _syncCompareBtn() {
    const btn = document.getElementById('compareBtn');
    if (!btn) return;
    const available = hasResult() && !!getOriginalImageData();
    btn.disabled = !available;
    if (!available && isCompareActive()) {
        setCompareActive(false);
        btn.classList.remove('active-compare');
    }
}

// ─── Wrapped undo/redo that also syncs Compare button ─────────────────────────
function _undo() { undo(); _syncCompareBtn(); }
function _redo() { redo(); _syncCompareBtn(); }

// ─── Boot ─────────────────────────────────────────────────────────────────────
layerStore.init();
initCanvas();           // also calls initRenderer
wireInputSync();
initEmptyDocument();    // creates empty layer, renders blank canvas
state.setGlobalSelectionMask(new Uint8Array(900 * 550));
updateUIContext(state.currentTool);
updateUndoRedoBtns();
startAnimationLoop();
initLayersPanel();

// ─── Tool radio changes ───────────────────────────────────────────────────────
document.querySelectorAll('input[name="tool"]').forEach(radio => {
    radio.addEventListener('change', e => {
        if (!e.target.checked) return;
        state.setCurrentTool(e.target.value);

        // Only clear AI hints when leaving for BG Remove — hints are preserved
        // when switching between selection tools so you can return to AI Select
        // and continue refining a selection started with another tool.
        if (e.target.value === 'bgrm') {
            state.setAiHints([]);
            state.setGlobalSelectionMask(new Uint8Array(
                state.canvasWidth * state.canvasHeight
            ));
            state.setActiveContours([]);
            state.setBoundaryPixels([]);
            const sc = document.getElementById('selectionCanvas');
            if (sc) {
                sc.getContext('2d').clearRect(0, 0, sc.width, sc.height);
            }
        }

        updateUIContext(state.currentTool);
    });
});

// ─── Mode radio changes ───────────────────────────────────────────────────────
document.querySelectorAll('input[name="mode"]').forEach(radio => {
    radio.addEventListener('change', e => {
        if (!e.target.checked) return;
        state.setCurrentMode(e.target.value);
        // Sync the AI hint mode dropdown so it reflects the active mode
        // when the user is on the AI tool
        if (state.currentTool === 'ai') {
            const hintEl = dom.aiHintMode();
            if (hintEl) hintEl.value = e.target.value === 'subtract' ? 'bg' : 'fg';
        }
    });
});

// ─── Header buttons ───────────────────────────────────────────────────────────
document.getElementById('clearBtn').addEventListener('click', resetSelectionOverlay);
document.getElementById('undoBtn').addEventListener('click', _undo);
document.getElementById('redoBtn').addEventListener('click', _redo);

// ─── Reset workspace ──────────────────────────────────────────────────────────
document.getElementById('resetBtn').addEventListener('click', async () => {
    const confirmed = await showConfirm({
        title:    'Reset workspace?',
        message:  'This will clear the image, all selections, undo history, and BG remove results. Cannot be undone.',
        okLabel:  'Reset',
        okDanger: true,
    });
    if (!confirmed) return;

    // Re-initialise document to empty state
    initEmptyDocument();
    historyManager.clear();
    state.setGlobalSelectionMask(new Uint8Array(900 * 550));
    state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);

    // Reset zoom/pan
    zoomReset();

    // Reset tool to wand
    document.getElementById('tool-wand').checked = true;
    state.setCurrentTool('wand');
    updateUIContext('wand');

    // Reset compare button (export stays enabled — canvas is always exportable)
    setCompareActive(false);
    document.getElementById('compareBtn').disabled = true;
    document.getElementById('compareBtn').classList.remove('active-compare');

    // Reset BG remove result
    clearResult();
    updateUndoRedoBtns();
    showStatus('Workspace reset.');
});

// ─── Image loader ─────────────────────────────────────────────────────────────
dom.imageLoader().addEventListener('change', e => loadImageFile(e.target.files[0]));

// ─── Drag and drop ────────────────────────────────────────────────────────────
const _dropOverlay = document.getElementById('dropOverlay');

document.addEventListener('dragenter', e => {
    if (e.dataTransfer.types.includes('Files')) {
        _dropOverlay.classList.add('active');
    }
});
document.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', e => {
    // Only hide when leaving the window entirely
    if (e.relatedTarget === null) _dropOverlay.classList.remove('active');
});
document.addEventListener('drop', e => {
    e.preventDefault();
    _dropOverlay.classList.remove('active');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
        loadImageFile(file);
    }
});

// ─── AI controls ─────────────────────────────────────────────────────────────
dom.aiRecomputeBtn().addEventListener('click', runAiSelect);
dom.aiClearHintsBtn().addEventListener('click', clearAiHints);

// ─── Keyboard shortcuts ───────────────────────────────────────────────────────
window.addEventListener('keydown', e => {
    if (e.code === 'Space') return;
    if (state.currentTool !== 'ai') {
        if (e.key === 'Shift') setModeVisually('add');
        if (e.key === 'Alt')   { setModeVisually('subtract'); e.preventDefault(); }
    } else {
        if (e.key === 'Shift') dom.aiHintMode().value = 'fg';
        if (e.key === 'Alt')   { dom.aiHintMode().value = 'bg'; e.preventDefault(); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); _undo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Z')) { e.preventDefault(); _redo(); }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomTo(state.zoom * 1.25); }
    if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); zoomTo(state.zoom / 1.25); }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); zoomFit(); }
    if ((e.ctrlKey || e.metaKey) && e.key === '1') { e.preventDefault(); zoomReset(); }
});

window.addEventListener('keyup', e => {
    if (e.code === 'Space') return;
    if (state.currentTool !== 'ai') {
        if (e.key === 'Shift' || e.key === 'Alt') setModeVisually('replace');
    } else {
        if (e.key === 'Shift' || e.key === 'Alt') dom.aiHintMode().value = 'fg';
    }
});

// ─── Canvas mouse events ──────────────────────────────────────────────────────
const imgCanvas = dom.imageCanvas();

let _spacePanning  = false;
let _panAnchor     = null;

window.addEventListener('keydown', e => {
    if (e.code === 'Space' && !e.repeat) {
        _spacePanning = true;
        imgCanvas.style.cursor = 'grab';
        e.preventDefault();
    }
});
window.addEventListener('keyup', e => {
    if (e.code === 'Space') {
        _spacePanning = false;
        _panAnchor    = null;
        imgCanvas.style.cursor = state.currentTool === 'ai' ? 'cell' : 'crosshair';
    }
});

document.querySelector('.canvas-container').addEventListener('wheel', e => {
    e.preventDefault();
    const delta  = e.deltaY < 0 ? 1 : -1;
    const factor = delta > 0 ? 1.12 : 1 / 1.12;
    zoomTo(state.zoom * factor, e.clientX, e.clientY);
}, { passive: false });

imgCanvas.addEventListener('mousedown', e => {
    if (e.button === 1 || _spacePanning) {
        _panAnchor = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
        imgCanvas.style.cursor = 'grabbing';
        e.preventDefault();
        return;
    }

    const pos = clientToCanvas(e.clientX, e.clientY);
    state.setDragStart(pos);
    state.setDragEnd({ ...pos });
    state.setIsDragging(true);

    if (state.currentTool === 'quick') state.setQuickStrokePoints([{ ...pos }]);

    if (state.currentTool === 'lasso') {
        state.setLassoPoints([{ ...pos }]);
        state.setLassoActive(true);
    }

    if (state.currentTool === 'ai') {
        // Determine paint type from (in priority order):
        //   1. Shift held → fg
        //   2. Alt held → bg
        //   3. currentMode === 'subtract' → bg  (mode radio drives hint type)
        //   4. currentMode === 'add' → fg
        //   5. aiHintMode dropdown value
        let paintType;
        if (e.shiftKey) {
            paintType = 'fg';
        } else if (e.altKey) {
            paintType = 'bg';
        } else if (state.currentMode === 'subtract') {
            paintType = 'bg';
        } else if (state.currentMode === 'add') {
            paintType = 'fg';
        } else {
            paintType = dom.aiHintMode().value;
        }
        state.setAiPaintType(paintType);
        state.setAiPainting(true);
        state.setAiLastPoint({ ...pos });

        if (!e.shiftKey && !e.altKey && dom.aiHintMode().value === 'fg' && !e.ctrlKey
                && state.currentMode === 'replace') {
            state.setAiHints([{ x: pos.x, y: pos.y, type: 'fg' }]);
        } else {
            state.setAiHints([...state.aiHints, { x: pos.x, y: pos.y, type: paintType }]);
        }
    }
});

imgCanvas.addEventListener('mousemove', e => {
    if (_panAnchor) {
        state.setPan(
            _panAnchor.panX + (e.clientX - _panAnchor.x),
            _panAnchor.panY + (e.clientY - _panAnchor.y)
        );
        const ws = document.getElementById('canvasWorkspace');
        ws.style.transform       = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
        ws.style.transformOrigin = '50% 50%';
        return;
    }

    if (state.currentTool === 'ai') {
        if (e.shiftKey)    imgCanvas.title = 'Foreground hint (Shift+drag)';
        else if (e.altKey) imgCanvas.title = 'Background hint (Alt+drag)';
        else               imgCanvas.title = 'Click to seed subject';
    }

    if (!state.isDragging) return;
    const pos = clientToCanvas(e.clientX, e.clientY);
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
    if (_panAnchor) {
        _panAnchor = null;
        imgCanvas.style.cursor = _spacePanning ? 'grab' : (state.currentTool === 'ai' ? 'cell' : 'crosshair');
        return;
    }

    if (!state.isDragging) return;
    state.setIsDragging(false);

    const pos = clientToCanvas(e.clientX, e.clientY);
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
            // BG hints always subtract — this is intentional and mode-independent
            const bgPts = state.aiHints.filter(h => h.type === 'bg');
            const subtractMask = computeQuickSelectionMask(bgPts, 12);
            setModeVisually('subtract');
            applyMaskOperation(subtractMask, 'subtract');
        } else {
            // FG selection: respect the current mode so AI can add/subtract to
            // selections made with other tools. Only use replace if mode is replace.
            runAiSelect();
        }
    }
});

// ─── Zoom controls ────────────────────────────────────────────────────────────
document.getElementById('zoomInBtn').addEventListener('click',  () => zoomTo(state.zoom * 1.25));
document.getElementById('zoomOutBtn').addEventListener('click', () => zoomTo(state.zoom / 1.25));
document.getElementById('zoomFitBtn').addEventListener('click', zoomFit);
document.getElementById('zoom1Btn').addEventListener('click',   zoomReset);

// ─── Compare / Original toggle ────────────────────────────────────────────────
const compareBtn = document.getElementById('compareBtn');
compareBtn.addEventListener('click', () => {
    if (!getOriginalImageData()) {
        showStatus('Run BG Remove first to compare.');
        return;
    }
    const next = !isCompareActive();
    setCompareActive(next);
    compareBtn.classList.toggle('active-compare', next);
    compareBtn.title = next ? 'Hide original comparison' : 'Compare with original';
});

// ─── BgRemove — server status + Start Server button ──────────────────────────
const bgrmDot      = document.getElementById('bgrmStatusDot');
const bgrmLabel    = document.getElementById('bgrmStatusLabel');
const bgrmRunBtn   = document.getElementById('bgrmRunBtn');
const bgrmStartBtn = document.getElementById('bgrmStartBtn');
const bgrmRetryBtn = document.getElementById('bgrmRetryBtn');

function bgrmSetState(state_) {
    bgrmStartBtn.style.display = 'none';
    bgrmRetryBtn.style.display = 'none';
    bgrmDot.style.boxShadow    = 'none';

    if (state_ === 'checking') {
        bgrmDot.style.background   = '#888';
        bgrmLabel.textContent      = 'Checking…';
        bgrmLabel.style.color      = 'var(--text-dim)';
        bgrmRunBtn.disabled        = true;
    } else if (state_ === 'online') {
        bgrmDot.style.background   = '#7ec87e';
        bgrmDot.style.boxShadow    = '0 0 5px #7ec87e';
        bgrmLabel.textContent      = 'Server ready';
        bgrmLabel.style.color      = '#7ec87e';
        bgrmRunBtn.disabled        = false;
    } else if (state_ === 'offline') {
        bgrmDot.style.background   = '#ef4444';
        bgrmDot.style.boxShadow    = '0 0 5px #ef4444';
        bgrmLabel.textContent      = 'Server not running';
        bgrmLabel.style.color      = '#ef4444';
        bgrmRunBtn.disabled        = true;
        bgrmStartBtn.style.display = 'inline-flex';
        bgrmRetryBtn.style.display = 'inline-flex';
    } else if (state_ === 'starting') {
        bgrmDot.style.background   = '#f59e0b';
        bgrmDot.style.boxShadow    = '0 0 5px #f59e0b';
        bgrmLabel.style.color      = '#f59e0b';
        bgrmRunBtn.disabled        = true;
    }
}

let _pollTimer = null;
function pollUntilOnline(intervalMs = 1500, maxAttempts = 20) {
    let attempts = 0;
    clearInterval(_pollTimer);
    _pollTimer = setInterval(async () => {
        attempts++;
        bgrmLabel.textContent = `Starting… (${attempts})`;
        const online = await checkBackendStatus();
        if (online) {
            clearInterval(_pollTimer);
            bgrmSetState('online');
        } else if (attempts >= maxAttempts) {
            clearInterval(_pollTimer);
            bgrmLabel.textContent = 'Timed out — start manually: python server.py';
            bgrmSetState('offline');
        }
    }, intervalMs);
}

async function refreshBgrmStatus() {
    bgrmSetState('checking');
    const online = await checkBackendStatus();
    bgrmSetState(online ? 'online' : 'offline');
}

bgrmStartBtn.addEventListener('click', async () => {
    bgrmSetState('starting');
    bgrmLabel.textContent = 'Launching server…';
    try {
        const r = await fetch('/start-bgserver', { method: 'POST', signal: AbortSignal.timeout(3000) });
        if (r.ok) { bgrmLabel.textContent = 'Server launched — waiting…'; pollUntilOnline(); return; }
    } catch { /* launcher proxy not available */ }
    bgrmDot.style.background   = '#f59e0b';
    bgrmDot.style.boxShadow    = '0 0 5px #f59e0b';
    bgrmLabel.style.color      = '#f59e0b';
    bgrmLabel.textContent      = 'Open a terminal → python server.py  (then click ↺)';
    bgrmRetryBtn.style.display = 'inline-flex';
});

bgrmRetryBtn.addEventListener('click', refreshBgrmStatus);
refreshBgrmStatus();

// ─── BgRemove — run ───────────────────────────────────────────────────────────
const bgrmProgress      = document.getElementById('bgrmProgress');
const bgrmProgressFill  = document.getElementById('bgrmProgressFill');
const bgrmProgressLabel = document.getElementById('bgrmProgressLabel');

bgrmRunBtn.addEventListener('click', async () => {
    const modelId = document.getElementById('bgrmModel').value;
    bgrmRunBtn.disabled           = true;
    bgrmProgress.style.display    = 'block';
    bgrmProgressFill.style.width  = '0%';
    bgrmProgressLabel.style.color = 'var(--text-dim)';

    await runBgRemove({
        modelId,
        onProgress(msg, pct) {
            bgrmProgressFill.style.width  = pct + '%';
            bgrmProgressLabel.textContent = msg;
            showStatus(msg);
        },
        async onDone(blob) {
            bgrmProgressFill.style.width  = '100%';
            bgrmProgressLabel.textContent = '✓ Done';
            bgrmProgressLabel.style.color = '#7ec87e';
            await drawResultOnCanvas();
            bgrmRunBtn.disabled = false;
            // Export is always enabled; Compare enabled only if result layer exists
            _syncCompareBtn();
            showStatus('Background removed — result on new layer. Original preserved beneath.');
        },
        onError(msg) {
            bgrmProgressFill.style.width  = '0%';
            bgrmProgressLabel.textContent = '✗ ' + msg;
            bgrmProgressLabel.style.color = '#ef4444';
            bgrmRunBtn.disabled = false;
            showStatus('BG Remove error: ' + msg);
        }
    });
});

document.querySelectorAll('input[name="tool"]').forEach(r => {
    r.addEventListener('change', e => {
        if (e.target.value === 'bgrm' && e.target.checked) {
            clearInterval(_pollTimer);
            refreshBgrmStatus();
        }
        if (e.target.value !== 'bgrm') {
            bgrmProgress.style.display    = 'none';
            bgrmProgressFill.style.width  = '0%';
            bgrmProgressLabel.textContent = '';
        }
    });
});

// ─── Export button + menu ─────────────────────────────────────────────────────
const exportBtn         = document.getElementById('exportBtn');
const exportMenu        = document.getElementById('exportMenu');
const exportBgSelect    = document.getElementById('exportBgSelect');
const exportBgColor     = document.getElementById('exportBgColor');
const exportDownloadBtn = document.getElementById('exportDownloadBtn');
const exportStatusLine  = document.getElementById('exportStatusLine');
let   exportFormat      = 'png';

exportBtn.addEventListener('click', e => {
    e.stopPropagation();
    exportMenu.style.display = exportMenu.style.display === 'none' ? 'block' : 'none';
});

document.addEventListener('click', () => { exportMenu.style.display = 'none'; });
exportMenu.addEventListener('click', e => e.stopPropagation());

exportBgSelect.addEventListener('change', () => {
    exportBgColor.style.display = exportBgSelect.value === 'custom' ? 'block' : 'none';
});

document.querySelectorAll('.export-fmt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.export-fmt-btn').forEach(b => b.classList.remove('active-fmt'));
        btn.classList.add('active-fmt');
        exportFormat = btn.dataset.fmt;
        exportStatusLine.textContent = '';
    });
});

exportDownloadBtn.addEventListener('click', async () => {
    exportStatusLine.textContent = 'Preparing…';
    exportStatusLine.style.color = 'var(--text-dim)';
    try {
        if (hasResult()) {
            // BG Remove result available — export with bg fill options
            await exportResult({ format: exportFormat, bgValue: exportBgSelect.value, bgColorHex: exportBgColor.value });
        } else {
            // No BG Remove result — export the current imageCanvas directly
            await exportCanvas({ format: exportFormat, bgValue: exportBgSelect.value, bgColorHex: exportBgColor.value });
        }
        exportStatusLine.textContent = 'Downloaded ✓';
        exportStatusLine.style.color = '#7ec87e';
    } catch (err) {
        exportStatusLine.textContent = '✗ ' + err.message;
        exportStatusLine.style.color = '#ef4444';
    }
});
