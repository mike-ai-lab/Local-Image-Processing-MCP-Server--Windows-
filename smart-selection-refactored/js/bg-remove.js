/**
 * bg-remove.js — Background removal tool integration.
 *
 * Phase 2B:
 *   - Source pixels come from the active raster layer's ImageData, not imgCanvas.
 *   - Result is placed on a NEW layer ('BG Removed') above the original.
 *   - Original layer is preserved and unchanged.
 *   - History entry is 'layerCreated' so undo simply deletes the result layer.
 *   - Compare sources from the original layer content, not imgCanvas.
 *   - No direct imageCanvas writes anywhere in this file.
 */

import { dom, showStatus, showPixelStats, showConfirm } from './ui.js';
import { setOriginalImageData, getOriginalImageData } from './canvas.js';
import { layerStore, LayerType } from './layers.js';
import { historyManager, _cloneContent } from './history.js';
import { requestRender } from './renderer.js';
import * as state from './state.js';

// ─── Backend config ───────────────────────────────────────────────────────────
// When served by server.py the API is on the same origin (port 7790).
// Falls back to absolute URL if opened some other way.
const BG_API = (window.location.port === '7790' || window.location.port === '') ? '' : 'http://127.0.0.1:7790';

// ─── State ────────────────────────────────────────────────────────────────────
let resultBlob      = null;   // raw transparent PNG from backend
let compositeCanvas = null;   // final canvas after bg fill applied
let _resultLayerId  = null;   // ID of the 'BG Removed' layer, if it exists

// ─── Track result layer presence ──────────────────────────────────────────────
// Called by history undo/redo when layerCreated/layerDeleted fires.
// Kept internal — history.js doesn't know about this module.
// Instead we check the document directly in hasResult().
export function hasResult() {
    if (!resultBlob) return false;
    // If we tracked a result layer, verify it still exists in the document
    if (_resultLayerId) {
        return layerStore.getLayerById(_resultLayerId) !== null;
    }
    return true;
}

export function clearResult() {
    resultBlob      = null;
    compositeCanvas = null;
    _resultLayerId  = null;
}

// ─── Model metadata ───────────────────────────────────────────────────────────
export const MODELS = [
    { id: 'u2net',             label: 'General',  desc: 'Fast, general purpose' },
    { id: 'isnet-general-use', label: 'Quality',  desc: 'Higher quality, slower' },
    { id: 'u2net_human_seg',   label: 'Portrait', desc: 'Optimised for people' },
];

// ─── Backend health check ─────────────────────────────────────────────────────
export async function checkBackendStatus() {
    try {
        const r = await fetch(`${BG_API}/health`, { signal: AbortSignal.timeout(2500) });
        return r.ok;
    } catch {
        return false;
    }
}

