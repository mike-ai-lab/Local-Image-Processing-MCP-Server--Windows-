"""Patch BgRemover/index.html with Refine Mask feature."""
import sys, re

SRC = 'BgRemover/index.html'
content = open(SRC, encoding='utf-8').read()

# ── Verify anchors exist before touching anything ───────────────────────────
CSS_ANCHOR  = '</style>'
HTML_ANCHOR = '      <button class="sec-btn" id="btnClear">Clear Queue</button>\n    </div>'
JS_ANCHOR   = '</script>'

# Guard: abort if already patched
if 'RefineMask' in content:
    print('Already patched — nothing to do.'); sys.exit(0)

for name, anchor in [('CSS', CSS_ANCHOR), ('HTML', HTML_ANCHOR), ('JS', JS_ANCHOR)]:
    if anchor not in content:
        print(f'ERROR: {name} anchor not found'); sys.exit(1)
    print(f'OK: {name} anchor found ({content.count(anchor)} occurrence(s))')

# ══════════════════════════════════════════════════════════════════════════════
# 1. CSS
# ══════════════════════════════════════════════════════════════════════════════
CSS = r"""
/* ── Refine Mask (BG Remove tab only) ────────────────────────────────────── */
#rmPanel { display:none; flex-direction:column; gap:10px; }
#rmPanel.rm-visible { display:flex; }
#rmCanvas {
  position: absolute;
  pointer-events: none;
  top: 0; left: 0;
  cursor: crosshair;
  z-index: 20;
}
#rmCanvas.rm-active { pointer-events: auto; }
.rm-mode-btn {
  flex: 1;
  padding: 7px 6px;
  font-size: 11px;
  font-weight: 700;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface2);
  color: var(--muted2);
  transition: .13s;
  text-align: center;
  cursor: pointer;
}
.rm-mode-btn.rm-erase   { border-color:#ef4444; color:#ef4444; background:#ef444418; }
.rm-mode-btn.rm-restore { border-color:#10b981; color:#10b981; background:#10b98118; }
#btnRmToggle.rm-on { border-color:var(--accent); color:var(--accent); background:var(--accent-glow); }
"""

content = content.replace(CSS_ANCHOR, CSS + CSS_ANCHOR, 1)

# ══════════════════════════════════════════════════════════════════════════════
# 2. HTML  (inserted right after Clear Queue button sec)
# ══════════════════════════════════════════════════════════════════════════════
HTML_INSERT = """
    <div class="divider" id="rmDivider" style="display:none"></div>

    <!-- ── Refine Mask panel: shown after first BG removal ── -->
    <div class="sec" id="rmPanel">
      <div class="sec-head">Refine Mask</div>
      <button class="sec-btn" id="btnRmToggle" style="font-size:11px;width:100%">&#9998; Enter Refine Mode</button>
      <div id="rmControls" style="display:none;flex-direction:column;gap:8px">
        <div class="toggle-row">
          <button class="rm-mode-btn rm-erase"  id="btnRmErase"  >&#10005; Erase</button>
          <button class="rm-mode-btn"            id="btnRmRestore">&#10003; Restore</button>
        </div>
        <div class="row">
          <div class="row-label"><span>Brush size</span><b id="rmBrushV">20</b>px</div>
          <input type="range" id="rmBrush" min="4" max="80" value="20">
        </div>
        <button class="sec-btn" id="btnRmClear" style="font-size:11px">&#8635; Clear strokes</button>
        <button class="run-btn" id="btnRmApply">&#10003; Apply Refinement</button>
        <div class="status-line" id="rmStatus"></div>
      </div>
    </div>"""

content = content.replace(HTML_ANCHOR, HTML_ANCHOR + HTML_INSERT, 1)

