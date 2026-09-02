/**
 * canvas.js — Canvas, image, zoom/pan, compare.
 *
 * Phase 2A changes:
 *   - renderRaw() removed. No direct writes to imageCanvas anywhere in this file.
 *   - renderDefaultScene() replaced by initEmptyDocument() which creates a real
 *     empty document layer and renders it through renderer.render().
 *   - undo()/redo() now delegate exclusively to historyManager. The legacy
 *     imageUndoStack / imageRedoStack are gone.
 *   - snapshotImageForUndo() is gone. Layer content changes must push
 *     { kind: 'layerContent', ... } commands to historyManager directly.
 *   - setOriginalImageData() / getOriginalImageData() remain for Compare mode
 *     (stored as a plain ImageData reference from the original layer content).
 */

import * as state from './state.js';
import { dom, showPixelStats, showStatus, updateUndoRedoBtns, updateUIContext } from './ui.js';
import { rebuildContoursFromGlobalMask, notifyMaskChange } from './selection.js';
import { layerStore, LayerType } from './layers.js';
import { render, requestRender, initRenderer } from './renderer.js';
import { historyManager, _cloneContent } from './history.js';
import { getTransformHandles, isTransformActive } from './transform-tool.js';

// ─── Canvas contexts ──────────────────────────────────────────────────────────
let imgCtx    = null;
let selectCtx = null;

export function getImgCtx()    { return imgCtx; }
export function getSelectCtx() { return selectCtx; }

// ─── Compare state ────────────────────────────────────────────────────────────
let _originalImageData = null;
let _compareActive     = false;
let _cmpDragging       = false;
let _cmpRAF            = null;

export function getOriginalImageData()  { return _originalImageData; }
export function setOriginalImageData(d) { _originalImageData = d; }
export function isCompareActive()       { return _compareActive; }

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initCanvas() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    imgCtx    = imgCanvas.getContext('2d', { willReadFrequently: true });
    selectCtx = selectCanvas.getContext('2d');
    initRenderer(imgCanvas);
}

// ─── Empty document initialisation (replaces renderDefaultScene) ──────────────
/**
 * Creates an empty transparent layer in the document so there is always an
 * active layer for the selection tools to query. Renders through the normal
 * document → renderer → imageCanvas path.
 *
 * This replaces the old renderRaw()-based demo scene. The canvas is blank
 * (transparent) until the user loads an image.
 */
export function initEmptyDocument() {
    layerStore.reset(900, 550);
    layerStore.createEmptyLayer('Background');
    state.setCanvasDimensions(900, 550);
    const selectCanvas = document.getElementById('selectionCanvas');
    selectCanvas.width  = 900;
    selectCanvas.height = 550;
    render();   // synchronous on first paint — no content to composite
    resetSelectionOverlay();
}

// ─── Open a new blank document from the New Document dialog ──────────────────
/**
 * Called when the user clicks "Create" in the New Document dialog.
 * @param {number} w            - document width in px
 * @param {number} h            - document height in px
 * @param {string|null} bgColor - '#rrggbb' for filled background, null for transparent
 * @param {number} resolution   - PPI (stored as metadata, informational)
 */
export function openDocument(w, h, bgColor, resolution = 72) {
    const selectCanvas = document.getElementById('selectionCanvas');

    // Reset document to new dimensions
    layerStore.reset(w, h);

    // Create the background layer
    if (bgColor) {
        // Fill a temp canvas with the chosen color to produce ImageData
        const tmp    = document.createElement('canvas');
        tmp.width    = w; tmp.height = h;
        const tmpCtx = tmp.getContext('2d');
        tmpCtx.fillStyle = bgColor;
        tmpCtx.fillRect(0, 0, w, h);
        const imageData = tmpCtx.getImageData(0, 0, w, h);
        layerStore.createLayer({
            name      : 'Background',
            type      : LayerType.RASTER,
            imageData,
            width     : w,
            height    : h,
        });
    } else {
        layerStore.createEmptyLayer('Background');
    }

    // Sync canvas dimensions
    state.setCanvasDimensions(w, h);
    selectCanvas.width  = w;
    selectCanvas.height = h;

    // Store document metadata
    state.setDocumentResolution(resolution);
    state.setDocumentBgColor(bgColor);

    // Render blank document
    render();

    // Mark workspace as having an image (hides the canvas drop hint)
    document.getElementById('canvasWorkspace').classList.add('has-image');

    // Clear history and selection
    historyManager.clear();
    state.setGlobalSelectionMask(new Uint8Array(w * h));
    state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);
    selectCtx.clearRect(0, 0, w, h);

    // Reset compare state
    _originalImageData = null;
    setCompareActive(false);
    const compareBtn = document.getElementById('compareBtn');
    if (compareBtn) { compareBtn.disabled = true; compareBtn.classList.remove('active-compare'); }

    // Mark document as open
    state.setDocumentOpen(true);

    updateUndoRedoBtns();
    showPixelStats(`New document: ${w}×${h}px @ ${resolution} PPI`);
    setTimeout(zoomFit, 50);
}

