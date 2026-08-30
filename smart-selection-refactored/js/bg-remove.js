/**
 * bg-remove.js — Background removal tool integration.
 * Calls the BgRemover Flask backend (/remove endpoint on port 7788).
 * Handles model availability check, processing, result compositing,
 * and export with format + background fill options.
 */

import { dom, showStatus, showPixelStats } from './ui.js';
import { setOriginalImageData, getOriginalImageData } from './canvas.js';
import { layerStore } from './layers.js';
import { historyManager, _cloneContent } from './history.js';
import { invalidateLayer, requestRender } from './renderer.js';
import * as state from './state.js';

// ─── Backend config ───────────────────────────────────────────────────────────
// When served by server.py the API is on the same origin (port 7790).
// Falls back to absolute URL if opened some other way.
const BG_API = (window.location.port === '7790' || window.location.port === '') ? '' : 'http://127.0.0.1:7790';

// ─── State ────────────────────────────────────────────────────────────────────
let resultBlob      = null;   // PNG with transparency from backend
let compositeCanvas = null;   // final canvas after bg fill applied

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
    const imgCanvas = dom.imageCanvas();

    // Store original for compare mode (only if not already stored)
    if (!getOriginalImageData()) {
        setOriginalImageData(imgCanvas.getContext('2d', { willReadFrequently: true })
            .getImageData(0, 0, imgCanvas.width, imgCanvas.height));
    }

    // Get current canvas content as a blob
    const sourceBlob = await new Promise(resolve =>
        imgCanvas.toBlob(resolve, 'image/png')
    );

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
 * Applies the BG Remove result to the active raster layer in the document,
 * then re-renders through renderer. Pushes a layerContent history entry so
 * the operation is undoable/redoable through the same historyManager.
 *
 * No direct imageCanvas writes — result goes through the document model.
 */
export async function drawResultOnCanvas() {
    if (!resultBlob) return;

    const img = await createImageBitmap(resultBlob);
    const W   = img.width;
    const H   = img.height;

    // Get active layer — this is where the result is applied
    const activeLayer = layerStore.getActiveLayer();

    // Snapshot before state for undo
    const beforeContent = activeLayer ? _cloneContent(activeLayer.content) : null;

    // Build result ImageData with checkerboard-free transparency
    // (the checkerboard was only a visual hint on the canvas; the real data is RGBA)
    const tmpCvs    = document.createElement('canvas');
    tmpCvs.width    = W;
    tmpCvs.height   = H;
    const tmpCtx    = tmpCvs.getContext('2d');
    tmpCtx.drawImage(img, 0, 0);
    const resultImageData = tmpCtx.getImageData(0, 0, W, H);

    const afterContent = { type: 'raster', imageData: resultImageData, width: W, height: H };

    if (activeLayer) {
        // Resize selection canvas if dimensions changed
        if (W !== dom.imageCanvas().width || H !== dom.imageCanvas().height) {
            document.getElementById('selectionCanvas').width  = W;
            document.getElementById('selectionCanvas').height = H;
        }

        // Update document layer content — invalidates renderer cache
        layerStore.updateLayerContent(activeLayer.id, afterContent);

        // Push to history so Ctrl+Z undoes exactly this step.
        // toolBefore = whatever tool was active before BG Remove ran (may be 'bgrm' itself
        // since the user must be on bgrm tool to click Run, or a selection tool).
        // toolAfter = 'bgrm' — redo must restore bgrm context.
        historyManager.push({
            kind:      'layerContent',
            layerId:   activeLayer.id,
            before:    beforeContent,
            after:     _cloneContent(afterContent),
            toolBefore: state.currentTool,   // always 'bgrm' in practice
            toolAfter:  'bgrm',
        });

        // Re-render document → imageCanvas through the normal path
        requestRender();
    } else {
        // No active raster layer — fall back to direct canvas write (should not happen
        // in normal use, but kept as a safe fallback so the tool doesn't silently fail)
        console.warn('[bg-remove] drawResultOnCanvas: no active layer — direct canvas write fallback');
        const imgCanvas = dom.imageCanvas();
        const imgCtx    = imgCanvas.getContext('2d');
        if (W !== imgCanvas.width || H !== imgCanvas.height) {
            imgCanvas.width  = W;
            imgCanvas.height = H;
            document.getElementById('selectionCanvas').width  = W;
            document.getElementById('selectionCanvas').height = H;
        }
        _drawCheckerboard(imgCtx, W, H);
        imgCtx.drawImage(img, 0, 0);
    }

    showPixelStats(`BG removed — ${W}×${H}px`);
}

function _drawCheckerboard(ctx, w, h) {
    const size = 12;
    for (let y = 0; y < h; y += size) {
        for (let x = 0; x < w; x += size) {
            ctx.fillStyle = ((x / size + y / size) % 2 === 0) ? '#cccccc' : '#ffffff';
            ctx.fillRect(x, y, size, size);
        }
    }
}

// ─── Check if a result is available ──────────────────────────────────────────
export function hasResult() { return resultBlob !== null; }
export function clearResult() { resultBlob = null; compositeCanvas = null; }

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
