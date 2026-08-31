/**
 * ai-selection.js — SAM-powered AI selection via server-side ONNX inference.
 *
 * Flow:
 *   1. On first click: POST /sam/encode  (encodes image, ~3-10s on CPU)
 *   2. On each click:  POST /sam/decode  (runs decoder with current hints, ~0.3s)
 *   3. Server caches the embedding — re-encode only when image changes.
 *
 * No web worker. No WASM. No fallback. Clean fetch-based API.
 */

import * as state from './state.js';
import { dom, showStatus, showAiProgress, hideAiProgress,
         setCanvasPointerEvents } from './ui.js';
import { applyMaskOperation } from './selection.js';
import { getSelectionSourcePixels } from './renderer.js';
import { layerStore } from './layers.js';

let _busy        = false;
let _encodedKey  = null;
let _encodedLayerId = null;   // track which layer is encoded
let _encodeDocW  = 0;
let _encodeDocH  = 0;

// ─── Encode image (called once per image, or when image changes) ──────────────
async function _encode(imgData) {
    showStatus('SAM: encoding image… (one-time per image)');
    showAiProgress(10);
    setCanvasPointerEvents(false);

    // Convert ImageData → PNG blob
    const canvas = new OffscreenCanvas(imgData.width, imgData.height);
    const ctx    = canvas.getContext('2d');
    ctx.putImageData(imgData, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });

    const form = new FormData();
    form.append('image', blob, 'image.png');

    showAiProgress(20);
    const res  = await fetch('/sam/encode', { method: 'POST', body: form });
    const json = await res.json();

    if (json.error) throw new Error(json.error);

    showAiProgress(50);
    return json.key;
}

// ─── Decode (runs per click, fast) ───────────────────────────────────────────
async function _decode(hints) {
    const points = hints.map(h => ({ x: h.x, y: h.y, label: h.type === 'fg' ? 1 : 0 }));

    const res  = await fetch('/sam/decode', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ points }),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error);
    return json;
}

// ─── Public API ───────────────────────────────────────────────────────────────
export async function runAiSelect() {
    if (_busy) { showStatus('SAM is still processing…'); return; }
    if (!state.globalSelectionMask) return;

    const hints = state.aiHints;
    if (!hints.length) {
        showStatus('Click on the subject to place a foreground hint.');
        return;
    }

    const imgData = getSelectionSourcePixels();
    if (!imgData) { showStatus('No image loaded.'); return; }

    _busy = true;
    setCanvasPointerEvents(false);

    try {
        // Re-encode if layer changed or doc dimensions changed
        const activeId    = layerStore.getActiveLayer()?.id || null;
        const needsEncode = !_encodedKey
            || _encodedLayerId !== activeId
            || _encodeDocW !== imgData.width
            || _encodeDocH !== imgData.height;

        if (needsEncode) {
            _encodedKey     = await _encode(imgData);
            _encodedLayerId = activeId;
            _encodeDocW     = imgData.width;
            _encodeDocH     = imgData.height;
        }

        showStatus('SAM: decoding mask…');
        showAiProgress(75);

        const result = await _decode(hints);

        showAiProgress(100);

        const mask = new Uint8Array(result.mask);
        applyMaskOperation(mask, state.currentMode);

        const count = mask.reduce((a, v) => a + v, 0);
        showStatus(`SAM selection — ${count.toLocaleString()} px selected.`);

    } catch (e) {
        showStatus('SAM error: ' + e.message);
    } finally {
        hideAiProgress();
        setCanvasPointerEvents(true);
        _busy = false;
    }
}

export function clearAiHints() {
    state.setAiHints([]);
    showStatus('Hints cleared. Click the subject to start.');
}
