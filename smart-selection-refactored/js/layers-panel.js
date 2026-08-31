/**
 * layers-ui.js — Photoshop-style Layers panel (Phase 2C).
 *
 * Layout:
 *   Header (title + collapse)
 *   Opacity bar (always visible, acts on active layer)
 *   Layer list (scrollable, top = highest layer)
 *   Footer (New / Duplicate / Delete icon buttons)
 *
 * Drag-reorder uses pointer capture for reliable cross-row tracking.
 * A floating 2px insert-line shows the drop position between rows.
 *
 * All mutations: layerStore + historyManager only.
 * No imageCanvas / imgCtx access anywhere in this file.
 */

import { appDocument } from './document.js';
import { layerStore } from './layers.js';
import { historyManager, _cloneContent } from './history.js';
import { getLayerThumbnail, requestRender } from './renderer.js';

// ─── DOM refs ──────────────────────────────────────────────────────────────────
const sidebar        = document.getElementById('layersSidebar');
const collapseBtn    = document.getElementById('layersCollapseBtn');
const toggleTab      = document.getElementById('layersToggleTab');
const listEl         = document.getElementById('layersList');
const opacitySlider  = document.getElementById('layerOpacitySlider');
const opacityPct     = document.getElementById('layerOpacityPct');
const blendSelect    = document.getElementById('layerBlendSelect');
const addBtn         = document.getElementById('layerAddBtn');
const dupeBtn        = document.getElementById('layerDuplicateBtn');
const deleteBtn      = document.getElementById('layerDeleteBtn');

// ─── Pointer-drag state ───────────────────────────────────────────────────────
let _dragLayerId   = null;
let _insertBefore  = null;
let _insertLine    = null;

// ─── Pending rename (survives repaint) ───────────────────────────────────────
// When the user double-clicks a layer name, we set this to the layer ID.
// The next repaint call checks this and immediately opens the rename input.
let _pendingRenameId = null;

// ─── Opacity slider (panel-level, acts on active layer) ──────────────────────
let _opacityBeforeDrag = 1;

opacitySlider.addEventListener('mousedown', () => {
    const active = layerStore.getActiveLayer();
    _opacityBeforeDrag = active ? active.opacity : 1;
});

opacitySlider.addEventListener('input', () => {
    const active = layerStore.getActiveLayer();
    if (!active || active.locked) return;
    const v = parseInt(opacitySlider.value, 10) / 100;
    opacityPct.textContent = opacitySlider.value + '%';
    layerStore.setOpacity(active.id, v);
    requestRender();
});

opacitySlider.addEventListener('change', () => {
    const active = layerStore.getActiveLayer();
    if (!active || active.locked) return;
    const after  = active.opacity;
    const before = _opacityBeforeDrag;
    if (Math.abs(after - before) > 0.005) {
        historyManager.push({
            kind: 'layerProperty', layerId: active.id,
            prop: 'opacity', before, after,
        });
    }
});

// ─── Blend mode select ────────────────────────────────────────────────────────
blendSelect.addEventListener('change', () => {
    const active = layerStore.getActiveLayer();
    if (!active || active.locked) return;
    const before = active.blendMode || 'source-over';
    const after  = blendSelect.value;
    if (before === after) return;
    layerStore.setBlendMode(active.id, after);
    historyManager.push({ kind: 'layerProperty', layerId: active.id, prop: 'blendMode', before, after });
    requestRender();
});

// ─── Collapse / expand ────────────────────────────────────────────────────────
collapseBtn.addEventListener('click', () => sidebar.classList.add('collapsed'));
toggleTab.addEventListener('click',   () => sidebar.classList.remove('collapsed'));

// ─── Action buttons ───────────────────────────────────────────────────────────
addBtn.addEventListener('click', () => {
    const layer    = layerStore.createEmptyLayer(); // no name arg — uses unique name generator
    const snapshot = _snap(layer);
    historyManager.push({ kind: 'layerCreated', snapshot });
    requestRender();
});

dupeBtn.addEventListener('click', () => {
    const active = layerStore.getActiveLayer();
    if (!active) return;
    const dup      = layerStore.duplicateLayer(active.id);
    if (!dup) return;
    const snapshot = _snap(dup);
    historyManager.push({ kind: 'layerCreated', snapshot });
    requestRender();
});

deleteBtn.addEventListener('click', () => {
    const active = layerStore.getActiveLayer();
    if (!active) return;
    const all = layerStore.getAllLayers();
    if (all.length <= 1) return;
    const idx      = all.indexOf(active);
    const snapshot = _snap(active);
    layerStore.deleteLayer(active.id);
    historyManager.push({ kind: 'layerDeleted', snapshot, index: idx });
    requestRender();
});