// ─── View transform ───────────────────────────────────────────────────────────
function _applyTransform() {
    const ws = document.getElementById('canvasWorkspace');
    ws.style.transform       = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    ws.style.transformOrigin = '50% 50%';
    document.getElementById('zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
}

export function clientToCanvas(clientX, clientY) {
    const imgCanvas = dom.imageCanvas();
    const rect = imgCanvas.getBoundingClientRect();
    return {
        x: Math.floor((clientX - rect.left) * (imgCanvas.width  / rect.width)),
        y: Math.floor((clientY - rect.top)  * (imgCanvas.height / rect.height))
    };
}

// ─── Zoom API ─────────────────────────────────────────────────────────────────
export function zoomTo(newZoom, originX, originY) {
    const container = document.querySelector('.canvas-container');
    const cr  = container.getBoundingClientRect();
    const ws  = document.getElementById('canvasWorkspace');
    const wr  = ws.getBoundingClientRect();
    const cx  = wr.left + wr.width  / 2 - cr.left;
    const cy  = wr.top  + wr.height / 2 - cr.top;
    const ox  = (originX !== undefined ? originX - cr.left : cr.width  / 2) - cx;
    const oy  = (originY !== undefined ? originY - cr.top  : cr.height / 2) - cy;
    const old = state.zoom;
    state.setZoom(newZoom);
    const s = state.zoom / old;
    state.setPan(state.panX + ox - ox * s, state.panY + oy - oy * s);
    _applyTransform();
}

export function zoomFit() {
    const container = document.querySelector('.canvas-container');
    const imgCanvas = dom.imageCanvas();
    const cr = container.getBoundingClientRect();
    state.setZoom(Math.min((cr.width - 40) / imgCanvas.width, (cr.height - 40) / imgCanvas.height, 1));
    state.setPan(0, 0);
    _applyTransform();
}

export function zoomReset() {
    state.setZoom(1); state.setPan(0, 0); _applyTransform();
}

// ─── Reset overlay ────────────────────────────────────────────────────────────
export function resetSelectionOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');

    // Only push to history if there was actually an active selection
    const hadSelection = state.globalSelectionMask &&
                         state.globalSelectionMask.some(v => v === 1);
    const before = hadSelection ? state.globalSelectionMask.slice() : null;

    state.setGlobalSelectionMask(new Uint8Array(imgCanvas.width * imgCanvas.height));
    state.setActiveContours([]); state.setBoundaryPixels([]);
    selectCanvas.getContext('2d').clearRect(0, 0, selectCanvas.width, selectCanvas.height);

    if (hadSelection) {
        historyManager.push({
            kind:       'selection',
            before,
            after:      state.globalSelectionMask.slice(),
            toolBefore: state.currentTool,
            toolAfter:  state.currentTool,
        });
    }

    showPixelStats('Selection cleared.');
    // Notify fill bar — selection gone, hide it
    notifyMaskChange();
}

// ─── Undo / Redo ──────────────────────────────────────────────────────────────
/**
 * Both functions delegate entirely to historyManager.
 * Ctrl+Z, Ctrl+Y, and the toolbar buttons all call these.
 * There is no other undo mechanism.
 */
export function undo() {
    historyManager.undo();
    showStatus('Undo.');
}

export function redo() {
    historyManager.redo();
    showStatus('Redo.');
}

// ─── Image loading ────────────────────────────────────────────────────────────

/**
 * Read PPI from a file's raw bytes.
 * PNG: reads pHYs chunk (pixels per unit, unit=1 for metre → convert to PPI).
 * JPEG: reads JFIF APP0 density fields.
 * Returns 72 if not found / not parseable.
 */
