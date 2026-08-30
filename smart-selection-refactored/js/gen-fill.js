/**
 * gen-fill.js — Generative Fill (Firefly-style).
 *
 * Opens only when the user clicks "✦ Gen Fill" in the options bar.
 * Two modes: float (draggable, 420px wide) or docked (compact strip in sidebar).
 * CSS lives in css/gen-fill.css — not injected here.
 */

import { layerStore }                     from './layers.js';
import { historyManager, _cloneContent }  from './history.js';
import { requestRender }                  from './renderer.js';
import { updateUndoRedoBtns, showStatus } from './ui.js';
import * as state                         from './state.js';
import { onMaskChange }                   from './selection.js';

const API_BASE = (window.location.port === '7790' || window.location.port === '')
    ? '' : 'http://127.0.0.1:7790';

// ── Flip to false when the real server is online ──────────────────────────────
const _MOCK = true;

let _open       = false;
let _docked     = false;
let _generating = false;
let _fillCount  = 0;
let _float      = null;
let _dock       = null;
let _container  = null;

// ─── Canvas overlay animation ─────────────────────────────────────────────────
// The overlay canvas is the same intrinsic size as imageCanvas and lives inside
// the canvasWorkspace element (which receives the zoom/pan CSS transform).
// This makes it naturally adaptive to any zoom level and works for irregular
// magic-wand style selections — we draw only over selected pixels.
let _overlayCanvas = null;
let _overlayRAF    = null;

function _startOverlay() {
    _stopOverlay();
    const mask = state.globalSelectionMask;
    const docW = state.canvasWidth, docH = state.canvasHeight;
    if (!mask || !docW || !docH) return;
    if (!mask.some(v => v > 0)) return;

    const imgCanvas = document.getElementById('imageCanvas');
    if (!imgCanvas) return;

    // Create overlay canvas at the same intrinsic size as imageCanvas,
    // positioned on top of it inside canvasWorkspace (zoom-aware).
    const workspace = imgCanvas.parentElement;
    const cv = document.createElement('canvas');
    cv.id     = 'gfOverlayCanvas';
    cv.width  = docW;
    cv.height = docH;
    workspace.appendChild(cv);
    _overlayCanvas = cv;

    const ctx = cv.getContext('2d');
    const W = docW, H = docH;
    const startTime = performance.now();

    // Build a clipping path from the selection mask so effect only appears on selected pixels
    function _applyMaskClip(ctx2d) {
        ctx2d.beginPath();
        // Walk the mask and build a rough path — for performance, scan row spans
        for (let y = 0; y < H; y++) {
            let inSpan = false, spanX = 0;
            for (let x = 0; x <= W; x++) {
                const on = x < W && mask[y * W + x] > 0;
                if (on && !inSpan) { inSpan = true; spanX = x; }
                else if (!on && inSpan) {
                    inSpan = false;
                    ctx2d.rect(spanX, y, x - spanX, 1);
                }
            }
        }
        ctx2d.clip();
    }

    // Particle pool — seeded inside the bbox of the mask
    const bbox = _bbox(mask, W, H);
    const bx = bbox ? bbox.x1 : 0, by = bbox ? bbox.y1 : 0;
    const bw2 = bbox ? (bbox.x2 - bbox.x1) : W;
    const bh2 = bbox ? (bbox.y2 - bbox.y1) : H;
    const PARTICLES = 65;
    const pts = Array.from({ length: PARTICLES }, () => ({
        x: bx + Math.random() * bw2,
        y: by + Math.random() * bh2,
        vx: (Math.random() - 0.5) * 0.7,
        vy: (Math.random() - 0.5) * 0.7,
        r:  1.4 + Math.random() * 2.6,
        phase: Math.random() * Math.PI * 2,
        speed: 0.016 + Math.random() * 0.024,
    }));

    function draw(now) {
        const t  = (now - startTime) / 1000;
        const bwAlpha = Math.min(1, t / 0.3);

        ctx.clearRect(0, 0, W, H);
        ctx.save();
        _applyMaskClip(ctx);

        // ── Base tint over mask ──
        const grad = ctx.createLinearGradient(bx, by, bx + bw2, by + bh2);
        grad.addColorStop(0,   `rgba(90,40,160,${0.30 * bwAlpha})`);
        grad.addColorStop(0.5, `rgba(55,15,115,${0.20 * bwAlpha})`);
        grad.addColorStop(1,   `rgba(110,50,200,${0.30 * bwAlpha})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        // ── Diagonal shimmer sweep ──
        const shimX = ((t * 0.32) % 1.7 - 0.35) * W;
        const shim  = ctx.createLinearGradient(shimX - W * 0.3, by, shimX + W * 0.3, by + bh2 * 0.4);
        shim.addColorStop(0,   'rgba(180,120,255,0)');
        shim.addColorStop(0.4, `rgba(180,120,255,${0.22 * bwAlpha})`);
        shim.addColorStop(0.6, `rgba(220,180,255,${0.34 * bwAlpha})`);
        shim.addColorStop(1,   'rgba(180,120,255,0)');
        ctx.fillStyle = shim;
        ctx.fillRect(0, 0, W, H);

        // ── Particles (bounce within bbox) ──
        for (const p of pts) {
            p.x += p.vx; p.y += p.vy;
            if (p.x < bx)        { p.x = bx;        p.vx = Math.abs(p.vx); }
            if (p.x > bx + bw2)  { p.x = bx + bw2;  p.vx = -Math.abs(p.vx); }
            if (p.y < by)        { p.y = by;        p.vy = Math.abs(p.vy); }
            if (p.y > by + bh2)  { p.y = by + bh2;  p.vy = -Math.abs(p.vy); }
            const alpha = (0.4 + 0.6 * Math.sin(p.phase + t * p.speed * Math.PI * 2)) * bwAlpha;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(200,155,255,${alpha * 0.85})`;
            ctx.fill();
        }

        ctx.restore(); // un-clip

        // ── Pulsing border drawn around bbox (no clip needed) ──
        if (bbox) {
            const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 1.7);
            ctx.strokeStyle = `rgba(167,108,255,${pulse * bwAlpha})`;
            ctx.lineWidth   = Math.max(1, 1.5);
            ctx.strokeRect(bbox.x1 + 0.5, bbox.y1 + 0.5, bbox.x2 - bbox.x1 - 1, bbox.y2 - bbox.y1 - 1);

            // Corner sparks
            const cs = 10 + 5 * Math.sin(t * Math.PI * 2.1);
            for (const [cx, cy] of [[bbox.x1, bbox.y1],[bbox.x2, bbox.y1],[bbox.x2, bbox.y2],[bbox.x1, bbox.y2]]) {
                const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, cs);
                sg.addColorStop(0,   `rgba(220,175,255,${0.65 * bwAlpha})`);
                sg.addColorStop(1,   'rgba(220,175,255,0)');
                ctx.fillStyle = sg;
                ctx.beginPath(); ctx.arc(cx, cy, cs, 0, Math.PI * 2); ctx.fill();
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
            _overlayCanvas.classList.add('fade-out');
            const el = _overlayCanvas;
            setTimeout(() => el.remove(), 500);
        } else {
            _overlayCanvas.remove();
        }
        _overlayCanvas = null;
    }
}

