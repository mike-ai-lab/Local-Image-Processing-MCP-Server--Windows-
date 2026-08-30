/**
 * ui.js — UI synchronization layer.
 * Owns reading/writing control values, enabling/disabling buttons,
 * mode/tool visibility, status messages, and progress indicators.
 * No image-processing algorithms here.
 */

import { setCurrentMode, undoStack, redoStack } from './state.js';

// ─── DOM references ───────────────────────────────────────────────────────────
export const dom = {
    optionsBar:       () => document.getElementById('optionsBar'),
    optGroups:        () => document.querySelectorAll('.opt-group'),
    statusText:       () => document.getElementById('statusText'),
    pixelStats:       () => document.getElementById('pixelStats'),
    undoBtn:          () => document.getElementById('undoBtn'),
    redoBtn:          () => document.getElementById('redoBtn'),
    toleranceInput:   () => document.getElementById('toleranceInput'),
    toleranceRange:   () => document.getElementById('toleranceRange'),
    contiguousCheck:  () => document.getElementById('contiguousCheck'),
    brushSize:        () => document.getElementById('brushSize'),
    brushSizeInput:   () => document.getElementById('brushSizeInput'),
    aiSensitivity:    () => document.getElementById('aiSensitivity'),
    aiSensitivityVal: () => document.getElementById('aiSensitivityVal'),
    aiRefineEdge:     () => document.getElementById('aiRefineEdge'),
    aiHintMode:       () => document.getElementById('aiHintMode'),
    aiRecomputeBtn:   () => document.getElementById('aiRecomputeBtn'),
    aiClearHintsBtn:  () => document.getElementById('aiClearHintsBtn'),
    aiProgress:       () => document.getElementById('aiProgress'),
    aiProgressFill:   () => document.getElementById('aiProgressFill'),
    overlayStyle:     () => document.getElementById('overlayStyle'),
    imageLoader:      () => document.getElementById('imageLoader'),
    canvasWorkspace:  () => document.getElementById('canvasWorkspace'),
    imageCanvas:      () => document.getElementById('imageCanvas'),
};

// ─── Status hint strings per tool ─────────────────────────────────────────────
const STATUS_HINTS = {
    wand:           'Click on the image to select color regions using Magic Wand.',
    quick:          'Click and drag to paint a selection — stops automatically at edges.',
    'rect-marquee': 'Drag to draw a rectangular selection. Hold Shift to constrain to a square.',
    lasso:          'Click and drag to draw a freeform selection path. Release to close.',
    marquee:        'Drag a rectangle around any object to auto-select its region.',
    smart:          'Drag a rectangle around an object — Smart Object uses color clustering to isolate it.',
    ai:             'Click the subject to seed AI selection. Then Shift+drag to add FG hints, Alt+drag for BG hints.',
    bgrm:           'Load an image, then click ▶ Remove BG. Use Export to download the result.'
};

// ─── Tool/mode UI context update ──────────────────────────────────────────────
export function updateUIContext(tool) {
    const optionsBar = dom.optionsBar();
    const canvasWorkspace = dom.canvasWorkspace();
    const imageCanvas = dom.imageCanvas();

    // Show/hide option groups based on active tool
    dom.optGroups().forEach(group => {
        const tools = group.dataset.tools.split(',');
        group.classList.toggle('visible', tools.includes(tool));
    });

    // AI theme
    if (tool === 'ai') {
        optionsBar.classList.add('ai-active');
        canvasWorkspace.classList.add('ai-ready');
    } else {
        optionsBar.classList.remove('ai-active');
        canvasWorkspace.classList.remove('ai-ready');
    }

    // Cursor
    imageCanvas.style.cursor = tool === 'rect-marquee' ? 'nw-resize' : 'crosshair';

    // Status hint
    dom.statusText().textContent = STATUS_HINTS[tool] || '';
}

// ─── Undo/Redo button states ───────────────────────────────────────────────────
export function updateUndoRedoBtns() {
    const u = dom.undoBtn();
    const r = dom.redoBtn();
    u.disabled = undoStack.length === 0;
    r.disabled = redoStack.length === 0;
    u.style.opacity = u.disabled ? '0.4' : '1';
    r.style.opacity = r.disabled ? '0.4' : '1';
}

// ─── Mode radio sync ──────────────────────────────────────────────────────────
export function setModeVisually(modeStr) {
    setCurrentMode(modeStr);
    const rb = document.getElementById('mode-' + modeStr);
    if (rb) rb.checked = true;
}

// ─── Pixel stats display ──────────────────────────────────────────────────────
export function showPixelStats(text) {
    dom.pixelStats().textContent = text;
}

export function showStatus(text) {
    dom.statusText().textContent = text;
}

// ─── AI progress bar ──────────────────────────────────────────────────────────
export function showAiProgress(pct) {
    dom.aiProgress().style.display = 'block';
    dom.aiProgressFill().style.width = pct + '%';
}

export function hideAiProgress() {
    dom.aiProgress().style.display = 'none';
}

// ─── Canvas pointer events (block during AI processing) ───────────────────────
export function setCanvasPointerEvents(enabled) {
    dom.imageCanvas().style.pointerEvents = enabled ? '' : 'none';
}

// ─── Input range/number sync wiring ───────────────────────────────────────────
export function wireInputSync() {
    dom.toleranceRange().addEventListener('input', e => { dom.toleranceInput().value = e.target.value; });
    dom.toleranceInput().addEventListener('input', e => { dom.toleranceRange().value = e.target.value; });
    dom.brushSize().addEventListener('input', e => { dom.brushSizeInput().value = e.target.value; });
    dom.brushSizeInput().addEventListener('input', e => { dom.brushSize().value = e.target.value; });
    dom.aiSensitivity().addEventListener('input', e => { dom.aiSensitivityVal().value = e.target.value; });
    dom.aiSensitivityVal().addEventListener('input', e => { dom.aiSensitivity().value = e.target.value; });
}
