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

// ─── PPI metadata injection ───────────────────────────────────────────────────
/**
 * Takes a raw blob from canvas.toBlob() and injects the document PPI into it.
 *
 * PNG  → patches the pHYs chunk (pixels per unit, unit = metre).
 * JPEG → patches the JFIF APP0 density fields (DPI unit, Xdensity, Ydensity).
 * WebP → returned unchanged (WebP metadata injection requires EXIF, skipped for now).
 *
 * Returns a new Blob with the metadata embedded.
 */
async function _injectPPI(blob, ppi, mime) {
    if (!ppi || ppi <= 0) return blob;

    const buf = await blob.arrayBuffer();
    const u8  = new Uint8Array(buf);

    // ── PNG ──────────────────────────────────────────────────────────────────
    if (mime === 'image/png') {
        // PNG pHYs chunk: 4B width, 4B height (pixels per unit), 1B unit (1 = metre)
        // Convert PPI → pixels per metre: 1 inch = 0.0254 m
        const ppm = Math.round(ppi / 0.0254);

        // Find existing pHYs chunk or insert after IHDR
        // PNG signature = 8 bytes, then chunks: 4B length + 4B type + data + 4B CRC
        let offset = 8;
        let insertAfter = -1;  // byte offset after which to insert pHYs
        let existingPhys = -1;

        while (offset < u8.length - 12) {
            const len  = (u8[offset]<<24 | u8[offset+1]<<16 | u8[offset+2]<<8 | u8[offset+3]) >>> 0;
            const type = String.fromCharCode(u8[offset+4], u8[offset+5], u8[offset+6], u8[offset+7]);
            if (type === 'IHDR') insertAfter = offset + 4 + 4 + len + 4;
            if (type === 'pHYs') { existingPhys = offset; break; }
            if (type === 'IDAT') break;
            offset += 4 + 4 + len + 4;
        }

        // Build pHYs chunk (9 bytes data + 4B length + 4B type + 4B CRC)
        function _crc32(data) {
            let crc = 0xFFFFFFFF;
            for (const b of data) {
                crc ^= b;
                for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
            }
            return (crc ^ 0xFFFFFFFF) >>> 0;
        }
        const chunkData = new Uint8Array(9);
        const dv = new DataView(chunkData.buffer);
        dv.setUint32(0, ppm); dv.setUint32(4, ppm); chunkData[8] = 1; // unit = metre
        const typeBytes = [112, 72, 89, 115]; // 'pHYs'
        const crcInput  = new Uint8Array([...typeBytes, ...chunkData]);
        const crc       = _crc32(crcInput);
        const physChunk = new Uint8Array(4 + 4 + 9 + 4);
        const cdv       = new DataView(physChunk.buffer);
        cdv.setUint32(0, 9);
        physChunk.set(typeBytes, 4);
        physChunk.set(chunkData, 8);
        cdv.setUint32(17, crc);

        if (existingPhys >= 0) {
            // Replace existing pHYs chunk (it's always 9 data bytes = 21 total)
            const out = new Uint8Array(u8.length);
            out.set(u8.subarray(0, existingPhys));
            out.set(physChunk, existingPhys);
            out.set(u8.subarray(existingPhys + 21), existingPhys + physChunk.length);
            return new Blob([out], { type: mime });
        } else if (insertAfter > 0) {
            // Insert after IHDR
            const out = new Uint8Array(u8.length + physChunk.length);
            out.set(u8.subarray(0, insertAfter));
            out.set(physChunk, insertAfter);
            out.set(u8.subarray(insertAfter), insertAfter + physChunk.length);
            return new Blob([out], { type: mime });
        }
        return blob; // couldn't find insertion point — return as-is
    }

    // ── JPEG ─────────────────────────────────────────────────────────────────
    if (mime === 'image/jpeg') {
        // Locate JFIF APP0 marker (FF E0) and patch density fields
        // APP0 structure: FF E0 | 2B length | 5B "JFIF\0" | 2B version | 1B units | 2B Xdensity | 2B Ydensity ...
        if (u8[0] === 0xFF && u8[1] === 0xD8 &&
            u8[2] === 0xFF && u8[3] === 0xE0) {
            const app0Len = (u8[4] << 8 | u8[5]);
            // Verify JFIF identifier
            if (u8[6]===74 && u8[7]===70 && u8[8]===73 && u8[9]===70 && u8[10]===0) {
                const out = new Uint8Array(u8); // copy
                out[11] = 1;  // version major
                out[12] = 1;  // version minor
                out[13] = 1;  // units: 1 = DPI
                const dpi = Math.round(ppi);
                out[14] = (dpi >> 8) & 0xFF; out[15] = dpi & 0xFF; // Xdensity
                out[16] = (dpi >> 8) & 0xFF; out[17] = dpi & 0xFF; // Ydensity
                return new Blob([out], { type: mime });
            }
        }
        return blob; // non-JFIF JPEG — return as-is
    }

    return blob; // WebP / unknown — unchanged
}

