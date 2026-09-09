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
 * Phase 2C / New Document:
 *   - Boot no longer creates an empty document — shows New Document dialog instead
 *   - openDocument() / loadImageFile() set state.documentOpen = true
 *   - No tool is active (tool-none) until a document is open
 *   - Canvas mouse events are guarded by state.documentOpen
 */

import * as state from './state.js';
import { dom, updateUIContext, updateUndoRedoBtns, setModeVisually, wireInputSync, showStatus, showConfirm } from './ui.js';import { initCanvas, initEmptyDocument, openDocument, addImageAsLayer, resetSelectionOverlay, loadImageFile, startAnimationLoop, undo, redo, zoomTo, zoomFit, zoomReset, clientToCanvas, setCompareActive, isCompareActive, getOriginalImageData } from './canvas.js';
import { applyMaskOperation, computeMagicWandMask, computeQuickSelectionMask, computeRectMarqueeMask, computeLassoMask, extractObjectBoundaryMask, smartObjectSelect, expandMask, contractMask, reselectLast, selectLayerPixels } from './selection.js';
import { runAiSelect, clearAiHints } from './ai-selection.js';
import { checkBackendStatus, runBgRemove, exportResult, exportCanvas, exportActiveLayer, drawResultOnCanvas, hasResult, clearResult } from './bg-remove.js';
import { layerStore } from './layers.js';
import { requestRender } from './renderer.js';
import { historyManager } from './history.js';
import { initLayersPanel, repaint as repaintLayers } from './layers-panel.js';
import { moveTool_mousedown, moveTool_mousemove, moveTool_mouseup, moveTool_cancel, isMoveDragging } from './move-tool.js';
import { alignLayer, fitFillLayer, resetLayerTransform } from './align-tool.js';
import {
    transformTool_activate, transformTool_deactivate, transformTool_cancel,
    transformTool_commit,   transformTool_flipH,       transformTool_flipV,
    transformTool_mousedown, transformTool_mousemove,  transformTool_mouseup,
    isDragging as isTransformDragging,
} from './transform-tool.js';
import { initGenFill, openGenFill, closeGenFill, isGenFillOpen } from './gen-fill.js';
import { initObjRemove } from './obj-remove.js';
import { initCropTool, activateCrop, deactivateCrop, isCropActive,
         cropTool_mousedown, cropTool_mousemove, cropTool_mouseup,
         setCropZoomFitCallback, setCropZoomPanCallback } from './crop-tool.js';
import { cutoutSelection, cutoutSameLayer, paintSelection, paintSameLayer, deleteSelection } from './selection-ops.js';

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
initCanvas();           // sets up canvas contexts and renderer
wireInputSync();
// Do NOT call initEmptyDocument() here — we show the New Document dialog first.
// The canvas stays blank. Selection mask initialised to zero once dialog fires.
state.setGlobalSelectionMask(new Uint8Array(900 * 550));
updateUIContext('none');   // no tool active, toolbar dimmed
updateUndoRedoBtns();
startAnimationLoop();
initLayersPanel();

// Apply no-document body class on startup
document.body.classList.add('no-document');

// Init generative fill bar
initGenFill();
initObjRemove();

// Init crop tool
initCropTool();
setCropZoomFitCallback(zoomFit);
setCropZoomPanCallback(() => ({
    zoom:    state.zoom,
    panX:    state.panX,
    panY:    state.panY,
}));

// Wire the Gen Fill toggle button in the options bar
document.getElementById('gfToggleBtn')?.addEventListener('click', () => {
    if (isGenFillOpen()) { closeGenFill(); } else { openGenFill(); }
});

// ─── Cutout / Paint / Delete handlers ────────────────────────────────────────
document.getElementById('cutoutApplyBtn')?.addEventListener('click', () => {
    const output = document.getElementById('cutoutOutput')?.value || 'new';
    const err = output === 'same' ? cutoutSameLayer() : cutoutSelection();
    if (err) showStatus('Cutout: ' + err);
    else showStatus(output === 'same' ? 'Cutout applied on same layer.' : 'Cutout applied — pixels moved to new layer.');
    updateUndoRedoBtns();
});

document.getElementById('paintApplyBtn')?.addEventListener('click', () => {
    const color   = document.getElementById('paintColor')?.value || '#ff0000';
    const opacity = (parseInt(document.getElementById('paintOpacityVal')?.value ?? 100, 10)) / 100;
    const output  = document.getElementById('paintOutput')?.value || 'new';
    const err = output === 'same' ? paintSameLayer(color, opacity) : paintSelection(color, opacity);
    if (err) showStatus('Paint Fill: ' + err);
    else showStatus(output === 'same' ? 'Paint fill applied on same layer.' : 'Paint fill applied on new layer.');
    updateUndoRedoBtns();
});