// ─── Run background removal ───────────────────────────────────────────────────
export async function runBgRemove({ modelId, onProgress, onDone, onError }) {
    // ── Lock check — prompt to unlock before processing ───────────────────────
    const activeLayer = layerStore.getActiveLayer();
    if (activeLayer?.locked) {
        const unlock = await showConfirm({
            title:    `Unlock "${activeLayer.name}" to edit it`,
            message:  'This layer is locked. Unlock it to run Background Removal.',
            okLabel:  'Unlock & Continue',
            okDanger: false,
        });
        if (!unlock) return;   // user cancelled
        // Unlock the layer and push to history so it's undoable
        layerStore.toggleLock(activeLayer.id);
        historyManager.push({ kind: 'layerProperty', layerId: activeLayer.id, prop: 'locked', before: true, after: false });
        showStatus(`"${activeLayer.name}" unlocked.`);
    }

    // ── Source: active raster layer ImageData (Phase 2B) ─────────────────────
    // Re-read activeLayer after potential unlock above
    const currentLayer   = layerStore.getActiveLayer();
    const hasRasterLayer = currentLayer?.content?.type === 'raster' && currentLayer.content.imageData;

    // Store original layer content for Compare — captured once before any result
    // layer exists. Source is the active raster layer, not imgCanvas.
    if (!getOriginalImageData()) {
        if (hasRasterLayer) {
            setOriginalImageData(currentLayer.content.imageData);
        } else {
            const imgCanvas = dom.imageCanvas();
            setOriginalImageData(
                imgCanvas.getContext('2d', { willReadFrequently: true })
                    .getImageData(0, 0, imgCanvas.width, imgCanvas.height)
            );
        }
    }

    // Convert the active layer's ImageData to a blob for the backend.
    let sourceBlob;
    if (hasRasterLayer) {
        const { imageData, width, height } = currentLayer.content;
        const tmp    = document.createElement('canvas');
        tmp.width    = width;
        tmp.height   = height;
        tmp.getContext('2d').putImageData(imageData, 0, 0);
        sourceBlob = await new Promise(resolve => tmp.toBlob(resolve, 'image/png'));
    } else {
        const imgCanvas = dom.imageCanvas();
        sourceBlob = await new Promise(resolve => imgCanvas.toBlob(resolve, 'image/png'));
    }

    onProgress('Sending to AI model…', 20);

    const form = new FormData();
    form.append('image', sourceBlob, 'image.png');
    form.append('model', modelId);

    let resp;
    try {
        resp = await fetch(`${BG_API}/remove`, { method: 'POST', body: form });
    } catch (err) {
        onError('Cannot reach server. Make sure it is running: python server.py  (port 7790)');
        return;
    }

    if (!resp.ok) {
        let msg = `Server error ${resp.status}`;
        try { const j = await resp.json(); msg = j.error || msg; } catch {}
        onError(msg);
        return;
    }

    onProgress('Processing result…', 80);

    resultBlob = await resp.blob();
    compositeCanvas = null;

    onProgress('Done', 100);
    onDone(resultBlob);
}

// ─── Composite result onto a fill background ──────────────────────────────────
export async function compositeWithBg(bgValue, bgColorHex) {
    if (!resultBlob) return null;

    const img = await createImageBitmap(resultBlob);
    const cvs = document.createElement('canvas');
    cvs.width  = img.width;
    cvs.height = img.height;
    const ctx  = cvs.getContext('2d');

    if (bgValue === 'transparent') {
        // no fill
    } else if (bgValue === 'white') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cvs.width, cvs.height);
    } else if (bgValue === 'black') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, cvs.width, cvs.height);
    } else if (bgValue === 'custom') {
        ctx.fillStyle = bgColorHex || '#ffffff';
        ctx.fillRect(0, 0, cvs.width, cvs.height);
    }

    ctx.drawImage(img, 0, 0);
    compositeCanvas = cvs;
    return cvs;
}

// ─── Export result ────────────────────────────────────────────────────────────
const FORMAT_MIME = {
    png:  { mime: 'image/png',     ext: 'png',  quality: undefined },
    jpeg: { mime: 'image/jpeg',    ext: 'jpg',  quality: 0.92 },
    webp: { mime: 'image/webp',    ext: 'webp', quality: 0.92 },
};

export async function exportResult({ format, bgValue, bgColorHex }) {
    if (!resultBlob) throw new Error('No result to export');

    const cvs = await compositeWithBg(bgValue, bgColorHex);
    const target = cvs || (() => {
        // fallback: draw transparent result to canvas
        const c = document.createElement('canvas');
        return new Promise(res => {
            const i = new Image();
            i.onload = () => { c.width=i.width; c.height=i.height; c.getContext('2d').drawImage(i,0,0); res(c); };
            i.src = URL.createObjectURL(resultBlob);
        });
    })();

    const f = FORMAT_MIME[format] || FORMAT_MIME.png;

    return new Promise((resolve, reject) => {
        target.toBlob(blob => {
            if (!blob) { reject(new Error('Export failed')); return; }
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href     = url;
            a.download = `no-bg.${f.ext}`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            resolve();
        }, f.mime, f.quality);
    });
}