async function _readFilePPI(file) {
    try {
        const buf = await file.slice(0, 512).arrayBuffer();
        const u8  = new Uint8Array(buf);

        // PNG signature: 89 50 4E 47 0D 0A 1A 0A
        if (u8[0] === 0x89 && u8[1] === 0x50) {
            let off = 8;
            while (off + 12 <= u8.length) {
                const len  = (u8[off]<<24|u8[off+1]<<16|u8[off+2]<<8|u8[off+3]) >>> 0;
                const type = String.fromCharCode(u8[off+4],u8[off+5],u8[off+6],u8[off+7]);
                if (type === 'pHYs' && len === 9) {
                    const ppmX = (u8[off+8]<<24|u8[off+9]<<16|u8[off+10]<<8|u8[off+11]) >>> 0;
                    const unit = u8[off+17]; // 1 = metre
                    if (unit === 1 && ppmX > 0) return Math.round(ppmX * 0.0254);
                }
                if (type === 'IDAT') break;
                off += 4 + 4 + len + 4;
            }
            return 72;
        }

        // JPEG: FF D8 FF E0 (JFIF)
        if (u8[0] === 0xFF && u8[1] === 0xD8 &&
            u8[2] === 0xFF && u8[3] === 0xE0 &&
            u8[6]===74 && u8[7]===70 && u8[8]===73 && u8[9]===70) {
            const units = u8[13];
            const xd    = (u8[14] << 8) | u8[15];
            if (units === 1 && xd > 0) return xd;       // DPI
            if (units === 2 && xd > 0) return Math.round(xd * 2.54); // DPC → DPI
        }
    } catch { /* ignore */ }
    return 72;
}

export function loadImageFile(file) {
    if (!file) return;

    // Read PPI from file metadata in parallel with image decode
    _readFilePPI(file).then(ppi => {
        state.setDocumentResolution(ppi);
    });

    const reader = new FileReader();
    reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
            const selectCanvas = document.getElementById('selectionCanvas');
            const ratio = Math.min(900 / img.width, 550 / img.height);
            const w = Math.round(img.width * ratio), h = Math.round(img.height * ratio);

            // ── 1. Draw to temp canvas to capture ImageData ───────────────────
            const tmp    = document.createElement('canvas');
            tmp.width    = w; tmp.height = h;
            const tmpCtx = tmp.getContext('2d');
            tmpCtx.drawImage(img, 0, 0, w, h);
            const imageData = tmpCtx.getImageData(0, 0, w, h);

            // ── 2. Reset document and create the base raster layer ────────────
            layerStore.reset(w, h);
            const layer = layerStore.createLayer({
                name      : file.name || 'Layer 1',
                type      : LayerType.RASTER,
                imageData,
                width     : w,
                height    : h,
            });

            // ── 3. Sync canvas dimensions ─────────────────────────────────────
            state.setCanvasDimensions(w, h);
            selectCanvas.width  = w;
            selectCanvas.height = h;

            // ── 4. Render document → imageCanvas ─────────────────────────────
            render();

            // Mark workspace so the canvas drop hint is hidden
            document.getElementById('canvasWorkspace').classList.add('has-image');

            // Mark document as open (enables tools, hides welcome screen)
            state.setDocumentOpen(true);

            // Activate wand tool and remove no-document lock
            document.body.classList.remove('no-document');
            const wandRadio = document.getElementById('tool-wand');
            if (wandRadio) wandRadio.checked = true;
            state.setCurrentTool('wand');
            updateUIContext('wand');

            // Close New Document dialog if open
            const ndOverlay = document.getElementById('newDocOverlay');
            if (ndOverlay) ndOverlay.classList.remove('active');

            // ── 5. Reset selection and interaction state ──────────────────────
            historyManager.clear();
            state.setGlobalSelectionMask(new Uint8Array(w * h));
            state.setActiveContours([]); state.setBoundaryPixels([]); state.setAiHints([]);
            selectCtx.clearRect(0, 0, w, h);

            historyManager.push({
                kind:       'layerContent',
                layerId:    layer.id,
                before:     null,
                after:      { type: 'raster', imageData: new ImageData(
                                  new Uint8ClampedArray(imageData.data), w, h),
                              width: w, height: h },
                toolBefore: state.currentTool,
                toolAfter:  state.currentTool,
            });

            // ── 6. Reset compare state ────────────────────────────────────────
            _originalImageData = null;
            setCompareActive(false);
            const compareBtn = document.getElementById('compareBtn');
            if (compareBtn) { compareBtn.disabled = true; compareBtn.classList.remove('active-compare'); }

            updateUndoRedoBtns();
            showPixelStats(`Loaded: ${img.width}×${img.height}px → ${w}×${h}px @ ${state.documentResolution} PPI`);
            setTimeout(zoomFit, 50);
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
}