// ─── Subscribe to document changes ───────────────────────────────────────────
appDocument.onChange(() => repaint());

// ─── Repaint ──────────────────────────────────────────────────────────────────
export function repaint() {
    const all      = layerStore.getAllLayers();   // bottom-to-top
    const active   = layerStore.getActiveLayer();
    const activeId = active?.id ?? null;

    // Sync opacity bar
    if (active) {
        const pct = Math.round(active.opacity * 100);
        opacitySlider.value    = pct;
        opacitySlider.disabled = false;
        opacityPct.textContent = pct + '%';
    } else {
        opacitySlider.value    = 100;
        opacitySlider.disabled = true;
        opacityPct.textContent = '–';
    }

    // Sync blend mode
    if (active) {
        blendSelect.value    = active.blendMode || 'source-over';
        blendSelect.disabled = false;
    } else {
        blendSelect.value    = 'source-over';
        blendSelect.disabled = true;
    }

    // Footer button states
    deleteBtn.disabled = !activeId || all.length <= 1;
    dupeBtn.disabled   = !activeId;

    // Preserve scroll
    const scrollTop = listEl.scrollTop;
    listEl.innerHTML = '';

    // Visual order: top layer at top of list (reversed from doc order)
    const reversed = [...all].reverse();
    for (const layer of reversed) {
        listEl.appendChild(_buildRow(layer, layer.id === activeId));
    }

    listEl.scrollTop = scrollTop;

    // If a rename was pending (from dblclick before repaint), open it now
    if (_pendingRenameId) {
        const id  = _pendingRenameId;
        _pendingRenameId = null;
        console.log(`[rename] repaint consuming _pendingRenameId=${id}`);
        const targetRow = listEl.querySelector(`.layer-row[data-id="${id}"]`);
        console.log(`[rename] targetRow found=${!!targetRow}`);
        if (targetRow) {
            const nameEl = targetRow.querySelector('.layer-name');
            const layer  = layerStore.getLayerById(id);
            console.log(`[rename] nameEl found=${!!nameEl} layer found=${!!layer} locked=${layer?.locked}`);
            if (nameEl && layer && !layer.locked) _startRename(layer, nameEl);
        }
    }
}

// ─── Build one layer row ──────────────────────────────────────────────────────
function _buildRow(layer, isActive) {
    const row = document.createElement('div');
    row.className  = 'layer-row' + (isActive ? ' active' : '') + (layer.locked ? ' locked-row' : '');
    row.dataset.id = layer.id;

    // ── Left: visibility + lock icons (stacked vertically) ───────────────────
    const icons = document.createElement('div');
    icons.className = 'layer-icons';

    const visBtn = document.createElement('button');
    visBtn.className = 'layer-icon-btn ' + (layer.visible ? 'vis-on' : 'vis-off');
    visBtn.title     = layer.visible ? 'Hide layer' : 'Show layer';
    visBtn.appendChild(_icon(layer.visible ? EYE : EYE_OFF));
    visBtn.addEventListener('pointerdown', e => e.stopPropagation()); // block drag
    visBtn.addEventListener('click', e => {
        e.stopPropagation();
        const before = layer.visible;
        layerStore.setVisible(layer.id, !before);
        historyManager.push({ kind:'layerProperty', layerId:layer.id, prop:'visible', before, after:!before });
        requestRender();
    });

    const lockBtn = document.createElement('button');
    lockBtn.className = 'layer-icon-btn ' + (layer.locked ? 'lock-on' : 'lock-off');
    lockBtn.title     = layer.locked ? 'Unlock layer' : 'Lock layer';
    lockBtn.appendChild(_icon(layer.locked ? LOCK : UNLOCK));
    lockBtn.addEventListener('pointerdown', e => e.stopPropagation()); // block drag
    lockBtn.addEventListener('click', e => {
        e.stopPropagation();
        const before = layer.locked;
        layerStore.toggleLock(layer.id);
        historyManager.push({ kind:'layerProperty', layerId:layer.id, prop:'locked', before, after:!before });
    });

    icons.append(visBtn, lockBtn);
    row.appendChild(icons);

    // ── Thumbnail ─────────────────────────────────────────────────────────────
    const thumb = document.createElement('div');
    thumb.className = 'layer-thumb';
    const dataURL   = getLayerThumbnail(layer.id);
    if (dataURL) {
        const img = document.createElement('img');
        img.src = dataURL;
        img.alt = '';
        thumb.appendChild(img);
    }
    row.appendChild(thumb);

    // ── Name ──────────────────────────────────────────────────────────────────
    const info   = document.createElement('div');
    info.className = 'layer-info';

    const nameEl = document.createElement('div');
    nameEl.className   = 'layer-name';
    nameEl.textContent = layer.name;
    nameEl.title       = layer.name;
    nameEl.addEventListener('dblclick', e => {
        e.stopPropagation();
        e.preventDefault();
        console.log(`[rename] dblclick fired on layer="${layer.name}" id=${layer.id} locked=${layer.locked}`);
        if (layer.locked) {
            console.log('[rename] BLOCKED — layer is locked');
            return;
        }
        _pendingRenameId = layer.id;
        console.log(`[rename] _pendingRenameId set to ${layer.id}`);
        // If this layer is already active, onChange won't fire → repaint won't run.
        // Force repaint now so the pending rename is consumed immediately.
        const activeId = layerStore.getActiveLayer()?.id;
        console.log(`[rename] activeId=${activeId} isAlreadyActive=${activeId === layer.id}`);
        repaint();
    });

    info.appendChild(nameEl);
    row.appendChild(info);

    // ── Activate on click ─────────────────────────────────────────────────────
    row.addEventListener('click', () => {
        layerStore.setActiveLayer(layer.id);
        // activating a layer is navigation — not pushed to history
    });

    // ── Pointer-based drag ────────────────────────────────────────────────────
    row.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        // Never start a drag from an icon button or text input
        if (e.target.closest('.layer-icon-btn, .layer-name-input, button')) return;
        // Locked layers cannot be reordered
        if (layer.locked) return;
        _startDrag(e, layer.id, row);
    });

    return row;
}