document.getElementById('deleteSelApplyBtn')?.addEventListener('click', () => {
    const err = deleteSelection();
    if (err) showStatus('Delete: ' + err);
    else showStatus('Selected pixels deleted from active layer.');
    updateUndoRedoBtns();
});

// ─── New Document Dialog ──────────────────────────────────────────────────────
const _ndOverlay   = document.getElementById('newDocOverlay');
const _ndWidth     = document.getElementById('ndWidth');
const _ndHeight    = document.getElementById('ndHeight');
const _ndRes       = document.getElementById('ndResolution');
const _ndResHint   = document.getElementById('ndResHint');
const _ndSummary   = document.getElementById('ndSummary');
const _ndBgLabel   = document.getElementById('ndBgLabel');
const _ndSwatches  = document.getElementById('ndBgSwatches');
const _ndCustomClr = document.getElementById('ndBgCustomColor');

let _ndBg = 'white';   // 'white' | 'black' | 'transparent' | '#rrggbb'

// Map swatch data-bg to display label
const _bgLabels = { white: 'White', black: 'Black', transparent: 'Transparent', custom: 'Custom' };

function _ndBgToHex(bg) {
    if (bg === 'white')       return '#ffffff';
    if (bg === 'black')       return '#000000';
    if (bg === 'transparent') return null;
    return bg;  // already '#rrggbb' for custom
}

function _ndUpdateSummary() {
    const w   = parseInt(_ndWidth.value,  10) || 0;
    const h   = parseInt(_ndHeight.value, 10) || 0;
    const res = _ndRes.value;
    const bgName = _bgLabels[_ndBg] || _ndBg;
    _ndSummary.textContent = `${w} × ${h} px  ·  ${res} PPI  ·  ${bgName}`;
}

function _ndUpdateResHint() {
    const v = parseInt(_ndRes.value, 10);
    if (v <= 72)       _ndResHint.textContent = 'Screen & Web use';
    else if (v <= 150) _ndResHint.textContent = 'Medium quality print';
    else               _ndResHint.textContent = 'High-quality print';
}

// Open the dialog (show + always allow close only if a document is already open)
function _openNdDialog(allowClose) {
    _ndOverlay.classList.add('active');
    document.getElementById('ndCloseBtn').style.display = allowClose ? '' : 'none';
    _ndUpdateSummary();
}

function _closeNdDialog() {
    _ndOverlay.classList.remove('active');
}

// Show dialog on boot (no allowClose — user must create or open)
_openNdDialog(false);

// New button in header — allow close if document already open
document.getElementById('newDocBtn').addEventListener('click', () => {
    _openNdDialog(state.documentOpen);
});

// Close button (only visible when a document is already open)
document.getElementById('ndCloseBtn').addEventListener('click', _closeNdDialog);

// Click backdrop to close (only when a document is open)
_ndOverlay.addEventListener('mousedown', e => {
    if (e.target === _ndOverlay && state.documentOpen) _closeNdDialog();
});

// Escape to close (only when document open)
window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _ndOverlay.classList.contains('active') && state.documentOpen) {
        _closeNdDialog();
    }
});

// Resolution hint update
_ndRes.addEventListener('change', () => { _ndUpdateResHint(); _ndUpdateSummary(); });

// Width / Height live summary
_ndWidth.addEventListener('input',  _ndUpdateSummary);
_ndHeight.addEventListener('input', _ndUpdateSummary);

// Swap W/H
document.getElementById('ndSwapBtn').addEventListener('click', () => {
    const tmp = _ndWidth.value;
    _ndWidth.value  = _ndHeight.value;
    _ndHeight.value = tmp;
    _ndUpdateSummary();
});

// Background swatches
_ndSwatches.querySelectorAll('.nd-swatch').forEach(sw => {
    sw.addEventListener('click', () => {
        const bg = sw.dataset.bg;
        if (bg === 'custom') {
            _ndCustomClr.click();
            return;
        }
        _ndBg = bg;
        _ndSwatches.querySelectorAll('.nd-swatch').forEach(s => s.classList.remove('active'));
        sw.classList.add('active');
        _ndBgLabel.textContent = _bgLabels[bg] || bg;
        _ndUpdateSummary();
    });
});

_ndCustomClr.addEventListener('input', () => {
    _ndBg = _ndCustomClr.value;   // '#rrggbb'
    _ndSwatches.querySelectorAll('.nd-swatch').forEach(s => s.classList.remove('active'));
    _ndSwatches.querySelector('[data-bg="custom"]').classList.add('active');
    _ndBgLabel.textContent = `Custom (${_ndBg})`;
    _ndUpdateSummary();
});

// Preset tabs
document.querySelectorAll('.nd-tab').forEach(tab => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.nd-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        document.querySelectorAll('.nd-preset-grid').forEach(p => p.style.display = 'none');
        document.querySelector(`.nd-preset-grid[data-panel="${tab.dataset.tab}"]`).style.display = 'grid';
    });
});

