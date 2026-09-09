/**
 * obj-remove.js — AI Object Remover.
 * Supports two models selectable via toolbar dropdown:
 *   - MI-GAN  (ONNX, fast 1-3s, good general quality)
 *   - LaMa    (PyTorch, 10-20s, seamless results, best for large areas & textures)
 *
 * Sends image + mask to /remove-object on the local server.
 * Places result on a new layer — fully undoable.
 *
 * Overlay: teal/orange "disintegrate" effect.
 */

import { layerStore }                     from './layers.js';
import { historyManager, _cloneContent }  from './history.js';
import { requestRender }                  from './renderer.js';
import { updateUndoRedoBtns, showStatus } from './ui.js';
import * as state                         from './state.js';

const API_BASE = (window.location.port === '7790' || window.location.port === '')
    ? '' : 'http://127.0.0.1:7790';

let _busy        = false;
let _removeCount = 0;

// ─── Overlay ──────────────────────────────────────────────────────────────────
let _overlayCanvas = null;
let _overlayRAF    = null;

function _bbox(mask, w, h) {
    let x1 = w, y1 = h, x2 = 0, y2 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (mask[y * w + x] > 0) {
            if (x < x1) x1 = x; if (x > x2) x2 = x;
            if (y < y1) y1 = y; if (y > y2) y2 = y;
        }
    }
    return (x2 > x1 && y2 > y1) ? { x1, y1, x2, y2 } : null;
}