// ─── Add image as a new layer (drag-drop into existing document) ─────────────
/**
 * Called when a document is already open and the user drops / opens an image.
 * The document dimensions stay fixed. The dropped image is scaled proportionally
 * to fit inside the document boundaries (never upscaled), then inserted as a new
 * raster layer named after the file. Does NOT reset the document or clear history.
 */
export function addImageAsLayer(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
            const docW  = state.canvasWidth;
            const docH  = state.canvasHeight;
            const ratio = Math.min(docW / img.width, docH / img.height, 1); // never upscale
            const w     = Math.round(img.width  * ratio);
            const h     = Math.round(img.height * ratio);

            const tmp    = document.createElement('canvas');
            tmp.width    = w; tmp.height = h;
            tmp.getContext('2d').drawImage(img, 0, 0, w, h);
            const imageData = tmp.getContext('2d').getImageData(0, 0, w, h);

            // Strip path separators for a clean layer name
            const layerName = (file.name || 'Dropped Image').replace(/.*[\\/]/, '');

            const layer = layerStore.createLayer({
                name      : layerName,
                type      : LayerType.RASTER,
                imageData,
                width     : w,
                height    : h,
            });

            historyManager.push({
                kind     : 'layerCreated',
                snapshot : {
                    id        : layer.id,
                    name      : layer.name,
                    visible   : layer.visible,
                    opacity   : layer.opacity,
                    blendMode : layer.blendMode,
                    locked    : layer.locked,
                    content   : _cloneContent(layer.content),
                },
                toolBefore : state.currentTool,
                toolAfter  : state.currentTool,
            });

            requestRender();
            updateUndoRedoBtns();
            showPixelStats(`Added layer "${layerName}": ${w}×${h}px`);
            showStatus(`"${layerName}" added as new layer.`);
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
}

// ─── Compare — draggable divider slider ───────────────────────────────────────
export function setCompareActive(v) {
    _compareActive = v;
    if (v && _originalImageData) {
        _buildCompareUI();
    } else {
        _destroyCompareUI();
    }
}

function _buildCompareUI() {
    _destroyCompareUI();
    const ws = document.getElementById('canvasWorkspace');
    const imgCanvas = dom.imageCanvas();

    const shell = document.createElement('div');
    shell.id = 'compareShell';
    shell.style.cssText = [
        'position:absolute', 'inset:0', 'z-index:20',
        'overflow:hidden', 'user-select:none', 'cursor:ew-resize'
    ].join(';');

    const origCvs = document.createElement('canvas');
    origCvs.id = 'cmpOrigCanvas';
    origCvs.width  = imgCanvas.width;
    origCvs.height = imgCanvas.height;
    origCvs._drawn = false;
    origCvs.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;';

    const line = document.createElement('div');
    line.id = 'cmpLine';
    line.style.cssText = [
        'position:absolute', 'top:0', 'width:2px', 'height:100%',
        'background:rgba(255,255,255,0.95)',
        'box-shadow:0 0 0 1px rgba(0,0,0,0.35),0 0 14px rgba(0,0,0,0.5)',
        'transform:translateX(-50%)', 'pointer-events:none', 'will-change:left'
    ].join(';');

    const handle = document.createElement('div');
    handle.id = 'cmpHandle';
    handle.style.cssText = [
        'position:absolute', 'top:50%',
        'transform:translate(-50%,-50%)',
        'width:40px', 'height:40px', 'border-radius:50%',
        'background:#fff',
        'box-shadow:0 2px 14px rgba(0,0,0,0.45)',
        'display:flex', 'align-items:center', 'justify-content:center',
        'pointer-events:none',
        'transition:box-shadow .12s,transform .12s',
        'will-change:left'
    ].join(';');
    handle.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2.5" stroke-linecap="round"><path d="M9 4L5 12l4 8"/><path d="M15 4l4 8-4 8"/></svg>';

    const lblL = _makeLabel('Original', false);
    const lblR = _makeLabel('Result', true);
    lblR.style.left = 'auto';
    lblR.style.right = '10px';

    shell.append(origCvs, line, handle, lblL, lblR);
    ws.appendChild(shell);

    shell.addEventListener('mousedown', _onCmpDown);
    shell.addEventListener('mousemove', _onCmpHover);

    _renderDivider();
}

