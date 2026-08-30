/**
 * ui.js — UI synchronization layer.
 * Owns reading/writing control values, enabling/disabling buttons,
 * mode/tool visibility, status messages, and progress indicators.
 * No image-processing algorithms here.
 *
 * Phase 2A: updateUndoRedoBtns() now derives button state exclusively from
 * historyManager.canUndo() / canRedo(). The legacy stack imports are gone.
 */

import { setCurrentMode } from './state.js';
import { historyManager } from './history.js';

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
    bgrm:           'Load an image, then click ▶ Remove BG. Use Export to download the result.',
    crop:           'Drag the handles to crop or expand the canvas. Enter to apply, Escape to cancel.',
    cutout:         'Make a selection, then click "Cut to New Layer" to extract the pixels.',
    paint:          'Make a selection, pick a color, then click "Fill Selection" to paint it on a new layer.',
    'delete-sel':   'Make a selection, then click "Delete Selected Pixels" to erase them from the active layer.',
};

// ─── Tool display names (shown in options bar badge) ──────────────────────────
const TOOL_NAMES = {
    wand:           '✦ Magic Wand',
    quick:          '✦ Quick Selection',
    'rect-marquee': '✦ Rect Marquee',
    lasso:          '✦ Lasso',
    marquee:        '✦ Object Marquee',
    smart:          '✦ Smart Object',
    ai:             '✦ AI Select',
    bgrm:           '✂ BG Remove',
    crop:           '✂ Crop',
    cutout:         '✂ Cutout',
    paint:          '🎨 Paint Fill',
    'delete-sel':   '🗑 Delete',
};

// ─── Tool/mode UI context update ──────────────────────────────────────────────
export function updateUIContext(tool) {
    const optionsBar      = dom.optionsBar();
    const canvasWorkspace = dom.canvasWorkspace();
    const imageCanvas     = dom.imageCanvas();

    // ── No-document state: hide all options, clear badge, default cursor ──
    if (tool === 'none') {
        dom.optGroups().forEach(group => group.classList.remove('visible'));
        optionsBar.classList.remove('ai-active');
        canvasWorkspace.classList.remove('ai-ready');
        imageCanvas.style.cursor = 'default';
        dom.statusText().textContent = 'Create a new document or open an image to get started.';
        const badge = document.getElementById('toolNameBadge');
        if (badge) { badge.textContent = ''; badge.style.color = ''; badge.style.background = ''; badge.style.borderColor = ''; }
        return;
    }

    // ── Move tool: hide selection options, set move cursor ────────────────
    if (tool === 'move' || tool === 'transform') {
        dom.optGroups().forEach(group => {
            const tools = group.dataset.tools ? group.dataset.tools.split(',') : [];
            group.classList.toggle('visible', tools.includes(tool) || tools.includes('move,transform') || (tools.includes('move') && tools.includes('transform')));
        });
        optionsBar.classList.remove('ai-active');
        canvasWorkspace.classList.remove('ai-ready');

        if (tool === 'move') {
            imageCanvas.style.cursor = 'move';
            document.body.classList.add('tool-move');
            document.body.classList.remove('tool-transform');
            dom.statusText().textContent = 'Drag to move active layer · Shift=axis lock · Ctrl=duplicate';
        } else {
            imageCanvas.style.cursor = 'default';
            document.body.classList.remove('tool-move');
            document.body.classList.add('tool-transform');
            dom.statusText().textContent = 'Free Transform: use the align/fit/fill controls, or Phase 2 handles.';
        }

        // Update the badge text
        const badge = document.getElementById('moveToolBadge');
        if (badge) {
            badge.textContent = tool === 'move' ? '✦ MOVE' : '✦ TRANSFORM';
            badge.style.color       = tool === 'move' ? '#a0b4ff' : '#c4a0ff';
            badge.style.background  = tool === 'move' ? 'rgba(40,40,80,0.6)' : 'rgba(50,30,80,0.6)';
            badge.style.borderColor = tool === 'move' ? '#4a5a9a' : '#7a4a9a';
        }

        // Make move/transform opt-groups visible
        dom.optGroups().forEach(group => {
            const tools = group.dataset.tools ? group.dataset.tools.split(',') : [];
            if (tools.includes('move') && tools.includes('transform')) group.classList.add('visible');
            else if (tools.includes(tool)) group.classList.add('visible');
        });

        return;
    }

    // Clear move/transform body classes for all non-move/transform tools
    document.body.classList.remove('tool-move');
    document.body.classList.remove('tool-transform');

    dom.optGroups().forEach(group => {
        const tools = group.dataset.tools ? group.dataset.tools.split(',') : [];
        group.classList.toggle('visible', tools.includes(tool));
    });

    const badge = document.getElementById('toolNameBadge');
    if (badge) {
        badge.textContent = TOOL_NAMES[tool] || tool;
        const isBgrm = tool === 'bgrm';
        const isAi   = tool === 'ai';
        const isCrop = tool === 'crop';
        badge.style.color       = isBgrm || isAi ? '#7ec87e' : isCrop ? '#f59e0b' : 'var(--text-dim)';
        badge.style.background  = isBgrm || isAi ? 'rgba(30,58,30,0.6)' : isCrop ? 'rgba(80,50,0,0.5)' : 'rgba(255,255,255,0.06)';
        badge.style.borderColor = isBgrm || isAi ? '#2d5a2d' : isCrop ? '#78450a' : 'var(--border-color)';
    }

    if (tool === 'ai') {
        optionsBar.classList.add('ai-active');
        canvasWorkspace.classList.add('ai-ready');
    } else {
        optionsBar.classList.remove('ai-active');
        canvasWorkspace.classList.remove('ai-ready');
    }

    imageCanvas.style.cursor = tool === 'rect-marquee' ? 'nw-resize' : 'crosshair';
    dom.statusText().textContent = STATUS_HINTS[tool] || '';
}