# ══════════════════════════════════════════════════════════════════════════════
# 3. JS  (inserted before the closing </script>)
# ══════════════════════════════════════════════════════════════════════════════
JS = r"""
// ── Refine Mask module ────────────────────────────────────────────────────────
// Completely isolated. Only touches: transparentBlob, compositeBlob(), getBgColor(),
// setViewMode(), updatePreview(), revoke(). All pre-existing globals.
const RefineMask = (() => {
  let active   = false;
  let rmMode   = 'erase';   // 'erase' | 'restore'
  let painting = false;
  let rmCvs    = null;
  let rmCtx    = null;
  let imgW = 0, imgH = 0;

  // --- geometry helpers ---
  function getImgRect() {
    const img = $('singleImg');
    const r   = img.getBoundingClientRect();
    const vp  = $('viewport').getBoundingClientRect();
    return { x: r.left - vp.left, y: r.top - vp.top, w: r.width, h: r.height };
  }

  function resizeCanvas() {
    if (!rmCvs) return;
    const vp     = $('viewport');
    rmCvs.width  = vp.offsetWidth;
    rmCvs.height = vp.offsetHeight;
  }

  function vpCoords(e) {
    const vp  = $('viewport').getBoundingClientRect();
    const src = e.touches ? e.touches[0] : e;
    return { ex: src.clientX - vp.left, ey: src.clientY - vp.top };
  }

  // --- drawing ---
  function paintDot(ex, ey) {
    if (!rmCtx) return;
    const brush = parseInt($('rmBrush').value);
    const r     = brush / 2;
    const grad  = rmCtx.createRadialGradient(ex, ey, 0, ex, ey, r);
    if (rmMode === 'erase') {
      grad.addColorStop(0,   'rgba(239,68,68,0.7)');
      grad.addColorStop(0.55,'rgba(239,68,68,0.3)');
      grad.addColorStop(1,   'rgba(239,68,68,0)');
    } else {
      grad.addColorStop(0,   'rgba(16,185,129,0.7)');
      grad.addColorStop(0.55,'rgba(16,185,129,0.3)');
      grad.addColorStop(1,   'rgba(16,185,129,0)');
    }
    rmCtx.fillStyle = grad;
    rmCtx.beginPath();
    rmCtx.arc(ex, ey, r, 0, Math.PI * 2);
    rmCtx.fill();
  }

  function onDown(e) {
    if (!active) return;
    e.preventDefault(); e.stopPropagation();
    painting = true;
    const { ex, ey } = vpCoords(e);
    paintDot(ex, ey);
  }
  function onMove(e) {
    if (!active || !painting) return;
    e.preventDefault(); e.stopPropagation();
    const { ex, ey } = vpCoords(e);
    paintDot(ex, ey);
  }
  function onUp()  { painting = false; }

  // --- mode control ---
  function enterMode() {
    if (!transparentBlob) return;
    active = true;
    $('btnRmToggle').textContent = '\u2715 Exit Refine Mode';
    $('btnRmToggle').classList.add('rm-on');
    $('rmControls').style.display       = 'flex';
    $('rmControls').style.flexDirection = 'column';
    setViewMode('result');
    updatePreview();

    if (!rmCvs) {
      rmCvs = document.createElement('canvas');
      rmCvs.id = 'rmCanvas';
      rmCvs.classList.add('rm-active');
      $('viewport').appendChild(rmCvs);
      rmCtx = rmCvs.getContext('2d');
      rmCvs.addEventListener('mousedown',  onDown, { passive: false });
      rmCvs.addEventListener('mousemove',  onMove, { passive: false });
      rmCvs.addEventListener('mouseup',    onUp);
      rmCvs.addEventListener('mouseleave', onUp);
      rmCvs.addEventListener('touchstart', onDown, { passive: false });
      rmCvs.addEventListener('touchmove',  onMove, { passive: false });
      rmCvs.addEventListener('touchend',   onUp);
    } else {
      rmCvs.classList.add('rm-active');
      rmCvs.style.pointerEvents = 'auto';
    }

    // Probe natural dimensions from the blob
    const tmpUrl = URL.createObjectURL(transparentBlob);
    const probe  = new Image();
    probe.onload = () => {
      imgW = probe.naturalWidth;
      imgH = probe.naturalHeight;
      URL.revokeObjectURL(tmpUrl);
      resizeCanvas();
    };
    probe.src = tmpUrl;
  }

  function exitMode() {
    active = false;
    $('btnRmToggle').textContent = '\u270E Enter Refine Mode';
    $('btnRmToggle').classList.remove('rm-on');
    $('rmControls').style.display = 'none';
    $('rmStatus').textContent     = '';
    if (rmCvs) { rmCvs.classList.remove('rm-active'); rmCvs.style.pointerEvents = 'none'; }
  }

  function clearStrokes() {
    if (rmCtx && rmCvs) rmCtx.clearRect(0, 0, rmCvs.width, rmCvs.height);
  }

  // --- apply ---
  async function applyRefinement() {
    if (!transparentBlob || !rmCvs) return;
    $('rmStatus').textContent = 'Applying\u2026';
    $('rmStatus').className   = 'status-line';
    $('btnRmApply').disabled  = true;

    try {
      // 1 — draw the current transparent PNG onto an offscreen canvas
      const offCvs  = document.createElement('canvas');
      offCvs.width  = imgW;
      offCvs.height = imgH;
      const offCtx  = offCvs.getContext('2d');
      const bUrl    = URL.createObjectURL(transparentBlob);
      await new Promise((res, rej) => {
        const img = new Image();
        img.onload  = () => { offCtx.drawImage(img, 0, 0); URL.revokeObjectURL(bUrl); res(); };
        img.onerror = rej;
        img.src     = bUrl;
      });

      // 2 — remap the viewport-sized stroke canvas down to image natural size
      const ir = getImgRect();
      const scCvs  = document.createElement('canvas');
      scCvs.width  = imgW;
      scCvs.height = imgH;
      const scCtx  = scCvs.getContext('2d');
      scCtx.drawImage(rmCvs, ir.x, ir.y, ir.w, ir.h, 0, 0, imgW, imgH);
      const sd = scCtx.getImageData(0, 0, imgW, imgH).data;

      // 3 — modify alpha per-pixel: red stroke=erase, green stroke=restore
      const imgData = offCtx.getImageData(0, 0, imgW, imgH);
      const px      = imgData.data;
      for (let i = 0; i < px.length; i += 4) {
        const sa = sd[i + 3];
        if (sa < 8) continue;            // untouched pixel
        const t  = sa / 255;             // blend strength 0..1
        if (sd[i] > sd[i + 1]) {
          // Red channel dominant → erase (make transparent)
          px[i + 3] = Math.round(px[i + 3] * (1 - t));
        } else {
          // Green channel dominant → restore (make opaque)
          px[i + 3] = Math.min(255, Math.round(px[i + 3] + (255 - px[i + 3]) * t));
        }
      }
      offCtx.putImageData(imgData, 0, 0);

      // 4 — write back
      transparentBlob = await new Promise(res => offCvs.toBlob(res, 'image/png'));
      clearStrokes();
      revoke(resultUrl);
      resultUrl = await compositeBlob(transparentBlob, getBgColor());
      setViewMode('result');
      updatePreview();
      $('rmStatus').textContent = '\u2713 Done';
      $('rmStatus').className   = 'status-line ok';
    } catch (err) {
      $('rmStatus').textContent = '\u2717 ' + err.message;
      $('rmStatus').className   = 'status-line err';
    } finally {
      $('btnRmApply').disabled = false;
    }
  }

  // --- public API ---
  function init() {
    $('btnRmToggle').onclick  = () => { if (active) exitMode(); else enterMode(); };
    $('btnRmErase').onclick   = () => {
      rmMode = 'erase';
      $('btnRmErase').classList.add('rm-erase');
      $('btnRmRestore').classList.remove('rm-restore');
    };
    $('btnRmRestore').onclick = () => {
      rmMode = 'restore';
      $('btnRmRestore').classList.add('rm-restore');
      $('btnRmErase').classList.remove('rm-erase');
    };
    $('btnRmClear').onclick   = clearStrokes;
    $('btnRmApply').onclick   = applyRefinement;
    $('rmBrush').oninput      = () => { $('rmBrushV').textContent = $('rmBrush').value; };
    window.addEventListener('resize', () => { if (active) resizeCanvas(); });
  }

  function showPanel(visible) {
    $('rmPanel').classList.toggle('rm-visible', visible);
    $('rmDivider').style.display = visible ? 'block' : 'none';
    if (!visible && active) exitMode();
  }

  return { init, showPanel, exitMode };
})();

RefineMask.init();

// Hook into btnProcess to reveal panel after successful removal
(function() {
  const _orig = $('btnProcess').onclick;
  $('btnProcess').onclick = async function() {
    await _orig.call(this);
    RefineMask.showPanel(!!transparentBlob);
  };
})();

// Hook into clearAll to hide the panel
(function() {
  const _orig = clearAll;
  clearAll = function() {
    _orig();
    RefineMask.showPanel(false);
  };
})();
"""

content = content.replace(JS_ANCHOR, JS + '\n' + JS_ANCHOR, 1)

# Write
open(SRC, 'w', encoding='utf-8').write(content)
print(f'Patched. Total lines: {content.count(chr(10))}')