function _makeLabel(text, green) {
    const l = document.createElement('div');
    l.textContent = text;
    l.style.cssText = [
        'position:absolute', 'top:10px', 'left:10px',
        'background:rgba(0,0,0,0.65)',
        'color:' + (green ? '#7ec87e' : '#fff'),
        'font:bold 11px/1 sans-serif',
        'padding:4px 9px', 'border-radius:3px',
        'pointer-events:none', 'letter-spacing:.03em'
    ].join(';');
    return l;
}

function _onCmpDown(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    _cmpDragging = true;
    _setHandleActive(true);
    _moveDividerTo(e.clientX);
}

function _onCmpHover(e) {
    const shell = document.getElementById('compareShell');
    if (!shell || _cmpDragging) return;
    const r    = shell.getBoundingClientRect();
    const xPct = (e.clientX - r.left) / r.width;
    const near = Math.abs(xPct - state.compareDivider) < 0.07;
    shell.style.cursor = near ? 'ew-resize' : 'default';
}

window.addEventListener('mousemove', e => {
    if (!_cmpDragging) return;
    _moveDividerTo(e.clientX);
});

window.addEventListener('mouseup', () => {
    if (!_cmpDragging) return;
    _cmpDragging = false;
    _setHandleActive(false);
    const shell = document.getElementById('compareShell');
    if (shell) shell.style.cursor = 'ew-resize';
});

function _moveDividerTo(clientX) {
    const shell = document.getElementById('compareShell');
    if (!shell) return;
    const r    = shell.getBoundingClientRect();
    const frac = (clientX - r.left) / r.width;
    state.setCompareDivider(frac);
    if (!_cmpRAF) _cmpRAF = requestAnimationFrame(() => { _cmpRAF = null; _renderDivider(); });
}

function _setHandleActive(on) {
    const h = document.getElementById('cmpHandle');
    if (!h) return;
    h.style.boxShadow = on
        ? '0 2px 22px rgba(0,0,0,0.6),0 0 0 3px rgba(255,255,255,0.35)'
        : '0 2px 14px rgba(0,0,0,0.45)';
    h.style.transform = on
        ? 'translate(-50%,-50%) scale(1.12)'
        : 'translate(-50%,-50%)';
}

function _renderDivider() {
    if (!_compareActive || !_originalImageData) return;
    const frac = state.compareDivider;
    const pct  = (frac * 100).toFixed(3) + '%';

    const origCvs = document.getElementById('cmpOrigCanvas');
    if (!origCvs) return;
    if (!origCvs._drawn) {
        origCvs.getContext('2d').putImageData(_originalImageData, 0, 0);
        origCvs._drawn = true;
    }

    const rightClip = (100 - frac * 100).toFixed(3) + '%';
    origCvs.style.clipPath = `inset(0 ${rightClip} 0 0)`;

    const line   = document.getElementById('cmpLine');
    const handle = document.getElementById('cmpHandle');
    if (line)   line.style.left   = pct;
    if (handle) handle.style.left = pct;
}

function _destroyCompareUI() {
    const s = document.getElementById('compareShell');
    if (s) s.remove();
    _cmpDragging = false;
    if (_cmpRAF) { cancelAnimationFrame(_cmpRAF); _cmpRAF = null; }
}