// ─── Panel HTML (same for both float and docked) ──────────────────────────────
function _html(docked) {
    const dockIcon = docked
        ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="9 3 3 3 3 9"/><polyline points="15 21 21 21 21 15"/><line x1="3" y1="3" x2="10" y2="10"/><line x1="21" y1="21" x2="14" y2="14"/></svg>';
    return `
<div class="gf-header">
    <span class="gf-title">&#10022; Generative Fill</span>
    <div class="gf-header-btns">
        <button class="gf-dock-btn" title="${docked ? 'Float panel' : 'Dock to sidebar'}">${dockIcon}</button>
        <button class="gf-close-btn" title="Close">&#x2715;</button>
    </div>
</div>
<div class="gf-body">
    <textarea class="gf-prompt-input" rows="2"
        placeholder="Describe what to fill\u2026 (blank = content-aware)"
        autocomplete="off" spellcheck="false"></textarea>
    <div class="gf-row">
        <button class="gf-gen-btn">
            <svg class="gf-spinner" width="13" height="13" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
            </svg>
            <span class="gf-btn-label">&#10022; Generate</span>
        </button>
        <button class="gf-adv-toggle">&#x2699; Settings</button>
    </div>
    <div class="gf-adv-panel">
        <label class="gf-adv-label">Steps <input class="gf-adv-input gf-steps" type="number" value="28" min="4" max="50"></label>
        <label class="gf-adv-label">Guidance <input class="gf-adv-input gf-guid" type="number" value="30" min="1" max="35" step="0.5"></label>
        <label class="gf-adv-label">Seed <input class="gf-adv-input gf-seed" type="number" placeholder="rand" min="-1" title="-1 or blank = random"></label>
    </div>
    <div class="gf-status"></div>
</div>`;
}