export async function exportResult({ format, bgValue, bgColorHex }) {
    if (!resultBlob) throw new Error('No result to export');

    const cvs = await compositeWithBg(bgValue, bgColorHex);
    const target = cvs || (() => {
        const c = document.createElement('canvas');
        return new Promise(res => {
            const i = new Image();
            i.onload = () => { c.width=i.width; c.height=i.height; c.getContext('2d').drawImage(i,0,0); res(c); };
            i.src = URL.createObjectURL(resultBlob);
        });
    })();

    const f   = FORMAT_MIME[format] || FORMAT_MIME.png;
    const ppi = state.documentResolution || 72;

    return new Promise((resolve, reject) => {
        target.toBlob(async blob => {
            if (!blob) { reject(new Error('Export failed')); return; }
            try {
                const finalBlob = await _injectPPI(blob, ppi, f.mime);
                const url = URL.createObjectURL(finalBlob);
                const a   = document.createElement('a');
                a.href     = url;
                a.download = `no-bg.${f.ext}`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 2000);
                resolve();
            } catch (e) { reject(e); }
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

    // Inherit the source layer's canvas offset so the result lands
    // exactly on top of the original (even if it was moved with the move tool)
    const sourceLayer  = layerStore.getActiveLayer();
    const inheritOffX  = sourceLayer ? (sourceLayer.offsetX || 0) : 0;
    const inheritOffY  = sourceLayer ? (sourceLayer.offsetY || 0) : 0;

    const resultLayer = layerStore.createLayer({
        name      : 'BG Removed',
        type      : LayerType.RASTER,
        imageData : resultImageData,
        width     : W,
        height    : H,
    });

    // Apply the inherited offset immediately after creation
    if (inheritOffX !== 0 || inheritOffY !== 0) {
        layerStore.setLayerOffset(resultLayer.id, inheritOffX, inheritOffY);
    }

    // Build the snapshot now — createLayer has already inserted it into the document.
    // We snapshot after insertion so the snapshot reflects all layer properties.
    const snapshot = {
        id        : resultLayer.id,
        name      : resultLayer.name,
        visible   : resultLayer.visible,
        opacity   : resultLayer.opacity,
        blendMode : resultLayer.blendMode,
        locked    : resultLayer.locked,
        offsetX   : resultLayer.offsetX || 0,
        offsetY   : resultLayer.offsetY || 0,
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

    if (bgValue === 'white') {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'black') {
        ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'custom') {
        ctx.fillStyle = bgColorHex || '#ffffff'; ctx.fillRect(0, 0, W, H);
    }

    ctx.drawImage(imgCanvas, 0, 0);

    const f   = FORMAT_MIME[format] || FORMAT_MIME.png;
    const ppi = state.documentResolution || 72;

    return new Promise((resolve, reject) => {
        cvs.toBlob(async blob => {
            if (!blob) { reject(new Error('Export failed')); return; }
            try {
                const finalBlob = await _injectPPI(blob, ppi, f.mime);
                const url = URL.createObjectURL(finalBlob);
                const a   = document.createElement('a');
                a.href     = url;
                a.download = `export.${f.ext}`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 2000);
                resolve();
            } catch (e) { reject(e); }
        }, f.mime, f.quality);
    });
}

// ─── Export active layer only ─────────────────────────────────────────────────
/**
 * Exports only the active layer's ImageData, with the same bg-fill and format
 * options as exportCanvas. File is named after the layer (spaces → underscores).
 */
export async function exportActiveLayer({ format, bgValue, bgColorHex }) {
    const layer = layerStore.getActiveLayer();
    if (!layer) throw new Error('No active layer');
    if (layer.content.type !== 'raster' || !layer.content.imageData) {
        throw new Error('Active layer has no raster content');
    }

    const { imageData, width: W, height: H } = layer.content;

    const cvs = document.createElement('canvas');
    cvs.width  = W;
    cvs.height = H;
    const ctx  = cvs.getContext('2d');

    if (bgValue === 'white') {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'black') {
        ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H);
    } else if (bgValue === 'custom') {
        ctx.fillStyle = bgColorHex || '#ffffff'; ctx.fillRect(0, 0, W, H);
    }

    ctx.putImageData(imageData, 0, 0);

    const f   = FORMAT_MIME[format] || FORMAT_MIME.png;
    const ppi = state.documentResolution || 72;

    // Sanitise layer name for use as a filename
    const safeName = layer.name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_') || 'layer';
    const filename  = `${safeName}.${f.ext}`;

    return new Promise((resolve, reject) => {
        cvs.toBlob(async blob => {
            if (!blob) { reject(new Error('Export failed')); return; }
            try {
                const finalBlob = await _injectPPI(blob, ppi, f.mime);
                const url = URL.createObjectURL(finalBlob);
                const a   = document.createElement('a');
                a.href     = url;
                a.download = filename;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 2000);
                resolve();
            } catch (e) { reject(e); }
        }, f.mime, f.quality);
    });
}
