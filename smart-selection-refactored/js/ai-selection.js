/**
 * ai-selection.js — AI selection orchestration.
 * Owns worker lifecycle, hint management, progress handling,
 * and communication between state, ui, and ai-worker.js.
 */

import * as state from './state.js';
import { dom, showStatus, showAiProgress, hideAiProgress, setCanvasPointerEvents, updateUIContext } from './ui.js';
import { applyMaskOperation, computeQuickSelectionMask } from './selection.js';
import { getSelectionSourcePixels } from './renderer.js';

// ─── Spawn the external worker ────────────────────────────────────────────────
function spawnAiWorker() {
    return new Worker('./js/ai-worker.js');
}

// ─── Run AI segmentation ──────────────────────────────────────────────────────
export function runAiSelect() {
    if (!state.globalSelectionMask) return;

    const fgHints = state.aiHints.filter(h => h.type === 'fg');
    const bgHints = state.aiHints.filter(h => h.type === 'bg');

    if (fgHints.length === 0) {
        showStatus('Click on the subject first to place a foreground seed.');
        return;
    }

    if (state.aiWorker) { state.aiWorker.terminate(); state.setAiWorker(null); }

    showAiProgress(0);
    setCanvasPointerEvents(false);
    showStatus('AI segmenting…');

    // Get pixel data from the active raster layer (authoritative pixel source)
    const imgData = getSelectionSourcePixels();
    if (!imgData) {
        showStatus('No image loaded — load an image first.');
        hideAiProgress();
        setCanvasPointerEvents(true);
        return;
    }
    const pixels = new Uint8ClampedArray(imgData.data);
    const width  = imgData.width;
    const height = imgData.height;

    const worker = spawnAiWorker();
    state.setAiWorker(worker);

    worker.onmessage = ev => {
        const msg = ev.data;

        if (msg.type === 'progress') {
            showAiProgress(msg.value);
            return;
        }

        hideAiProgress();
        setCanvasPointerEvents(true);
        state.setAiWorker(null);

        if (!msg.mask) {
            showStatus('AI selection failed.');
            return;
        }

        const newMask = new Uint8Array(msg.mask);
        applyMaskOperation(newMask, state.currentMode);

        const selected = newMask.reduce((a, v) => a + v, 0);
        showStatus(`AI selection done — ${selected.toLocaleString()} px. Shift+drag to add FG, Alt+drag for BG.`);
    };

    worker.postMessage({
        pixels,
        width:       width,
        height:      height,
        fgHints,
        bgHints,
        sensitivity: parseInt(dom.aiSensitivity().value, 10),
        refineEdge:  dom.aiRefineEdge().checked
    });
}

// ─── Clear hints ──────────────────────────────────────────────────────────────
export function clearAiHints() {
    state.setAiHints([]);
    showStatus('Hints cleared. Click the subject to start.');
}