function _startOverlay() {
    _stopOverlay();
    const mask = state.globalSelectionMask;
    const docW = state.canvasWidth, docH = state.canvasHeight;
    if (!mask || !docW || !docH) return;
    if (!mask.some(v => v > 0)) return;

    const imgCanvas = document.getElementById('imageCanvas');
    if (!imgCanvas) return;

    const workspace = imgCanvas.parentElement;
    const cv = document.createElement('canvas');
    cv.id     = 'orOverlayCanvas';
    cv.width  = docW;
    cv.height = docH;
    // Match gen-fill overlay canvas positioning
    cv.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;z-index:50;';
    workspace.appendChild(cv);
    _overlayCanvas = cv;

    const ctx = cv.getContext('2d');
    const W = docW, H = docH;
    const startTime = performance.now();
    const bbox = _bbox(mask, W, H);

    const bx = bbox ? bbox.x1 : 0, by = bbox ? bbox.y1 : 0;
    const bw = bbox ? (bbox.x2 - bbox.x1) : W;
    const bh = bbox ? (bbox.y2 - bbox.y1) : H;

    // Clipping path builder (row-span based — same approach as gen-fill)
    function _applyMaskClip(ctx2d) {
        ctx2d.beginPath();
        for (let y = 0; y < H; y++) {
            let inSpan = false, spanX = 0;
            for (let x = 0; x <= W; x++) {
                const on = x < W && mask[y * W + x] > 0;
                if (on && !inSpan)  { inSpan = true; spanX = x; }
                else if (!on && inSpan) { inSpan = false; ctx2d.rect(spanX, y, x - spanX, 1); }
            }
        }
        ctx2d.clip();
    }

    // Disintegrate particles — sparse squares flying upward, fading out
    // Color palette: teal (#14b8a6) + amber (#f59e0b) — distinct from gen-fill purple
    const PARTICLES = 80;
    const particles = Array.from({ length: PARTICLES }, () => ({
        x:     bx + Math.random() * bw,
        y:     by + Math.random() * bh,
        vx:    (Math.random() - 0.5) * 0.6,
        vy:    -(0.4 + Math.random() * 0.9),   // drift upward
        size:  1.5 + Math.random() * 3.5,
        life:  0.4 + Math.random() * 0.6,       // lifetime 0–1
        decay: 0.004 + Math.random() * 0.008,
        color: Math.random() > 0.4 ? '#14b8a6' : '#f59e0b',
        phase: Math.random() * Math.PI * 2,
    }));

    function draw(now) {
        const t = (now - startTime) / 1000;
        const fadeIn = Math.min(1, t / 0.25);

        ctx.clearRect(0, 0, W, H);
        ctx.save();
        _applyMaskClip(ctx);

        // ── Dark teal tint over mask ──
        const tint = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
        tint.addColorStop(0,   `rgba(0,60,60,${0.35 * fadeIn})`);
        tint.addColorStop(0.5, `rgba(0,40,50,${0.22 * fadeIn})`);
        tint.addColorStop(1,   `rgba(10,50,40,${0.32 * fadeIn})`);
        ctx.fillStyle = tint;
        ctx.fillRect(0, 0, W, H);

        // ── Horizontal scan line sweep (eraser style) ──
        const scanY = by + (((t * 0.45) % 1.4) - 0.2) * bh;
        const scan  = ctx.createLinearGradient(bx, scanY - bh * 0.15, bx, scanY + bh * 0.15);
        scan.addColorStop(0,   'rgba(20,184,166,0)');
        scan.addColorStop(0.4, `rgba(20,184,166,${0.18 * fadeIn})`);
        scan.addColorStop(0.5, `rgba(100,220,210,${0.30 * fadeIn})`);
        scan.addColorStop(0.6, `rgba(20,184,166,${0.18 * fadeIn})`);
        scan.addColorStop(1,   'rgba(20,184,166,0)');
        ctx.fillStyle = scan;
        ctx.fillRect(bx, scanY - bh * 0.15, bw, bh * 0.3);

        // ── Disintegrate particles ──
        for (const p of particles) {
            p.x    += p.vx;
            p.y    += p.vy;
            p.life -= p.decay;
            if (p.life <= 0) {
                // Respawn inside mask bbox
                p.x    = bx + Math.random() * bw;
                p.y    = by + Math.random() * bh;
                p.life = 0.4 + Math.random() * 0.6;
                p.vy   = -(0.4 + Math.random() * 0.9);
                p.vx   = (Math.random() - 0.5) * 0.6;
            }
            const alpha = p.life * fadeIn * (0.6 + 0.4 * Math.sin(p.phase + t * 4));
            ctx.fillStyle = p.color + Math.round(alpha * 255).toString(16).padStart(2, '0');
            ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
        }

        ctx.restore();

        // ── Teal dashed border around bbox ──
        if (bbox) {
            const dash = (t * 18) % 20;
            ctx.save();
            ctx.setLineDash([5, 5]);
            ctx.lineDashOffset = -dash;
            ctx.strokeStyle = `rgba(20,184,166,${(0.5 + 0.5 * Math.sin(t * Math.PI * 1.4)) * fadeIn})`;
            ctx.lineWidth   = 1.5;
            ctx.strokeRect(bbox.x1 + 0.5, bbox.y1 + 0.5, bbox.x2 - bbox.x1 - 1, bbox.y2 - bbox.y1 - 1);
            ctx.restore();

            // Corner dots (amber)
            for (const [cx, cy] of [[bbox.x1,bbox.y1],[bbox.x2,bbox.y1],[bbox.x2,bbox.y2],[bbox.x1,bbox.y2]]) {
                ctx.beginPath();
                ctx.arc(cx, cy, 3, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(245,158,11,${0.8 * fadeIn})`;
                ctx.fill();
            }
        }

        _overlayRAF = requestAnimationFrame(draw);
    }

    _overlayRAF = requestAnimationFrame(draw);
}

function _stopOverlay(fadeOut = false) {
    if (_overlayRAF) { cancelAnimationFrame(_overlayRAF); _overlayRAF = null; }
    if (_overlayCanvas) {
        if (fadeOut) {
            _overlayCanvas.style.transition = 'opacity 0.4s ease';
            _overlayCanvas.style.opacity    = '0';
            const el = _overlayCanvas;
            setTimeout(() => el.remove(), 450);
        } else {
            _overlayCanvas.remove();
        }
        _overlayCanvas = null;
    }
}

// ─── Public API ───────────────────────────────────────────────────────────────
export function initObjRemove() {
    const btn = document.getElementById('objRemoveBtn');
    if (!btn) return;
    btn.addEventListener('click', _run);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function _getModel() {
    return document.getElementById('objRemoveModel')?.value || 'migan';
}

function _modelLabel(model) {
    return model === 'lama' ? 'LaMa' : 'MI-GAN';
}

function _modelHint(model) {
    return model === 'lama'
        ? '🦙 LaMa — quality mode, please wait (~10–20s)…'
        : '⚡ MI-GAN — fast removal…';
}

// ─── Run ──────────────────────────────────────────────────────────────────────
async function _run() {
    if (_busy) return;

    const layer = layerStore.getActiveLayer();
    if (!layer?.content?.imageData) {
        showStatus('⚠ No active raster layer.'); return;
    }
    const mask = state.globalSelectionMask;
    if (!mask || !mask.some(v => v > 0)) {
        showStatus('⚠ Make a selection first — select the object to remove.'); return;
    }

    const model = _getModel();

    _busy = true;
    _setBusy(true, model);
    _startOverlay();
    showStatus(_modelHint(model));

    try {
        const docW = state.canvasWidth, docH = state.canvasHeight;

        const imgCanvas = document.getElementById('imageCanvas');
        const imgBlob = await new Promise(r => imgCanvas.toBlob(r, 'image/png'));

        // Mask → PNG (white=remove, black=keep)
        // For MI-GAN: tiny random noise on boundary breaks determinism on re-runs.
        // For LaMa: send a clean binary mask — noise corrupts its Fourier convolutions.
        const mc   = Object.assign(document.createElement('canvas'), { width: docW, height: docH });
        const mctx = mc.getContext('2d');
        const mId  = mctx.createImageData(docW, docH);
        const addNoise = (model === 'migan');
        for (let i = 0; i < mask.length; i++) {
            const inMask = mask[i] > 0;
            let v;
            if (addNoise) {
                const noise = inMask ? (Math.random() > 0.97 ? 0 : 255) : (Math.random() > 0.99 ? 255 : 0);
                v = inMask ? noise : 0;
            } else {
                v = inMask ? 255 : 0;
            }
            mId.data[i * 4]     = v;
            mId.data[i * 4 + 1] = v;
            mId.data[i * 4 + 2] = v;
            mId.data[i * 4 + 3] = 255;
        }
        mctx.putImageData(mId, 0, 0);
        const maskBlob = await new Promise(r => mc.toBlob(r, 'image/png'));

        const fd = new FormData();
        fd.append('image', imgBlob,  'layer.png');
        fd.append('mask',  maskBlob, 'mask.png');
        fd.append('model', model);

        // LaMa can take 20s on large images — give it 3 min timeout
        const timeout = model === 'lama' ? 180000 : 120000;

        const t0   = performance.now();
        const resp = await fetch(API_BASE + '/remove-object', {
            method: 'POST', body: fd,
            signal: AbortSignal.timeout(timeout),
        });
        const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

        if (!resp.ok) {
            const e = await resp.json().catch(() => ({}));
            throw new Error(e.error || 'Server ' + resp.status);
        }

        const resultBlob = await resp.blob();
        const bmp  = await createImageBitmap(resultBlob);
        const rc   = Object.assign(document.createElement('canvas'), { width: docW, height: docH });
        rc.getContext('2d').drawImage(bmp, 0, 0, docW, docH);
        const resultData = rc.getContext('2d').getImageData(0, 0, docW, docH);

        _stopOverlay(true);

        const name = `Removed-${_modelLabel(model)}(${++_removeCount})`;
        const newL = layerStore.createLayer({ name, imageData: resultData, width: docW, height: docH });
        layerStore.setLayerTransform(newL.id, { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 });
        historyManager.push({
            kind: 'layerCreated',
            snapshot: {
                id: newL.id, name: newL.name,
                visible: newL.visible, opacity: newL.opacity,
                blendMode: newL.blendMode, locked: newL.locked,
                offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1,
                content: _cloneContent(newL.content),
            },
            toolBefore: state.currentTool, toolAfter: state.currentTool,
        });

        requestRender();
        updateUndoRedoBtns();
        showStatus(`⬡ ${_modelLabel(model)} done (${elapsed}s) — "${name}" added. Ctrl+Z to undo.`);

    } catch (err) {
        _stopOverlay(false);
        const offline = err.name === 'TypeError' || err.message.includes('fetch') || err.message.includes('Failed');
        showStatus(offline
            ? '⚠ Cannot reach server — make sure python server.py is running (port 7790)'
            : '✕ ' + err.message);
        console.error('[obj-remove] ERROR:', err);
    } finally {
        _busy = false;
        _setBusy(false, model);
    }
}

function _setBusy(on, model = 'migan') {
    const btn = document.getElementById('objRemoveBtn');
    const sel = document.getElementById('objRemoveModel');
    if (!btn) return;
    btn.disabled    = on;
    sel && (sel.disabled = on);
    if (on) {
        btn.textContent = model === 'lama' ? '🦙 Processing…' : '⬡ Removing…';
    } else {
        btn.textContent = '⬡ Remove Object';
    }
}