// Preset click → fill in width/height/resolution/bg
document.querySelectorAll('.nd-preset').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.nd-preset').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');

        _ndWidth.value  = btn.dataset.w;
        _ndHeight.value = btn.dataset.h;
        _ndRes.value    = btn.dataset.res;
        _ndUpdateResHint();

        // Set background swatch
        const presetBg = btn.dataset.bg || 'white';
        _ndBg = presetBg === 'transparent' ? 'transparent'
              : presetBg === 'black'       ? 'black'
              : 'white';
        _ndSwatches.querySelectorAll('.nd-swatch').forEach(s => s.classList.remove('active'));
        const target = _ndSwatches.querySelector(`[data-bg="${_ndBg}"]`);
        if (target) target.classList.add('active');
        _ndBgLabel.textContent = _bgLabels[_ndBg] || _ndBg;

        _ndUpdateSummary();
    });
});

// Create button
document.getElementById('ndCreateBtn').addEventListener('click', () => {
    const w   = Math.max(1, Math.min(16000, parseInt(_ndWidth.value,  10) || 1920));
    const h   = Math.max(1, Math.min(16000, parseInt(_ndHeight.value, 10) || 1080));
    const res = parseInt(_ndRes.value, 10) || 72;
    const bg  = _ndBgToHex(_ndBg);

    _closeNdDialog();
    openDocument(w, h, bg, res);

    // Activate default tool (wand) now that we have a document
    document.getElementById('tool-wand').checked = true;
    state.setCurrentTool('wand');
    document.body.classList.remove('no-document');
    updateUIContext('wand');
    updateUndoRedoBtns();
    showStatus(`New document created: ${w}×${h}px @ ${res} PPI`);
});

// ─── Tool radio changes ───────────────────────────────────────────────────────
document.querySelectorAll('input[name="tool"]').forEach(radio => {
    radio.addEventListener('change', e => {
        if (!e.target.checked) return;
        if (e.target.value === 'none') return;   // no-document placeholder, ignore

        // Cancel any in-progress move drag when switching tools
        if (state.currentTool === 'move' || state.currentTool === 'transform') {
            moveTool_cancel();
            document.body.classList.remove('move-dragging');
            document.body.classList.remove('tool-transform');
            if (state.currentTool === 'transform') {
                transformTool_commit();   // commit any pending transform on tool switch
                transformTool_deactivate();
            }
        }

        state.setCurrentTool(e.target.value);

        // Deactivate crop when switching away
        if (isCropActive() && e.target.value !== 'crop') {
            deactivateCrop(true);
        }

        if (e.target.value === 'crop') {
            activateCrop();
        }

        if (e.target.value === 'transform') {
            transformTool_activate();
        }

        // Hide fill bar when switching to non-selection tools
        const _selTools = ['wand','quick','rect-marquee','lasso','marquee','smart','ai'];
        if (!_selTools.includes(e.target.value)) {
            closeGenFill();
        }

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

// ─── Overlay icon buttons — sync to hidden #overlayStyle select ───────────────
document.querySelectorAll('.overlay-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.overlay-btn').forEach(b => b.classList.remove('active-overlay'));
        btn.classList.add('active-overlay');
        const sel = document.getElementById('overlayStyle');
        if (sel) sel.value = btn.dataset.overlay;
    });
});

// ─── Reselect ─────────────────────────────────────────────────────────────────
document.getElementById('reselectBtn')?.addEventListener('click', () => {
    if (!state.documentOpen) return;
    if (!reselectLast()) showStatus('⚠ No previous selection to restore.');
    else showStatus('Selection restored.');
});

// ─── Modify Selection dropdown ────────────────────────────────────────────────
const _modifyBtn   = document.getElementById('modifySelBtn');
const _modifyPanel = document.getElementById('modifySelPanel');
const _modifyAmt   = document.getElementById('selModifyAmt');
const _modifyAmtV  = document.getElementById('selModifyAmtVal');

// Move panel to body so it escapes all overflow:hidden/auto ancestor clipping
if (_modifyPanel) document.body.appendChild(_modifyPanel);