// ─── Undo/Redo button states ───────────────────────────────────────────────────
/**
 * Derives enabled state exclusively from historyManager.
 * This is the single source of truth — no stack lengths are checked elsewhere.
 */
export function updateUndoRedoBtns() {
    const u = dom.undoBtn();
    const r = dom.redoBtn();
    if (!u || !r) return;
    u.disabled = !historyManager.canUndo();
    r.disabled = !historyManager.canRedo();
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

    // Paint opacity sync
    const paintOpacityRange = document.getElementById('paintOpacity');
    const paintOpacityVal   = document.getElementById('paintOpacityVal');
    if (paintOpacityRange && paintOpacityVal) {
        paintOpacityRange.addEventListener('input', e => { paintOpacityVal.value = e.target.value; });
        paintOpacityVal.addEventListener('input',   e => { paintOpacityRange.value = e.target.value; });
    }
}

// ─── Custom confirm dialog ────────────────────────────────────────────────────
export function showConfirm({ title = 'Are you sure?', message = '', okLabel = 'OK', okDanger = false } = {}) {
    return new Promise(resolve => {
        const overlay   = document.getElementById('confirmOverlay');
        const titleEl   = document.getElementById('confirmTitle');
        const msgEl     = document.getElementById('confirmMsg');
        const okBtn     = document.getElementById('confirmOkBtn');
        const cancelBtn = document.getElementById('confirmCancelBtn');

        titleEl.textContent         = title;
        msgEl.textContent           = message;
        okBtn.textContent           = okLabel;
        okBtn.style.background      = okDanger ? '#ef4444' : 'var(--accent)';
        okBtn.style.borderColor     = okDanger ? '#ef4444' : 'var(--accent)';
        overlay.style.display       = 'flex';

        function cleanup(result) {
            overlay.style.display = 'none';
            okBtn.removeEventListener('click', onOk);
            cancelBtn.removeEventListener('click', onCancel);
            overlay.removeEventListener('mousedown', onBdClick);
            document.removeEventListener('keydown', onKey);
            resolve(result);
        }

        const onOk      = () => cleanup(true);
        const onCancel  = () => cleanup(false);
        const onBdClick = e => { if (e.target === overlay) cleanup(false); };
        const onKey     = e => {
            if (e.key === 'Enter')  { e.preventDefault(); cleanup(true); }
            if (e.key === 'Escape') { e.preventDefault(); cleanup(false); }
        };

        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        overlay.addEventListener('mousedown', onBdClick);
        document.addEventListener('keydown', onKey);
        setTimeout(() => cancelBtn.focus(), 50);
    });
}