// ─── Wire a panel element ─────────────────────────────────────────────────────
function _wire(el, docked) {
    el.innerHTML = _html(docked);
    el.querySelector('.gf-dock-btn').addEventListener('click',  () => _toggleDock());
    el.querySelector('.gf-close-btn').addEventListener('click', () => closeGenFill());
    el.querySelector('.gf-adv-toggle').addEventListener('click', () => {
        el.querySelector('.gf-adv-panel').classList.toggle('open');
    });
    el.querySelector('.gf-gen-btn').addEventListener('click', _run);
    el.querySelector('.gf-prompt-input').addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); _run(); }
    });
}

// ─── Active element helpers ───────────────────────────────────────────────────
function _active()   { return _docked ? _dock  : _float; }
function _q(sel)     { return _active()?.querySelector(sel); }

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initGenFill() {
    _container = document.querySelector('.canvas-container');
    if (_container && getComputedStyle(_container).position === 'static') {
        _container.style.position = 'relative';
    }

    // Float panel — lives in .canvas-container so it's unaffected by canvas zoom/pan
    _float = document.createElement('div');
    _float.id = 'genFillFloat';
    _wire(_float, false);
    if (_container) _container.appendChild(_float);

    // Docked panel — lives in the layers sidebar above the opacity bar
    _dock = document.createElement('div');
    _dock.id = 'genFillDock';
    _wire(_dock, true);
    const opacityBar = document.querySelector('.layers-opacity-bar');
    if (opacityBar) opacityBar.parentElement.insertBefore(_dock, opacityBar);

    // Drag-to-move for float panel (drag the header)
    let _dragStartX = 0, _dragStartY = 0, _panelStartX = 0, _panelStartY = 0, _dragging = false;
    _float.addEventListener('mousedown', e => {
        if (!e.target.closest('.gf-header') || e.target.closest('button')) return;
        _dragging   = true;
        _dragStartX = e.clientX;
        _dragStartY = e.clientY;
        _panelStartX = parseInt(_float.style.left, 10) || 0;
        _panelStartY = parseInt(_float.style.top,  10) || 0;
        e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
        if (!_dragging) return;
        const cr = _container.getBoundingClientRect();
        const x  = _panelStartX + (e.clientX - _dragStartX);
        const y  = _panelStartY + (e.clientY - _dragStartY);
        _float.style.left = Math.max(0, Math.min(cr.width  - _float.offsetWidth,  x)) + 'px';
        _float.style.top  = Math.max(0, Math.min(cr.height - _float.offsetHeight, y)) + 'px';
    });
    window.addEventListener('mouseup', () => { _dragging = false; });

    // Prevent canvas zoom when scrolling inside the float panel
    _float.addEventListener('wheel', e => { e.stopPropagation(); }, { passive: true });

    // Mask change — only repositions float if already open
    onMaskChange((mask, w, h) => {
        if (_open && !_docked) _reposition(mask, w, h);
    });
}

// ─── Public API ───────────────────────────────────────────────────────────────
export function openGenFill() {
    _open = true;
    _show();
    const btn = document.getElementById('gfToggleBtn');
    if (btn) btn.classList.add('active');
}

export function closeGenFill() {
    _open = false;
    if (_float) _float.style.display = 'none';
    if (_dock)  _dock.style.display  = 'none';
    const btn = document.getElementById('gfToggleBtn');
    if (btn) btn.classList.remove('active');
}

export function isGenFillOpen() { return _open; }

// ─── Show correct panel ───────────────────────────────────────────────────────
function _show() {
    if (_docked) {
        if (_float) _float.style.display = 'none';
        if (_dock)  _dock.style.display  = 'flex';
    } else {
        if (_dock)  _dock.style.display  = 'none';
        if (_float) {
            _float.style.display = 'flex';
            _reposition(state.globalSelectionMask, state.canvasWidth, state.canvasHeight);
        }
    }
}

function _toggleDock() {
    _docked = !_docked;
    _wire(_float, false);
    _wire(_dock,  true);
    if (_open) _show();
}