function _positionModifyPanel() {
    if (!_modifyBtn || !_modifyPanel) return;

    // IMPORTANT: measure only after the panel is rendered. offsetWidth/offsetHeight
    // are unreliable while display:none, which previously caused the clamp to use
    // the fallback 200px width even when the real panel was wider.
    const rect = _modifyBtn.getBoundingClientRect();
    const vv = window.visualViewport;
    const viewportW = Math.max(1, Math.min(
        document.documentElement.clientWidth || window.innerWidth,
        vv?.width || window.innerWidth
    ));
    const viewportH = Math.max(1, Math.min(
        document.documentElement.clientHeight || window.innerHeight,
        vv?.height || window.innerHeight
    ));
    const pad = 12;
    const gap = 4;

    _modifyPanel.style.display = 'flex';
    _modifyPanel.style.visibility = 'hidden';
    _modifyPanel.style.left = '0px';
    _modifyPanel.style.top = '0px';
    _modifyPanel.style.right = 'auto';
    _modifyPanel.style.bottom = 'auto';
    _modifyPanel.style.boxSizing = 'border-box';
    _modifyPanel.style.maxWidth = Math.max(1, viewportW - pad * 2) + 'px';

    // Use the actual rendered dimensions, including padding/border.
    const panelWidth = Math.min(
        Math.max(_modifyPanel.offsetWidth, _modifyPanel.scrollWidth, 200),
        viewportW - pad * 2
    );
    const panelHeight = Math.min(
        Math.max(_modifyPanel.offsetHeight, _modifyPanel.scrollHeight, 160),
        viewportH - pad * 2
    );

    // Force an explicit width when the viewport is narrower than the natural panel.
    // This guarantees the right border cannot extend past the viewport.
    _modifyPanel.style.width = panelWidth + 'px';

    let left = rect.left;
    let top = rect.bottom + gap;

    // Clamp horizontally against BOTH sides of the viewport.
    left = Math.max(pad, Math.min(left, viewportW - panelWidth - pad));

    // Prefer below; if there isn't enough vertical room, open above.
    if (top + panelHeight > viewportH - pad) {
        top = rect.top - panelHeight - gap;
    }
    top = Math.max(pad, Math.min(top, viewportH - panelHeight - pad));

    Object.assign(_modifyPanel.style, {
        top: top + 'px',
        left: left + 'px',
        right: 'auto',
        bottom: 'auto',
        maxWidth: Math.max(1, viewportW - pad * 2) + 'px',
        boxSizing: 'border-box',
        display: 'flex',
        visibility: 'visible',
    });
}

// Direct onclick assignment — not addEventListener — avoids any listener ordering issues
if (_modifyBtn) {
    _modifyBtn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        const hidden = window.getComputedStyle(_modifyPanel).display === 'none';
        if (hidden) { _positionModifyPanel(); }
        else        { _modifyPanel.style.display = 'none'; }
    };
}

// Global close: click anywhere outside button or panel
document.addEventListener('click', e => {
    if (!_modifyPanel || _modifyPanel.style.display === 'none') return;
    if (_modifyBtn?.contains(e.target) || _modifyPanel.contains(e.target)) return;
    _modifyPanel.style.display = 'none';
});

// Sync slider ↔ number input
_modifyAmt?.addEventListener('input', () => { if (_modifyAmtV) _modifyAmtV.value = _modifyAmt.value; });
_modifyAmtV?.addEventListener('input', () => {
    const v = Math.max(1, Math.min(50, parseInt(_modifyAmtV.value) || 1));
    _modifyAmtV.value = v;
    if (_modifyAmt) _modifyAmt.value = v;
});

// Expand
document.getElementById('expandSelBtn')?.addEventListener('click', () => {
    if (!state.documentOpen) return;
    const px = parseInt(_modifyAmt?.value || 5);
    const mask = state.globalSelectionMask;
    if (!mask || !mask.some(v => v > 0)) { showStatus('⚠ Make a selection first.'); return; }
    expandMask(px);
    showStatus(`Selection expanded by ${px}px.`);
    _modifyPanel.style.display = 'none';
});

// Contract
document.getElementById('contractSelBtn')?.addEventListener('click', () => {
    if (!state.documentOpen) return;
    const px = parseInt(_modifyAmt?.value || 5);
    const mask = state.globalSelectionMask;
    if (!mask || !mask.some(v => v > 0)) { showStatus('⚠ Make a selection first.'); return; }
    contractMask(px);
    showStatus(`Selection contracted by ${px}px.`);
    _modifyPanel.style.display = 'none';
});

// ─── Reset workspace ──────────────────────────────────────────────────────────
document.getElementById('resetBtn').addEventListener('click', async () => {
    const confirmed = await showConfirm({
        title:    'Reset workspace?',
        message:  'This will clear the image, all selections, undo history, and BG remove results. Cannot be undone.',
        okLabel:  'Reset',
        okDanger: true,
    });
    if (!confirmed) return;

    // Clear all document state
    historyManager.clear();
    state.setGlobalSelectionMask(new Uint8Array(900 * 550));
    state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);
    zoomReset();

    // Reset compare + BG remove
    setCompareActive(false);
    document.getElementById('compareBtn').disabled = true;
    document.getElementById('compareBtn').classList.remove('active-compare');
    clearResult();

    // Return to no-document state — show New Document dialog
    state.setDocumentOpen(false);
    document.body.classList.add('no-document');
    document.getElementById('canvasWorkspace').classList.remove('has-image');
    document.getElementById('tool-none').checked = true;
    state.setCurrentTool('none');
    updateUIContext('none');
    updateUndoRedoBtns();
    closeGenFill();

    // Show dialog (no close allowed — user must create or open)
    _openNdDialog(false);
    showStatus('Workspace reset.');
});