// ─── Pointer-captured drag-reorder ───────────────────────────────────────────
const DRAG_THRESHOLD = 6; // px — must move this far before drag is considered real

function _startDrag(e, layerId, rowEl) {
    // Do NOT preventDefault here — that kills click/dblclick events.
    // We only prevent default once the drag threshold is actually crossed.

    const startX = e.clientX;
    const startY = e.clientY;
    let   isDragging = false;   // only true once threshold is exceeded

    // IMPORTANT: do not capture the pointer yet.
    // Capturing it on the initial pointerdown retargets the click/double-click
    // sequence to the row and can prevent .layer-name from receiving dblclick.
    // We only capture once the movement threshold confirms this is a real drag.
    _dragLayerId  = layerId;
    _insertBefore = null;       // always reset on new drag start

    // Create insert line (hidden until drag threshold is hit)
    _insertLine = document.createElement('div');
    _insertLine.style.cssText = 'position:absolute;left:0;right:0;height:2px;background:#1473e6;pointer-events:none;z-index:99;display:none;';
    listEl.appendChild(_insertLine);

    function onMove(ev) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!isDragging) {
            if (Math.sqrt(dx*dx + dy*dy) < DRAG_THRESHOLD) return;
            // Threshold crossed — now it's a real drag, prevent default behavior
            isDragging = true;
            ev.preventDefault();
            // Capture only after drag is confirmed. This keeps normal click and
            // double-click targeting intact while still making the actual drag
            // reliable when the pointer leaves the row.
            if (!rowEl.hasPointerCapture(ev.pointerId)) {
                rowEl.setPointerCapture(ev.pointerId);
            }
            rowEl.classList.add('dragging');
            console.log(`[layers-drag] START layerId=${layerId}`);
        }

        const rows     = [...listEl.querySelectorAll('.layer-row:not(.dragging)')];
        const listRect = listEl.getBoundingClientRect();
        let insertBefore = null;
        let lineY        = null;

        for (const r of rows) {
            const rr  = r.getBoundingClientRect();
            const mid = rr.top + rr.height / 2;
            if (ev.clientY <= mid) {
                insertBefore = r.dataset.id;
                lineY        = rr.top - listRect.top + listEl.scrollTop;
                break;
            }
        }

        if (insertBefore === null && rows.length) {
            const last = rows[rows.length - 1].getBoundingClientRect();
            lineY      = last.bottom - listRect.top + listEl.scrollTop;
        }

        _insertBefore = insertBefore;
        if (lineY !== null) {
            _insertLine.style.display = 'block';
            _insertLine.style.top     = lineY + 'px';
        }
        console.log(`[layers-drag] MOVE insertBefore=${insertBefore} lineY=${lineY}`);
    }

    function onUp(ev) {
        // A normal click/double-click never captures the pointer.
        // releasePointerCapture() must therefore only run for a real drag.
        if (rowEl.hasPointerCapture(ev.pointerId)) {
            rowEl.releasePointerCapture(ev.pointerId);
        }
        rowEl.removeEventListener('pointermove', onMove);
        rowEl.removeEventListener('pointerup',   onUp);
        rowEl.removeEventListener('pointercancel', onUp);

        console.log(`[layers-drag] UP isDragging=${isDragging} insertBefore=${_insertBefore}`);

        if (!isDragging) {
            // This was a plain click, not a drag — clean up and do nothing
            _cancelDrag();
            return;
        }
        _commitDrop();
    }

    rowEl.addEventListener('pointermove', onMove);
    rowEl.addEventListener('pointerup',   onUp);
    rowEl.addEventListener('pointercancel', onUp);
}