// ─── Float positioning (container-relative, zoom-independent) ─────────────────
function _reposition(mask, docW, docH) {
    if (!_float || !_container) return;
    const imgCanvas = document.getElementById('imageCanvas');
    if (!imgCanvas) return;

    const cr  = _container.getBoundingClientRect();
    const cvr = imgCanvas.getBoundingClientRect();
    const PW  = 420;

    let left, top;

    const bbox = mask ? _bbox(mask, docW, docH) : null;
    if (bbox) {
        const sx   = cvr.width  / docW;
        const sy   = cvr.height / docH;
        const midX = cvr.left + (bbox.x1 + bbox.x2) / 2 * sx - cr.left;
        const botY = cvr.top  + bbox.y2 * sy + 14 - cr.top;
        left = midX - PW / 2;
        top  = botY;
    } else {
        left = (cr.width - PW) / 2;
        top  = cr.height * 0.65;
    }

    left = Math.max(8, Math.min(cr.width  - PW - 8, left));
    top  = Math.max(8, Math.min(cr.height - 160,    top));

    _float.style.left  = Math.round(left) + 'px';
    _float.style.top   = Math.round(top)  + 'px';
    _float.style.width = PW + 'px';
}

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

// ─── Status helpers ───────────────────────────────────────────────────────────
function _setStatus(msg) {
    const el = _q('.gf-status');
    if (!el) return;
    el.textContent = msg;
    el.style.display = msg ? 'block' : 'none';
}

function _setBusy(on) {
    _generating = on;
    const btn     = _q('.gf-gen-btn');
    const spinner = _q('.gf-spinner');
    const label   = _q('.gf-btn-label');
    const prompt  = _q('.gf-prompt-input');
    if (btn)     btn.disabled           = on;
    if (spinner) spinner.style.display  = on ? 'inline' : 'none';
    if (label)   label.textContent      = on ? 'Generating\u2026' : '\u2736 Generate';
    if (prompt)  prompt.disabled        = on;
}