// ─── Draw result onto the main canvas ────────────────────────────────────────
/**
 * Phase 2B implementation:
 *
 * Creates a NEW raster layer ('BG Removed') above the original layer.
 * The original layer is preserved and unchanged beneath it.
 *
 * History entry is 'layerCreated' — undo deletes the result layer,
 * redo re-inserts it. The original layer is never touched by undo/redo.
 *
 * No direct imageCanvas writes. Everything goes through the document model.
 */
export async function drawResultOnCanvas() {
    if (!resultBlob) return;

    const img = await createImageBitmap(resultBlob);
    const W   = img.width;
    const H   = img.height;

    // Convert blob → ImageData
    const tmpCvs    = document.createElement('canvas');
    tmpCvs.width    = W;
    tmpCvs.height   = H;
    const tmpCtx    = tmpCvs.getContext('2d');
    tmpCtx.drawImage(img, 0, 0);
    const resultImageData = tmpCtx.getImageData(0, 0, W, H);

    // Resize selection canvas if result dimensions differ from current canvas
    const selCanvas = document.getElementById('selectionCanvas');
    if (W !== selCanvas.width || H !== selCanvas.height) {
        selCanvas.width  = W;
        selCanvas.height = H;
    }

    // Create a new result layer above the current active layer.
    // layerStore.createLayer inserts above active and activates the new layer.
    const toolBefore = state.currentTool;   // always 'bgrm' in practice
    const resultLayer = layerStore.createLayer({
        name      : 'BG Removed',
        type      : LayerType.RASTER,
        imageData : resultImageData,
        width     : W,
        height    : H,
    });

    // Build the snapshot now — createLayer has already inserted it into the document.
    // We snapshot after insertion so the snapshot reflects all layer properties.
    const snapshot = {
        id        : resultLayer.id,
        name      : resultLayer.name,
        visible   : resultLayer.visible,
        opacity   : resultLayer.opacity,
        blendMode : resultLayer.blendMode,
        locked    : resultLayer.locked,
        content   : _cloneContent(resultLayer.content),
    };

    // Track which layer holds the result so hasResult() can check its presence
    _resultLayerId = resultLayer.id;

    // Push layerCreated so Ctrl+Z deletes the result layer (restoring the original view)
    // and Ctrl+Y re-inserts it. toolBefore/toolAfter drive tool-context restore on undo/redo.
    historyManager.push({
        kind      : 'layerCreated',
        snapshot,
        toolBefore,
        toolAfter : 'bgrm',
    });

    requestRender();
    showPixelStats(`BG removed — ${W}×${H}px (new layer above original)`);
}

// ─── Check if a result is available ──────────────────────────────────────────
// (defined above alongside clearResult)

// ─── Export current canvas (no BG Remove result required) ────────────────────
/**
 * Exports whatever is currently on imageCanvas — works at any time,
 * whether or not BG Remove has been run. Applies the same bg-fill and
 * format options as exportResult.
 */
export async function exportCanvas({ format, bgValue, bgColorHex }) {
    const imgCanvas = dom.imageCanvas();
    const W = imgCanvas.width;
    const H = imgCanvas.height;

    const cvs = document.createElement('canvas');
    cvs.width  = W;
    cvs.height = H;
    const ctx  = cvs.getContext('2d');

    // Apply background fill first (under the image)
    if (bgValue === 'white') {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'black') {
        ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'custom') {
        ctx.fillStyle = bgColorHex || '#ffffff'; ctx.fillRect(0, 0, W, H);
    }
    // 'transparent' — no fill, keep alpha

    // Draw current canvas content on top
    ctx.drawImage(imgCanvas, 0, 0);

    const f = FORMAT_MIME[format] || FORMAT_MIME.png;

    return new Promise((resolve, reject) => {
        cvs.toBlob(blob => {
            if (!blob) { reject(new Error('Export failed')); return; }
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href     = url;
            a.download = `export.${f.ext}`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            resolve();
        }, f.mime, f.quality);
    });
}