// ─── Overlay rendering ────────────────────────────────────────────────────────
export function renderOverlay() {
    const imgCanvas    = dom.imageCanvas();
    const selectCanvas = document.getElementById('selectionCanvas');
    const overlayStyle = dom.overlayStyle().value;
    const W = imgCanvas.width, H = imgCanvas.height;

    // Keep selectionCanvas in sync with imageCanvas dimensions
    if (selectCanvas.width !== W || selectCanvas.height !== H) {
        selectCanvas.width  = W;
        selectCanvas.height = H;
    }

    selectCtx.clearRect(0, 0, selectCanvas.width, selectCanvas.height);

    if (state.globalSelectionMask) {
        if (overlayStyle === 'mask') {
            const id = selectCtx.createImageData(W, H);
            const buf = id.data;
            for (let i = 0; i < state.globalSelectionMask.length; i++) {
                if (state.globalSelectionMask[i] === 1) {
                    const bi = i * 4;
                    buf[bi] = 220; buf[bi+1] = 30; buf[bi+2] = 30; buf[bi+3] = 140;
                }
            }
            selectCtx.putImageData(id, 0, 0);
        } else if (state.boundaryPixels.length > 0) {
            // ── Marching ants — ImageData per-pixel, two passes ───────────────
            const dashPeriod = 20;
            const offset = Math.floor(state.dashOffset) % dashPeriod;
            const id  = selectCtx.createImageData(W, H);
            const buf = id.data;
            for (let i = 0; i < state.boundaryPixels.length; i++) {
                const bi    = state.boundaryPixels[i] * 4;
                const black = ((i + offset) % dashPeriod) < 10;
                buf[bi]   = black ? 0   : 255;
                buf[bi+1] = black ? 0   : 255;
                buf[bi+2] = black ? 0   : 255;
                buf[bi+3] = 255;
            }
            selectCtx.putImageData(id, 0, 0);
        }
    }

    if (state.isDragging && (state.currentTool === 'rect-marquee' || state.currentTool === 'marquee' || state.currentTool === 'smart')) {
        const x = Math.min(state.dragStart.x, state.dragEnd.x);
        const y = Math.min(state.dragStart.y, state.dragEnd.y);
        const w = Math.abs(state.dragEnd.x - state.dragStart.x);
        const h = Math.abs(state.dragEnd.y - state.dragStart.y);
        selectCtx.save();
        if (state.currentTool === 'rect-marquee') {
            selectCtx.strokeStyle = 'rgba(255,255,255,0.9)';
            selectCtx.fillStyle   = 'rgba(255,255,255,0.06)';
        } else {
            selectCtx.strokeStyle = 'rgba(0,200,255,0.9)';
            selectCtx.fillStyle   = 'rgba(0,150,255,0.1)';
        }
        selectCtx.lineWidth = 1.5; selectCtx.setLineDash([5, 3]);
        selectCtx.lineDashOffset = -(state.dashOffset % 8);
        selectCtx.fillRect(x, y, w, h); selectCtx.strokeRect(x, y, w, h);
        selectCtx.restore();
    }

    if (state.currentTool === 'lasso' && state.lassoActive && state.lassoPoints.length > 1) {
        selectCtx.save();
        selectCtx.beginPath();
        selectCtx.moveTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        for (let i = 1; i < state.lassoPoints.length; i++)
            selectCtx.lineTo(state.lassoPoints[i].x, state.lassoPoints[i].y);
        selectCtx.lineTo(state.lassoPoints[0].x, state.lassoPoints[0].y);
        selectCtx.strokeStyle = 'rgba(255,255,255,0.85)'; selectCtx.lineWidth = 1.5;
        selectCtx.setLineDash([5, 3]); selectCtx.lineDashOffset = -state.dashOffset * 2;
        selectCtx.stroke();
        selectCtx.setLineDash([]);
        selectCtx.beginPath();
        selectCtx.arc(state.lassoPoints[0].x, state.lassoPoints[0].y, 4, 0, Math.PI * 2);
        selectCtx.fillStyle = 'rgba(255,220,0,0.9)'; selectCtx.fill();
        selectCtx.restore();
    }

    if (state.isDragging && state.currentTool === 'quick') {
        selectCtx.save();
        selectCtx.strokeStyle = 'rgba(255,255,255,0.85)';
        selectCtx.lineWidth = 1.5; selectCtx.setLineDash([]);
        const r = parseInt(dom.brushSize().value, 10);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, r, 0, Math.PI * 2);
        selectCtx.stroke(); selectCtx.restore();
    }

    if (state.aiPainting && state.currentTool === 'ai') {
        selectCtx.save();
        selectCtx.strokeStyle = state.aiPaintType === 'fg' ? 'rgba(80,220,80,0.9)' : 'rgba(220,60,60,0.9)';
        selectCtx.lineWidth = 2; selectCtx.setLineDash([]);
        selectCtx.beginPath();
        selectCtx.arc(state.dragEnd.x, state.dragEnd.y, 10, 0, Math.PI * 2);
        selectCtx.stroke(); selectCtx.restore();
    }

    if (state.currentTool === 'ai' && state.aiHints.length > 0) {
        selectCtx.save(); selectCtx.setLineDash([]);
        for (const h of state.aiHints) {
            const isFg = h.type === 'fg';
            selectCtx.beginPath(); selectCtx.arc(h.x, h.y, 7, 0, Math.PI * 2);
            selectCtx.strokeStyle = isFg ? 'rgba(255,255,255,0.7)' : 'rgba(255,180,180,0.7)';
            selectCtx.lineWidth = 1.5; selectCtx.stroke();
            selectCtx.beginPath(); selectCtx.arc(h.x, h.y, 5, 0, Math.PI * 2);
            selectCtx.fillStyle = isFg ? 'rgba(60,210,60,0.95)' : 'rgba(210,50,50,0.95)';
            selectCtx.fill();
        }
        selectCtx.restore();
    }

    // ── Layer boundary overlay ────────────────────────────────────────────────
    // Shown when: Bounds toggle is on, transform tool is active,
    // OR the layer visually overflows the document boundary.
    {
        const active = layerStore.getActiveLayer();
        if (active && active.content && active.content.width) {
            const lw  = active.content.width;
            const lh  = active.content.height;
            const ox  = active.offsetX  || 0;
            const oy  = active.offsetY  || 0;
            const sx  = (active.scaleX  ?? 1) * (active.flipH ? -1 : 1);
            const sy  = (active.scaleY  ?? 1) * (active.flipV ? -1 : 1);
            const rot = ((active.rotation || 0) * Math.PI) / 180;
            const cx  = ox + lw / 2;
            const cy  = oy + lh / 2;
            const hw  = lw / 2 * Math.abs(sx);
            const hh  = lh / 2 * Math.abs(sy);

            // Auto-show boundary when the layer spills outside the document
            const overflows = (cx - hw < 0 || cy - hh < 0 || cx + hw > W || cy + hh > H);

            if (state.showLayerBounds || state.currentTool === 'transform' || overflows) {
                selectCtx.save();
                selectCtx.translate(cx, cy);
                if (rot !== 0) selectCtx.rotate(rot);
                // Dashed boundary rect — orange tint when overflowing, blue otherwise
                selectCtx.strokeStyle = overflows ? 'rgba(255,160,60,0.9)' : 'rgba(100,180,255,0.9)';
                selectCtx.lineWidth   = 1;
                selectCtx.setLineDash([5, 4]);
                selectCtx.lineDashOffset = -state.dashOffset * 1.5;
                selectCtx.strokeRect(-hw, -hh, hw * 2, hh * 2);
                // Corner dots
                selectCtx.setLineDash([]);
                selectCtx.fillStyle = overflows ? 'rgba(255,160,60,0.95)' : 'rgba(100,180,255,0.95)';
                for (const [dx, dy] of [[-hw,-hh],[hw,-hh],[hw,hh],[-hw,hh]]) {
                    selectCtx.beginPath();
                    selectCtx.arc(dx, dy, 3, 0, Math.PI * 2);
                    selectCtx.fill();
                }
                selectCtx.restore();
            }
        }
    }
    // ── Transform handles overlay ─────────────────────────────────────────────
    // Drawn when the transform tool is active.
    if (state.currentTool === 'transform' && isTransformActive()) {
        const handles = getTransformHandles();
        if (handles) {
            const { tl, tc, tr, ml, mr, bl, bc, br, rot: rotH, _cx, _cy, _hw, _hh, _rot: angle } = handles;

            // ── Bounding rect + rotation handle stem (in local rotated space) ──
            selectCtx.save();
            selectCtx.translate(_cx, _cy);
            selectCtx.rotate(angle);
            selectCtx.strokeStyle = 'rgba(255,255,255,0.9)';
            selectCtx.lineWidth   = 1.5;
            selectCtx.setLineDash([]);
            selectCtx.shadowColor = 'rgba(0,0,0,0.55)';
            selectCtx.shadowBlur  = 3;
            selectCtx.strokeRect(-_hw, -_hh, _hw * 2, _hh * 2);
            // Stem to rotation handle
            selectCtx.beginPath();
            selectCtx.moveTo(0, -_hh);
            selectCtx.lineTo(0, -_hh - 32);
            selectCtx.strokeStyle = 'rgba(255,255,255,0.65)';
            selectCtx.lineWidth   = 1;
            selectCtx.stroke();
            selectCtx.restore();

            // ── Scale / edge handles ──────────────────────────────────────────
            const SCALE_HANDLES = [
                { pos: tl, corner: true }, { pos: tc, corner: false },
                { pos: tr, corner: true }, { pos: ml, corner: false },
                { pos: mr, corner: false }, { pos: bl, corner: true },
                { pos: bc, corner: false }, { pos: br, corner: true },
            ];

            for (const { pos: hp, corner } of SCALE_HANDLES) {
                selectCtx.save();
                selectCtx.translate(hp.x, hp.y);
                selectCtx.rotate(angle);
                selectCtx.fillStyle   = '#ffffff';
                selectCtx.strokeStyle = 'rgba(0,0,0,0.6)';
                selectCtx.lineWidth   = 1;
                selectCtx.setLineDash([]);
                selectCtx.shadowColor = 'rgba(0,0,0,0.4)';
                selectCtx.shadowBlur  = 4;
                const S = corner ? 9 : 7;  // corners slightly larger
                selectCtx.fillRect(-S/2, -S/2, S, S);
                selectCtx.strokeRect(-S/2, -S/2, S, S);
                selectCtx.restore();
            }

            // ── Rotation handle (circle) ──────────────────────────────────────
            selectCtx.save();
            selectCtx.beginPath();
            selectCtx.arc(rotH.x, rotH.y, 8, 0, Math.PI * 2);
            selectCtx.fillStyle   = '#ffffff';
            selectCtx.strokeStyle = 'rgba(0,0,0,0.55)';
            selectCtx.lineWidth   = 1.5;
            selectCtx.setLineDash([]);
            selectCtx.shadowColor = 'rgba(0,0,0,0.45)';
            selectCtx.shadowBlur  = 4;
            selectCtx.fill();
            selectCtx.stroke();
            // Draw a small curved arrow icon inside the circle to indicate rotate
            selectCtx.strokeStyle = 'rgba(60,60,60,0.85)';
            selectCtx.lineWidth   = 1.5;
            selectCtx.shadowBlur  = 0;
            selectCtx.beginPath();
            selectCtx.arc(rotH.x, rotH.y, 4, -Math.PI * 0.75, Math.PI * 0.25);
            selectCtx.stroke();
            // Arrow tip
            const atx = rotH.x + 4 * Math.cos(Math.PI * 0.25);
            const aty = rotH.y + 4 * Math.sin(Math.PI * 0.25);
            selectCtx.beginPath();
            selectCtx.moveTo(atx - 2, aty - 2);
            selectCtx.lineTo(atx + 2, aty + 1);
            selectCtx.lineTo(atx - 1, aty + 3);
            selectCtx.stroke();
            selectCtx.restore();

            // ── Centre crosshair ──────────────────────────────────────────────
            selectCtx.save();
            selectCtx.strokeStyle = 'rgba(255,255,255,0.75)';
            selectCtx.lineWidth   = 1;
            selectCtx.setLineDash([]);
            selectCtx.shadowBlur  = 0;
            selectCtx.beginPath();
            selectCtx.moveTo(_cx - 8, _cy); selectCtx.lineTo(_cx + 8, _cy);
            selectCtx.moveTo(_cx, _cy - 8); selectCtx.lineTo(_cx, _cy + 8);
            selectCtx.stroke();
            // Centre dot
            selectCtx.beginPath();
            selectCtx.arc(_cx, _cy, 2.5, 0, Math.PI * 2);
            selectCtx.fillStyle = 'rgba(255,255,255,0.85)';
            selectCtx.fill();
            selectCtx.restore();
        }
    }
}

// ─── Animation loop ───────────────────────────────────────────────────────────
export function startAnimationLoop() {
    function animate(ts) {
        if (!state.lastTimestamp) state.setLastTimestamp(ts);
        state.setDashOffset((state.dashOffset + (ts - state.lastTimestamp) * 0.025) % 200);
        state.setLastTimestamp(ts);
        renderOverlay();
        requestAnimationFrame(animate);
    }
    requestAnimationFrame(animate);
}