// ─── Generate ─────────────────────────────────────────────────────────────────
async function _run() {
    if (_generating) return;

    const layer = layerStore.getActiveLayer();
    if (!layer?.content?.imageData) {
        showStatus('\u26a0 No active raster layer.'); return;
    }
    const mask = state.globalSelectionMask;
    if (!mask || !mask.some(v => v > 0)) {
        showStatus('\u26a0 Make a selection first.'); return;
    }

    const prompt   = (_q('.gf-prompt-input')?.value  || '').trim();
    const steps    = parseInt(_q('.gf-steps')?.value   || '28', 10);
    const guidance = parseFloat(_q('.gf-guid')?.value  || '30');
    const seedRaw  = _q('.gf-seed')?.value?.trim() || '';
    const seed     = (seedRaw === '' || seedRaw === '-1') ? -1 : parseInt(seedRaw, 10);

    _setBusy(true);
    _setStatus('');
    showStatus('\u2736 Generating fill\u2026');
    _startOverlay();

    try {
        const lw = layer.content.width, lh = layer.content.height;

        if (_MOCK) {
            // ── Mockup: simulate a 5.5-second generation delay ──────────────────
            await new Promise(r => setTimeout(r, 5500));

            // Create a plausible-looking tinted result layer
            const rc   = Object.assign(document.createElement('canvas'), { width: lw, height: lh });
            const rctx = rc.getContext('2d');
            // Copy original layer pixels
            rctx.putImageData(layer.content.imageData, 0, 0);
            // Apply a subtle violet tint over masked area to simulate AI output
            const docW = state.canvasWidth, docH = state.canvasHeight;
            const tintId = rctx.getImageData(0, 0, lw, lh);
            const ox = layer.offsetX || 0, oy = layer.offsetY || 0;
            const sx = Math.abs(layer.scaleX ?? 1), sy = Math.abs(layer.scaleY ?? 1);
            for (let py = 0; py < lh; py++) for (let px = 0; px < lw; px++) {
                const cx = Math.round(ox + lw / 2 + (px - lw / 2) * sx);
                const cy = Math.round(oy + lh / 2 + (py - lh / 2) * sy);
                if (cx < 0 || cx >= docW || cy < 0 || cy >= docH) continue;
                if (mask[cy * docW + cx] > 0) {
                    const i = (py * lw + px) * 4;
                    // Gentle dreamy tint (mock AI output feel)
                    tintId.data[i]   = Math.min(255, tintId.data[i]   * 0.6 + 80);
                    tintId.data[i+1] = Math.min(255, tintId.data[i+1] * 0.55 + 40);
                    tintId.data[i+2] = Math.min(255, tintId.data[i+2] * 0.7  + 120);
                }
            }
            const resultData = tintId;

            _stopOverlay(true);
            const name = 'AI_Fill(' + (++_fillCount) + ') [mock]';
            const newL = layerStore.createLayer({ name, imageData: resultData, width: lw, height: lh });
            layerStore.setLayerTransform(newL.id, {
                offsetX: layer.offsetX || 0, offsetY: layer.offsetY || 0,
                scaleX:  layer.scaleX  ?? 1, scaleY:  layer.scaleY  ?? 1,
            });
            historyManager.push({
                kind: 'layerCreated',
                snapshot: {
                    id: newL.id, name: newL.name,
                    visible: newL.visible, opacity: newL.opacity,
                    blendMode: newL.blendMode, locked: newL.locked,
                    content: _cloneContent(newL.content),
                },
                toolBefore: state.currentTool, toolAfter: state.currentTool,
            });
            requestRender();
            updateUndoRedoBtns();
            showStatus('\u2736 [Mock] Fill complete \u2014 "' + name + '" added.');
            return;
        }

        // ── Real path ─────────────────────────────────────────────────────────

        // Layer → PNG
        const ic = Object.assign(document.createElement('canvas'), { width: lw, height: lh });
        ic.getContext('2d').putImageData(layer.content.imageData, 0, 0);
        const imgBlob = await new Promise(r => ic.toBlob(r, 'image/png'));

        // Mask → PNG (white = fill, black = keep), mapped from doc-space to layer-space
        const docW = state.canvasWidth, docH = state.canvasHeight;
        const mc   = Object.assign(document.createElement('canvas'), { width: lw, height: lh });
        const mctx = mc.getContext('2d');
        const mId  = mctx.createImageData(lw, lh);
        const ox = layer.offsetX || 0, oy = layer.offsetY || 0;
        const sx = Math.abs(layer.scaleX ?? 1), sy = Math.abs(layer.scaleY ?? 1);
        for (let py = 0; py < lh; py++) for (let px = 0; px < lw; px++) {
            const cx = Math.round(ox + lw / 2 + (px - lw / 2) * sx);
            const cy = Math.round(oy + lh / 2 + (py - lh / 2) * sy);
            if (cx < 0 || cx >= docW || cy < 0 || cy >= docH) continue;
            const v = mask[cy * docW + cx] > 0 ? 255 : 0;
            const i = (py * lw + px) * 4;
            mId.data[i] = v; mId.data[i+1] = v; mId.data[i+2] = v; mId.data[i+3] = 255;
        }
        mctx.putImageData(mId, 0, 0);
        const maskBlob = await new Promise(r => mc.toBlob(r, 'image/png'));

        // POST
        const fd = new FormData();
        fd.append('image',    imgBlob,  'layer.png');
        fd.append('mask',     maskBlob, 'mask.png');
        fd.append('prompt',   prompt);
        fd.append('steps',    String(steps));
        fd.append('guidance', String(guidance));
        fd.append('seed',     String(seed));

        const resp = await fetch(API_BASE + '/inpaint', {
            method: 'POST', body: fd,
            signal: AbortSignal.timeout(300000),
        });

        if (!resp.ok) {
            const e = await resp.json().catch(() => ({}));
            throw new Error(e.error || 'Server ' + resp.status);
        }

        const resultBlob = await resp.blob();
        const bmp = await createImageBitmap(resultBlob);
        const rc  = Object.assign(document.createElement('canvas'), { width: lw, height: lh });
        rc.getContext('2d').drawImage(bmp, 0, 0, lw, lh);
        const resultData = rc.getContext('2d').getImageData(0, 0, lw, lh);

        _stopOverlay(true);
        const name    = 'AI_Fill(' + (++_fillCount) + ')';
        const newL    = layerStore.createLayer({ name, imageData: resultData, width: lw, height: lh });
        layerStore.setLayerTransform(newL.id, {
            offsetX: layer.offsetX || 0, offsetY: layer.offsetY || 0,
            scaleX:  layer.scaleX  ?? 1, scaleY:  layer.scaleY  ?? 1,
        });
        historyManager.push({
            kind: 'layerCreated',
            snapshot: {
                id: newL.id, name: newL.name,
                visible: newL.visible, opacity: newL.opacity,
                blendMode: newL.blendMode, locked: newL.locked,
                content: _cloneContent(newL.content),
            },
            toolBefore: state.currentTool, toolAfter: state.currentTool,
        });

        requestRender();
        updateUndoRedoBtns();
        showStatus('\u2736 Fill complete \u2014 "' + name + '" added. Ctrl+Z to undo.');

    } catch (err) {
        _stopOverlay(false);
        const offline = err.name === 'TypeError' || err.message.includes('fetch') || err.message.includes('Failed');
        const msg = offline ? '\u26a0 AI server offline \u2014 connect the NVIDIA machine' : '\u2717 ' + err.message;
        showStatus(msg);
        _setStatus(msg);
        console.error('[gen-fill]', err);
    } finally {
        _setBusy(false);
    }
}