// ─── Image loader (header Open button) ───────────────────────────────────────
// When a document is open → add as new layer. When no document → open as new doc.
dom.imageLoader().addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    if (state.documentOpen) {
        addImageAsLayer(file);
    } else {
        loadImageFile(file);
    }
    // Reset so the same file can be picked again
    e.target.value = '';
});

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
    if (e.relatedTarget === null) _dropOverlay.classList.remove('active');
});
document.addEventListener('drop', e => {
    e.preventDefault();
    _dropOverlay.classList.remove('active');
    const file = e.dataTransfer.files[0];
    if (!file || !file.type.startsWith('image/')) return;
    // If a document is already open → add as new layer, keeping doc dimensions
    // If no document yet → open as new document (auto-size to image)
    if (state.documentOpen) {
        addImageAsLayer(file);
    } else {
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

    // Transform tool: Enter = commit, Escape = cancel
    if (state.currentTool === 'transform') {
        if (e.key === 'Enter') {
            e.preventDefault();
            transformTool_commit();
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            transformTool_cancel();
        }
    }

    // Crop tool: Enter = apply, Escape = cancel
    if (state.currentTool === 'crop') {
        if (e.key === 'Enter') {
            e.preventDefault();
            deactivateCrop(true);
            const wandRadio = document.getElementById('tool-wand');
            if (wandRadio) { wandRadio.checked = true; wandRadio.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            deactivateCrop(false);
            const wandRadio = document.getElementById('tool-wand');
            if (wandRadio) { wandRadio.checked = true; wandRadio.dispatchEvent(new Event('change', { bubbles: true })); }
        }
    }

    // Tool shortcuts (only when a document is open, no modifier keys)
    if (state.documentOpen && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'v' || e.key === 'V') {
            const moveRadio = document.getElementById('tool-move');
            if (moveRadio && !moveRadio.checked) {
                moveRadio.checked = true;
                moveRadio.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (e.key === 't' || e.key === 'T') {
            const tfRadio = document.getElementById('tool-transform');
            if (tfRadio && !tfRadio.checked) {
                tfRadio.checked = true;
                tfRadio.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        if (e.key === 'c' || e.key === 'C') {
            // Only activate crop if not typing in an input
            const tag = document.activeElement?.tagName;
            if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
                const cropRadio = document.getElementById('tool-crop');
                if (cropRadio && !cropRadio.checked) {
                    cropRadio.checked = true;
                    cropRadio.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
        }
    }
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
const canvasContainer = document.querySelector('.canvas-container');

function isSelectionTool() {
    return ['wand', 'quick', 'rect-marquee', 'lasso', 'marquee', 'smart', 'ai'].includes(state.currentTool);
}

function beginSelectionDrag(e) {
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
        let paintType;
        if (e.shiftKey) paintType = 'fg';
        else if (e.altKey) paintType = 'bg';
        else if (state.currentMode === 'subtract') paintType = 'bg';
        else if (state.currentMode === 'add') paintType = 'fg';
        else paintType = dom.aiHintMode().value;
        state.setAiPaintType(paintType);
        state.setAiPainting(true);
        state.setAiLastPoint({ ...pos });
        if (!e.shiftKey && !e.altKey && dom.aiHintMode().value === 'fg' && !e.ctrlKey && state.currentMode === 'replace')
            state.setAiHints([{ x: pos.x, y: pos.y, type: 'fg' }]);
        else
            state.setAiHints([...state.aiHints, { x: pos.x, y: pos.y, type: paintType }]);
    }
}

function updateSelectionDrag(e) {
    const pos = clientToCanvas(e.clientX, e.clientY);
    state.setDragEnd(pos);
    if (state.currentTool === 'quick') {
        const last = state.quickStrokePoints[state.quickStrokePoints.length - 1];
        if (last) {
            const dx = pos.x - last.x, dy = pos.y - last.y;
            if (dx*dx + dy*dy >= 64) state.setQuickStrokePoints([...state.quickStrokePoints, { ...pos }]);
        }
    }
    if (state.currentTool === 'lasso' && state.lassoActive) {
        const last = state.lassoPoints[state.lassoPoints.length - 1];
        if (last) {
            const dx = pos.x - last.x, dy = pos.y - last.y;
            if (dx*dx + dy*dy >= 9) state.setLassoPoints([...state.lassoPoints, { ...pos }]);
        }
    }
    if (state.currentTool === 'ai' && state.aiPainting) {
        const dx = pos.x - state.aiLastPoint.x, dy = pos.y - state.aiLastPoint.y;
        if (dx*dx + dy*dy >= 100) {
            state.setAiHints([...state.aiHints, { x: pos.x, y: pos.y, type: state.aiPaintType }]);
            state.setAiLastPoint({ ...pos });
        }
    }
}

function finishSelectionDrag(e) {
    if (!state.isDragging || !isSelectionTool()) return;
    state.setIsDragging(false);
    const pos = clientToCanvas(e.clientX, e.clientY);
    state.setDragEnd(pos);
    const tol = parseInt(dom.toleranceInput().value, 10);

    if (state.currentTool === 'wand') {
        const px = Math.max(0, Math.min(state.dragStart.x, state.canvasWidth - 1));
        const py = Math.max(0, Math.min(state.dragStart.y, state.canvasHeight - 1));
        applyMaskOperation(computeMagicWandMask(px, py, tol, dom.contiguousCheck().checked), state.currentMode);
    } else if (state.currentTool === 'quick') {
        const pts = state.quickStrokePoints.length ? state.quickStrokePoints : [{ ...pos }];
        applyMaskOperation(computeQuickSelectionMask(pts, parseInt(dom.brushSize().value, 10)), state.currentMode);
        state.setQuickStrokePoints([]);
    } else if (state.currentTool === 'rect-marquee') {
        let rx = Math.min(state.dragStart.x, pos.x), ry = Math.min(state.dragStart.y, pos.y);
        let rw = Math.abs(pos.x - state.dragStart.x), rh = Math.abs(pos.y - state.dragStart.y);
        if (e.shiftKey) { const size = Math.min(rw, rh); rw = size; rh = size; }
        if (rw > 0 && rh > 0) applyMaskOperation(computeRectMarqueeMask(rx, ry, rw, rh), state.currentMode);
    } else if (state.currentTool === 'lasso') {
        state.setLassoActive(false);
        if (state.lassoPoints.length >= 3) applyMaskOperation(computeLassoMask(state.lassoPoints), state.currentMode);
        state.setLassoPoints([]);
    } else if (state.currentTool === 'marquee') {
        const r = { x: Math.min(state.dragStart.x, pos.x), y: Math.min(state.dragStart.y, pos.y), w: Math.abs(pos.x - state.dragStart.x), h: Math.abs(pos.y - state.dragStart.y) };
        applyMaskOperation(extractObjectBoundaryMask(r), state.currentMode);
    } else if (state.currentTool === 'smart') {
        const r = { x: Math.min(state.dragStart.x, pos.x), y: Math.min(state.dragStart.y, pos.y), w: Math.abs(pos.x - state.dragStart.x), h: Math.abs(pos.y - state.dragStart.y) };
        showStatus('Analyzing...');
        setTimeout(() => { applyMaskOperation(smartObjectSelect(r), state.currentMode); showStatus('Smart Object selection complete.'); }, 0);
    } else if (state.currentTool === 'ai') {
        state.setAiPainting(false);
        if (state.aiPaintType === 'bg' && state.aiHints.filter(h => h.type === 'bg').length > 0) {
            const bgPts = state.aiHints.filter(h => h.type === 'bg');
            const subtractMask = computeQuickSelectionMask(bgPts, 12);
            setModeVisually('subtract');
            applyMaskOperation(subtractMask, 'subtract');
        } else if (state.aiHints.length) {
            runAiSelect(state.aiHints.slice());
        }
    }
}

canvasContainer.addEventListener('mousedown', e => {
    if (!state.documentOpen || !isSelectionTool() || e.button !== 0) return;
    if (e.target.closest('button,input,select,textarea')) return;
    beginSelectionDrag(e);
    e.preventDefault();
});

window.addEventListener('mousemove', e => {
    if (state.isDragging && isSelectionTool()) updateSelectionDrag(e);
});

window.addEventListener('mouseup', e => {
    if (state.isDragging && isSelectionTool()) finishSelectionDrag(e);
});

let _spacePanning  = false;
let _panAnchor     = null;

window.addEventListener('keydown', e => {
    if (e.code === 'Space' && !e.repeat) {
        // Don't steal space from text inputs / textareas
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
        _spacePanning = true;
        imgCanvas.style.cursor = 'grab';
        e.preventDefault();
    }
});
window.addEventListener('keyup', e => {
    if (e.code === 'Space') {
        _spacePanning = false;
        _panAnchor    = null;
        // Restore correct cursor for current tool
        if (state.currentTool === 'ai')   imgCanvas.style.cursor = 'cell';
        else if (state.currentTool === 'move') imgCanvas.style.cursor = 'move';
        else imgCanvas.style.cursor = 'crosshair';
    }
});

// ── Global mouseup/mousemove: handle drags that end outside the canvas ──────
window.addEventListener('mousemove', e => {
    if (isMoveDragging()) {
        moveTool_mousemove(clientToCanvas(e.clientX, e.clientY), e);
    } else if (isTransformDragging()) {
        transformTool_mousemove(clientToCanvas(e.clientX, e.clientY), e);
    }
});
window.addEventListener('mouseup', e => {
    if (isMoveDragging()) {
        moveTool_mouseup(clientToCanvas(e.clientX, e.clientY), e);
        document.body.classList.remove('move-dragging');
    } else if (isTransformDragging()) {
        transformTool_mouseup(clientToCanvas(e.clientX, e.clientY), e);
    }
});

document.querySelector('.canvas-container').addEventListener('wheel', e => {
    e.preventDefault();
    if (!state.documentOpen) return;
    const delta  = e.deltaY < 0 ? 1 : -1;
    const factor = delta > 0 ? 1.12 : 1 / 1.12;
    zoomTo(state.zoom * factor, e.clientX, e.clientY);
}, { passive: false });

imgCanvas.addEventListener('mousedown', e => {
    if (!state.documentOpen) return;
    if (e.button === 1 || _spacePanning) {
        _panAnchor = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
        imgCanvas.style.cursor = 'grabbing';
        e.preventDefault();
        return;
    }

    // ── Move tool ────────────────────────────────────────────────────────────
    if (state.currentTool === 'move') {
        const pos = clientToCanvas(e.clientX, e.clientY);
        moveTool_mousedown(pos, e);
        document.body.classList.add('move-dragging');
        return;
    }

    // ── Transform tool ───────────────────────────────────────────────────────
    if (state.currentTool === 'transform') {
        const pos = clientToCanvas(e.clientX, e.clientY);
        transformTool_mousedown(pos, e);
        return;
    }

    // ── Crop tool ─────────────────────────────────────────────────────────────
    if (state.currentTool === 'crop') {
        cropTool_mousedown(clientToCanvas(e.clientX, e.clientY));
        return;
    }

    // Selection tools are handled by canvasContainer + window so drags can
    // start/end outside the document without losing the original coordinates.
    if (isSelectionTool()) return;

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
    if (!state.documentOpen) return;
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

    // ── Move tool ────────────────────────────────────────────────────────────
    if (state.currentTool === 'move') {
        moveTool_mousemove(clientToCanvas(e.clientX, e.clientY), e);
        return;
    }

    // ── Transform tool ───────────────────────────────────────────────────────
    if (state.currentTool === 'transform') {
        transformTool_mousemove(clientToCanvas(e.clientX, e.clientY), e);
        return;
    }

    // ── Crop tool ─────────────────────────────────────────────────────────────
    if (state.currentTool === 'crop') {
        cropTool_mousemove(clientToCanvas(e.clientX, e.clientY), imgCanvas);
        return;
    }

    if (state.currentTool === 'ai') {
        if (e.shiftKey)    imgCanvas.title = 'Foreground hint (Shift+drag)';
        else if (e.altKey) imgCanvas.title = 'Background hint (Alt+drag)';
        else               imgCanvas.title = 'Click to seed subject';
    }

    if (!state.isDragging) return;
    if (isSelectionTool()) return;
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
    if (!state.documentOpen) return;
    if (_panAnchor) {
        _panAnchor = null;
        imgCanvas.style.cursor = _spacePanning ? 'grab' : (state.currentTool === 'ai' ? 'cell' : 'crosshair');
        return;
    }

    // ── Move tool ────────────────────────────────────────────────────────────
    if (state.currentTool === 'move') {
        moveTool_mouseup(clientToCanvas(e.clientX, e.clientY), e);
        document.body.classList.remove('move-dragging');
        return;
    }

    // ── Transform tool ───────────────────────────────────────────────────────
    if (state.currentTool === 'transform') {
        transformTool_mouseup(clientToCanvas(e.clientX, e.clientY), e);
        return;
    }

    // ── Crop tool ─────────────────────────────────────────────────────────────
    if (state.currentTool === 'crop') {
        cropTool_mouseup();
        return;
    }
    if (isSelectionTool()) return;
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

// ─── Layer bounds toggle ──────────────────────────────────────────────────────
document.getElementById('showBoundsCheck').addEventListener('change', e => {
    state.setShowLayerBounds(e.target.checked);
});

// ─── Align buttons ────────────────────────────────────────────────────────────
document.querySelectorAll('.align-btn').forEach(btn => {
    btn.addEventListener('click', () => alignLayer(btn.dataset.align));
});

// ─── Fit / Fill / Reset transform ────────────────────────────────────────────
document.getElementById('fitLayerBtn').addEventListener('click',  () => fitFillLayer('fit'));
document.getElementById('fillLayerBtn').addEventListener('click', () => fitFillLayer('fill'));
document.getElementById('resetTfBtn').addEventListener('click',   resetLayerTransform);

// ─── Transform tool — Flip / Apply / Cancel / Proportional ───────────────────
document.getElementById('tfProportionalCheck').addEventListener('change', e => {
    state.setTransformProportional(e.target.checked);
});
document.getElementById('flipHBtn').addEventListener('click',    transformTool_flipH);
document.getElementById('flipVBtn').addEventListener('click',    transformTool_flipV);
document.getElementById('tfCommitBtn').addEventListener('click', transformTool_commit);
document.getElementById('tfCancelBtn').addEventListener('click', () => {
    transformTool_cancel();
    const moveRadio = document.getElementById('tool-move');
    if (moveRadio) { moveRadio.checked = true; moveRadio.dispatchEvent(new Event('change', { bubbles: true })); }
});

// ─── Crop tool buttons ────────────────────────────────────────────────────────
document.getElementById('cropApplyBtn').addEventListener('click', () => {
    deactivateCrop(true);
    const wandRadio = document.getElementById('tool-wand');
    if (wandRadio) { wandRadio.checked = true; wandRadio.dispatchEvent(new Event('change', { bubbles: true })); }
});
document.getElementById('cropCancelBtn').addEventListener('click', () => {
    deactivateCrop(false);
    const wandRadio = document.getElementById('tool-wand');
    if (wandRadio) { wandRadio.checked = true; wandRadio.dispatchEvent(new Event('change', { bubbles: true })); }
});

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

// Guard: bgrm elements may be null if the tool is not in the bar
if (bgrmDot && bgrmLabel && bgrmRunBtn && bgrmStartBtn && bgrmRetryBtn) {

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
    const modelId = document.getElementById('bgrmModel')?.value || 'u2net';
    bgrmRunBtn.disabled           = true;
    if (bgrmProgress) bgrmProgress.style.display    = 'block';
    if (bgrmProgressFill) bgrmProgressFill.style.width  = '0%';
    if (bgrmProgressLabel) bgrmProgressLabel.style.color = 'var(--text-dim)';

    await runBgRemove({
        modelId,
        onProgress(msg, pct) {
            if (bgrmProgressFill) bgrmProgressFill.style.width  = pct + '%';
            if (bgrmProgressLabel) bgrmProgressLabel.textContent = msg;
            showStatus(msg);
        },
        async onDone(blob) {
            if (bgrmProgressFill) bgrmProgressFill.style.width  = '100%';
            if (bgrmProgressLabel) { bgrmProgressLabel.textContent = '✓ Done'; bgrmProgressLabel.style.color = '#7ec87e'; }
            await drawResultOnCanvas();
            bgrmRunBtn.disabled = false;
            _syncCompareBtn();
            showStatus('Background removed — result on new layer. Original preserved beneath.');
        },
        onError(msg) {
            if (bgrmProgressFill) bgrmProgressFill.style.width  = '0%';
            if (bgrmProgressLabel) { bgrmProgressLabel.textContent = '✗ ' + msg; bgrmProgressLabel.style.color = '#ef4444'; }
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
        if (e.target.value !== 'bgrm' && bgrmProgress) {
            bgrmProgress.style.display    = 'none';
            if (bgrmProgressFill) bgrmProgressFill.style.width  = '0%';
            if (bgrmProgressLabel) bgrmProgressLabel.textContent = '';
        }
    });
});

} // end bgrm guard

// ─── Export button + menu ─────────────────────────────────────────────────────
const exportBtn         = document.getElementById('exportBtn');
const exportMenu        = document.getElementById('exportMenu');
const exportBgSelect    = document.getElementById('exportBgSelect');
const exportBgColor     = document.getElementById('exportBgColor');
const exportDownloadBtn = document.getElementById('exportDownloadBtn');
const exportStatusLine  = document.getElementById('exportStatusLine');
let   exportFormat      = 'png';
let   exportScope       = 'document';   // 'document' | 'layer'

exportBtn.addEventListener('click', e => {
    e.stopPropagation();
    exportMenu.style.display = exportMenu.style.display === 'none' ? 'block' : 'none';
});

document.addEventListener('click', () => { exportMenu.style.display = 'none'; });
exportMenu.addEventListener('click', e => e.stopPropagation());

// Scope toggle
document.querySelectorAll('.export-scope-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.export-scope-btn').forEach(b => b.classList.remove('active-fmt'));
        btn.classList.add('active-fmt');
        exportScope = btn.dataset.scope;
        exportStatusLine.textContent = '';
    });
});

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
    const opts = { format: exportFormat, bgValue: exportBgSelect.value, bgColorHex: exportBgColor.value };
    try {
        if (exportScope === 'layer') {
            await exportActiveLayer(opts);
        } else if (hasResult()) {
            await exportResult(opts);
        } else {
            await exportCanvas(opts);
        }
        exportStatusLine.textContent = 'Downloaded ✓';
        exportStatusLine.style.color = '#7ec87e';
    } catch (err) {
        exportStatusLine.textContent = '✗ ' + err.message;
        exportStatusLine.style.color = '#ef4444';
    }
});