function _cancelDrag() {
    if (_insertLine) { _insertLine.remove(); _insertLine = null; }
    document.querySelectorAll('.layer-row.dragging').forEach(r => r.classList.remove('dragging'));
    _dragLayerId  = null;
    _insertBefore = null;
}

function _commitDrop() {
    if (!_dragLayerId) return;

    // Clean up visual state
    if (_insertLine) { _insertLine.remove(); _insertLine = null; }
    document.querySelectorAll('.layer-row.dragging').forEach(r => r.classList.remove('dragging'));

    const all         = layerStore.getAllLayers();   // bottom-to-top
    const beforeOrder = all.map(l => l.id);

    let targetDocIdx;
    if (_insertBefore === null) {
        targetDocIdx = 0;   // dropped below all = go to bottom
    } else {
        targetDocIdx = all.findIndex(l => l.id === _insertBefore);
    }

    const dragDocIdx = all.findIndex(l => l.id === _dragLayerId);

    console.log(`[layers-drag] COMMIT dragDocIdx=${dragDocIdx} targetDocIdx=${targetDocIdx} total=${all.length}`);

    if (dragDocIdx === -1 || targetDocIdx === dragDocIdx || targetDocIdx === dragDocIdx + 1) {
        // No effective movement
        console.log('[layers-drag] COMMIT no-op');
        _dragLayerId  = null;
        _insertBefore = null;
        repaint();
        return;
    }

    layerStore.moveLayer(_dragLayerId, targetDocIdx);

    const afterOrder = layerStore.getAllLayers().map(l => l.id);
    if (JSON.stringify(beforeOrder) !== JSON.stringify(afterOrder)) {
        historyManager.push({ kind: 'layerReordered', before: beforeOrder, after: afterOrder });
        console.log('[layers-drag] COMMIT reorder pushed to history');
    }
    requestRender();
}

// ─── Inline rename ────────────────────────────────────────────────────────────
function _startRename(layer, nameEl) {
    console.log(`[rename] _startRename called layer="${layer.name}" nameEl connected=${nameEl.isConnected}`);
    const before = layer.name;
    const input  = document.createElement('input');
    input.type      = 'text';
    input.className = 'layer-name-input';
    input.value     = before;
    nameEl.replaceWith(input);
    console.log(`[rename] input inserted connected=${input.isConnected}`);
    input.focus();
    input.select();

    const commit = () => {
        const after = input.value.trim() || before;
        layerStore.renameLayer(layer.id, after);
        if (after !== before) {
            historyManager.push({ kind:'layerProperty', layerId:layer.id, prop:'name', before, after });
        }
        repaint();
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter')  { e.preventDefault(); input.blur(); }
        if (e.key === 'Escape') { input.value = before; input.blur(); }
    });
}

// ─── Snapshot helper ──────────────────────────────────────────────────────────
function _snap(layer) {
    return {
        id:        layer.id,
        name:      layer.name,
        visible:   layer.visible,
        opacity:   layer.opacity,
        blendMode: layer.blendMode,
        locked:    layer.locked,
        content:   _cloneContent(layer.content),
    };
}

// ─── SVG icon factory ─────────────────────────────────────────────────────────
const EYE    = '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
const EYE_OFF= '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>';
const LOCK   = '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>';
const UNLOCK = '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>';

function _icon(path) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('width',        '11');
    s.setAttribute('height',       '11');
    s.setAttribute('viewBox',      '0 0 24 24');
    s.setAttribute('fill',         'none');
    s.setAttribute('stroke',       'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.innerHTML = path;
    return s;
}

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initLayersPanel() {
    repaint();
}
