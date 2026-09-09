/**
 * selection.js — All CPU-side selection and mask algorithms.
 * Magic Wand, Quick Selection, Smart Object, Rect Marquee, Lasso,
 * mask operations, contour rebuilding, color math, morphological cleanup.
 * No UI or canvas rendering here.
 *
 * Phase 2A changes:
 *   - All selection algorithms now obtain pixel data via getSelectionSourcePixels()
 *     (active raster layer content) instead of reading imageCanvas directly.
 *   - applyMaskOperation() records history via historyManager instead of
 *     calling state.snapshotForUndo(). updateUndoRedoBtns() is now called
 *     automatically by historyManager._refreshUI() after every push/undo/redo.
 */

import * as state from './state.js';
import { dom, showPixelStats } from './ui.js';
import { getSelectionSourcePixels } from './renderer.js';
import { historyManager } from './history.js';

// ─── Mask change listeners ────────────────────────────────────────────────────
const _maskListeners = [];
export function onMaskChange(fn) { _maskListeners.push(fn); }
export function notifyMaskChange() { for (const fn of _maskListeners) fn(state.globalSelectionMask, state.canvasWidth, state.canvasHeight); }

// ─── Pixel source ─────────────────────────────────────────────────────────────
/**
 * Returns { data: Uint8ClampedArray, width, height } for use by all selection
 * algorithms. Uses the active raster layer via getSelectionSourcePixels().
 * Algorithms must use this — never read imageCanvas directly.
 */
function _getPixelSource() {
    const src = getSelectionSourcePixels();
    if (!src) return null;
    return { data: src.data, width: src.width, height: src.height };
}

// ─── Color math ───────────────────────────────────────────────────────────────
export function rgbToLab(r, g, b) {
    let rn = r / 255, gn = g / 255, bn = b / 255;
    rn = rn > 0.04045 ? Math.pow((rn + 0.055) / 1.055, 2.4) : rn / 12.92;
    gn = gn > 0.04045 ? Math.pow((gn + 0.055) / 1.055, 2.4) : gn / 12.92;
    bn = bn > 0.04045 ? Math.pow((bn + 0.055) / 1.055, 2.4) : bn / 12.92;
    let x = (rn * 0.4124 + gn * 0.3576 + bn * 0.1805) / 0.95047;
    let y = (rn * 0.2126 + gn * 0.7152 + bn * 0.0722) / 1.00000;
    let z = (rn * 0.0193 + gn * 0.1192 + bn * 0.9505) / 1.08883;
    x = x > 0.008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116;
    y = y > 0.008856 ? Math.cbrt(y) : 7.787 * y + 16 / 116;
    z = z > 0.008856 ? Math.cbrt(z) : 7.787 * z + 16 / 116;
    return [(116 * y) - 16, 500 * (x - y), 200 * (y - z)];
}

export function deltaE(a, b) {
    return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

// ─── Morphological cleanup ────────────────────────────────────────────────────
export function cleanBinaryMask(mask, W, H, radius) {
    radius = radius || 1;
    let current = mask;
    for (let pass = 0; pass < radius; pass++) {
        const tmp = new Uint8Array(current.length);
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
            const i = y * W + x;
            if (current[i] && current[i-1] && current[i+1] && current[i-W] && current[i+W]) tmp[i] = 1;
        }
        current = tmp;
    }
    for (let pass = 0; pass < radius; pass++) {
        const tmp = new Uint8Array(current.length);
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
            const i = y * W + x;
            if (current[i]) { tmp[i] = tmp[i-1] = tmp[i+1] = tmp[i-W] = tmp[i+W] = 1; }
        }
        current = tmp;
    }
    return current;
}

// ─── Keep N largest connected components ──────────────────────────────────────
export function keepLargestComponents(mask, W, H, maxComponents) {
    maxComponents = maxComponents || 1;
    const N       = W * H;
    const visited = new Uint8Array(N);
    const components = [];
    const qBuf    = new Int32Array(N);

    for (let start = 0; start < N; start++) {
        if (!mask[start] || visited[start]) continue;
        let head = 0, tail = 0;
        qBuf[tail++] = start; visited[start] = 1;
        const comp = [];
        while (head < tail) {
            const p = qBuf[head++]; comp.push(p);
            const px = p % W, py = (p / W) | 0;
            if (py > 0   && mask[p-W] && !visited[p-W]) { visited[p-W] = 1; qBuf[tail++] = p-W; }
            if (py < H-1 && mask[p+W] && !visited[p+W]) { visited[p+W] = 1; qBuf[tail++] = p+W; }
            if (px > 0   && mask[p-1] && !visited[p-1]) { visited[p-1] = 1; qBuf[tail++] = p-1; }
            if (px < W-1 && mask[p+1] && !visited[p+1]) { visited[p+1] = 1; qBuf[tail++] = p+1; }
        }
        components.push(comp);
    }

    components.sort((a, b) => b.length - a.length);
    const result = new Uint8Array(N);
    const keep   = Math.min(maxComponents, components.length);
    for (let c = 0; c < keep; c++)
        for (const idx of components[c]) result[idx] = 1;
    return result;
}

// ─── k-Means clustering ───────────────────────────────────────────────────────
export function kMeans(pixels, k) {
    if (!pixels.length) return Array.from({ length: k }, () => [0, 0, 0]);
    const maxS = 1500, step = Math.max(1, Math.floor(pixels.length / maxS));
    const sample = pixels.filter((_, i) => i % step === 0);
    const labs   = sample.map(p => rgbToLab(p[0], p[1], p[2]));
    const stride = Math.max(1, Math.floor(labs.length / k));
    const centers = Array.from({ length: k }, (_, i) => [...labs[Math.min(i * stride + Math.floor(stride / 2), labs.length - 1)]]);
    for (let iter = 0; iter < 10; iter++) {
        const sums   = Array.from({ length: k }, () => [0, 0, 0]);
        const counts = Array(k).fill(0);
        for (const lab of labs) {
            let best = 0, bd = Infinity;
            for (let c = 0; c < k; c++) { const d = deltaE(lab, centers[c]); if (d < bd) { bd = d; best = c; } }
            sums[best][0] += lab[0]; sums[best][1] += lab[1]; sums[best][2] += lab[2]; counts[best]++;
        }
        let changed = false;
        for (let c = 0; c < k; c++) if (counts[c] > 0) {
            const nc = [sums[c][0] / counts[c], sums[c][1] / counts[c], sums[c][2] / counts[c]];
            if (deltaE(nc, centers[c]) > 0.01) changed = true;
            centers[c] = nc;
        }
        if (!changed) break;
    }
    return centers;
}

// ─── Magic Wand ───────────────────────────────────────────────────────────────
export function computeMagicWandMask(seedX, seedY, tolerance, contiguous) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { data, width: W, height: H } = src;
    const N = W * H;
    const mask    = new Uint8Array(N);
    const visited = new Uint8Array(N);
    const si      = (seedY * W + seedX) * 4;
    const seedLab = rgbToLab(data[si], data[si+1], data[si+2]);
    const tol     = (tolerance / 255) * 100;
    const matches = i4 => deltaE(seedLab, rgbToLab(data[i4], data[i4+1], data[i4+2])) <= tol;

    if (contiguous) {
        const q = [seedY * W + seedX]; visited[seedY * W + seedX] = 1;
        let head = 0;
        while (head < q.length) {
            const p = q[head++]; mask[p] = 1;
            const x = p % W, y = (p / W) | 0;
            for (const n of [y > 0 ? p-W : -1, y < H-1 ? p+W : -1, x > 0 ? p-1 : -1, x < W-1 ? p+1 : -1]) {
                if (n >= 0 && !visited[n]) { visited[n] = 1; if (matches(n * 4)) q.push(n); }
            }
        }
    } else {
        for (let i = 0; i < N; i++) if (matches(i * 4)) mask[i] = 1;
    }

    const cleaned = cleanBinaryMask(mask, W, H, 1);
    return contiguous ? cleaned : keepLargestComponents(cleaned, W, H, 10);
}

// ─── Quick Selection ──────────────────────────────────────────────────────────
export function computeQuickSelectionMask(strokePoints, brushRadius) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { data, width: W, height: H } = src;
    const N = W * H;
    const added   = new Uint8Array(N);
    const visited = new Uint8Array(N);
    const tol     = parseInt(dom.toleranceInput().value, 10);
    const edgeSens = (Math.max(8, tol) / 255) * 80;
    const labCache = new Array(N);
    const getLab   = i => {
        if (!labCache[i]) { const i4 = i * 4; labCache[i] = rgbToLab(data[i4], data[i4+1], data[i4+2]); }
        return labCache[i];
    };
    const queue = [];

    for (const pt of strokePoints) {
        const sx = Math.round(pt.x), sy = Math.round(pt.y);
        for (let dy = -brushRadius; dy <= brushRadius; dy++) {
            for (let dx = -brushRadius; dx <= brushRadius; dx++) {
                if (dx*dx + dy*dy > brushRadius*brushRadius) continue;
                const nx = sx + dx, ny = sy + dy;
                if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
                const ni = ny * W + nx;
                if (!visited[ni]) { visited[ni] = 1; added[ni] = 1; queue.push(ni); }
            }
        }
    }

    let head = 0;
    while (head < queue.length) {
        const p = queue[head++], px = p % W, py = (p / W) | 0;
        const pLab = getLab(p);
        for (const n of [py > 0 ? p-W : -1, py < H-1 ? p+W : -1, px > 0 ? p-1 : -1, px < W-1 ? p+1 : -1]) {
            if (n === -1 || visited[n]) continue;
            visited[n] = 1;
            if (deltaE(pLab, getLab(n)) <= edgeSens) { added[n] = 1; queue.push(n); }
        }
    }
    return keepLargestComponents(cleanBinaryMask(added, W, H, 1), W, H, 5);
}

// ─── Object Marquee ───────────────────────────────────────────────────────────
export function extractObjectBoundaryMask(rect) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { data: fullData, width: W, height: H } = src;
    const clipped = _clipRectToDocument(rect, W, H);
    if (!clipped || clipped.w < 5 || clipped.h < 5) return new Uint8Array(W * H);
    const { x: rx, y: ry, w: rw, h: rh } = clipped;

    const bgSamples  = [], fgSamples = [];
    const borderBand = Math.max(2, Math.round(Math.min(rw, rh) * 0.08));

    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const gx = rx + x, gy = ry + y, i = (gy * W + gx) * 4;
        const px = [fullData[i], fullData[i+1], fullData[i+2]];
        const onBorder = x < borderBand || x >= rw - borderBand || y < borderBand || y >= rh - borderBand;
        const inCore   = x >= borderBand*2 && x < rw - borderBand*2 && y >= borderBand*2 && y < rh - borderBand*2;
        if (onBorder) bgSamples.push(px);
        if (inCore)   fgSamples.push(px);
    }

    const K = 3;
    const bgCenters = kMeans(bgSamples, K);
    const fgCenters = kMeans(fgSamples, K);
    const rawMask   = new Uint8Array(W * H);

    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const gx = rx + x, gy = ry + y, i = (gy * W + gx) * 4;
        const lab = rgbToLab(fullData[i], fullData[i+1], fullData[i+2]);
        const dFg = Math.min(...fgCenters.map(c => deltaE(lab, c)));
        const dBg = Math.min(...bgCenters.map(c => deltaE(lab, c)));
        if (dFg < dBg) rawMask[gy * W + gx] = 1;
    }

    const cleaned = cleanBinaryMask(rawMask, W, H, 2);
    return keepLargestComponents(cleaned, W, H, 3);
}

// ─── Smart Object ─────────────────────────────────────────────────────────────
export function smartObjectSelect(rect) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { data: fullData, width: W, height: H } = src;
    const clipped = _clipRectToDocument(rect, W, H);
    if (!clipped || clipped.w < 5 || clipped.h < 5) return new Uint8Array(W * H);
    const { x: rx, y: ry, w: rw, h: rh } = clipped;

    const fg = [], bg = [];
    const inX = Math.floor(rw * 0.25), inY = Math.floor(rh * 0.25);

    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const gx = rx + x, gy = ry + y, i = (gy * W + gx) * 4;
        const px = [fullData[i], fullData[i+1], fullData[i+2]];
        (x >= inX && x < rw - inX && y >= inY && y < rh - inY ? fg : bg).push(px);
    }

    const K = 5;
    const fgC    = kMeans(fg, K), bgC = kMeans(bg, K);
    const rawMask = new Uint8Array(W * H);

    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const gx = rx + x, gy = ry + y, i = (gy * W + gx) * 4;
        const lab = rgbToLab(fullData[i], fullData[i+1], fullData[i+2]);
        const dFg = Math.min(...fgC.map(c => deltaE(lab, c)));
        const dBg = Math.min(...bgC.map(c => deltaE(lab, c)));
        if (dFg < dBg) rawMask[gy * W + gx] = 1;
    }

    const cleaned = cleanBinaryMask(rawMask, W, H, 2);
    return keepLargestComponents(cleaned, W, H, 3);
}

// ─── Rectangular Marquee ──────────────────────────────────────────────────────
function _clipRectToDocument(rect, W, H) {
    const left   = Math.min(rect.x, rect.x + rect.w);
    const top    = Math.min(rect.y, rect.y + rect.h);
    const right  = Math.max(rect.x, rect.x + rect.w);
    const bottom = Math.max(rect.y, rect.y + rect.h);

    const x0 = Math.max(0, Math.ceil(left));
    const y0 = Math.max(0, Math.ceil(top));
    const x1 = Math.min(W, Math.ceil(right));
    const y1 = Math.min(H, Math.ceil(bottom));

    if (x1 <= x0 || y1 <= y0) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function computeRectMarqueeMask(x, y, w, h) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { width: W, height: H } = src;
    const mask = new Uint8Array(W * H);
    const r = _clipRectToDocument({ x, y, w, h }, W, H);
    if (!r) return mask;

    for (let ry = r.y; ry < r.y + r.h; ry++)
        for (let rx = r.x; rx < r.x + r.w; rx++)
            mask[ry * W + rx] = 1;
    return mask;
}

// ─── Lasso ────────────────────────────────────────────────────────────────────
export function computeLassoMask(points) {
    const src = _getPixelSource();
    if (!src) return new Uint8Array(0);
    const { width: W, height: H } = src;
    const mask = new Uint8Array(W * H);
    if (points.length < 3) return mask;

    for (let y = 0; y < H; y++) {
        const intersections = [];
        const n = points.length;
        for (let i = 0; i < n; i++) {
            const p1 = points[i], p2 = points[(i + 1) % n];
            const minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y);
            if (y < minY || y >= maxY) continue;
            const t = (y - p1.y) / (p2.y - p1.y);
            intersections.push(p1.x + t * (p2.x - p1.x));
        }
        intersections.sort((a, b) => a - b);
        for (let i = 0; i < intersections.length - 1; i += 2) {
            const x0 = Math.max(0, Math.ceil(intersections[i]));
            const x1 = Math.min(W - 1, Math.floor(intersections[i + 1]));
            for (let x = x0; x <= x1; x++) mask[y * W + x] = 1;
        }
    }
    return mask;
}

// ─── Rebuild contours from global mask ───────────────────────────────────────
export function rebuildContoursFromGlobalMask() {
    const src = _getPixelSource();
    // Use canvas dimensions from the current mask size as the authoritative W×H.
    // The mask was created at image load time at the correct dimensions.
    const mask = state.globalSelectionMask;
    if (!mask) return;

    // Derive W/H from either the pixel source or the mask length
    let W, H;
    if (src) {
        W = src.width;
        H = src.height;
    } else {
        // No active raster layer — derive from mask length (approximate square)
        // This only happens when the canvas has no loaded image.
        W = state.canvasWidth;
        H = state.canvasHeight;
    }

    let count = 0;
    const boundary = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (mask[i] === 1) {
            count++;
            if (x === 0 || y === 0 || x === W-1 || y === H-1 ||
                !mask[i-1] || !mask[i+1] || !mask[i-W] || !mask[i+W])
                boundary.push(i);
        }
    }
    state.setBoundaryPixels(boundary);
    state.setActiveContours(boundary.length > 0 ? [true] : []);
    showPixelStats(`Selected: ${count.toLocaleString()} px (${((count / (W * H)) * 100).toFixed(1)}%)`);
}

// ─── Apply mask operation (add / subtract / replace) ─────────────────────────
/**
 * Applies a selection mask operation and records it in historyManager.
 * The active tool is stored in the command so that undo/redo can restore
 * the correct tool context alongside the mask state.
 */
export function applyMaskOperation(newMask, mode) {
    // If the global mask size doesn't match the incoming mask, reallocate.
    // This can happen when the document was resized or source changed.
    if (!state.globalSelectionMask || state.globalSelectionMask.length !== newMask.length) {
        state.setGlobalSelectionMask(new Uint8Array(newMask.length));
    }

    const before     = state.globalSelectionMask.slice();
    const toolBefore = state.currentTool;

    for (let i = 0; i < state.globalSelectionMask.length; i++) {
        if      (mode === 'add')      state.globalSelectionMask[i] |= newMask[i];
        else if (mode === 'subtract') state.globalSelectionMask[i] &= (~newMask[i] & 1);
        else                          state.globalSelectionMask[i]  = newMask[i];
    }

    const after     = state.globalSelectionMask.slice();
    const toolAfter = state.currentTool;

    // Save non-empty result as "last selection" so Reselect can restore it
    if (after.some(v => v > 0)) state.setLastSelectionMask(after);

    historyManager.push({ kind: 'selection', before, after, toolBefore, toolAfter });

    rebuildContoursFromGlobalMask();
    notifyMaskChange();
}

// ─── Expand selection (morphological dilation) ───────────────────────────────
export function expandMask(px) {
    const mask = state.globalSelectionMask;
    const W = state.canvasWidth, H = state.canvasHeight;
    if (!mask || !mask.some(v => v > 0)) return;
    let cur = mask.slice();
    for (let p = 0; p < px; p++) {
        const tmp = new Uint8Array(cur.length);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const i = y * W + x;
            if (cur[i]) { tmp[i] = 1; continue; }
            if ((y > 0   && cur[(y-1)*W+x]) || (y < H-1 && cur[(y+1)*W+x]) ||
                (x > 0   && cur[y*W+x-1])   || (x < W-1 && cur[y*W+x+1])) tmp[i] = 1;
        }
        cur = tmp;
    }
    applyMaskOperation(cur, 'replace');
}

// ─── Contract selection (morphological erosion) ──────────────────────────────
export function contractMask(px) {
    const mask = state.globalSelectionMask;
    const W = state.canvasWidth, H = state.canvasHeight;
    if (!mask || !mask.some(v => v > 0)) return;
    let cur = mask.slice();
    for (let p = 0; p < px; p++) {
        const tmp = new Uint8Array(cur.length);
        for (let y = 1; y < H-1; y++) for (let x = 1; x < W-1; x++) {
            const i = y * W + x;
            if (cur[i] && cur[(y-1)*W+x] && cur[(y+1)*W+x] && cur[y*W+x-1] && cur[y*W+x+1]) tmp[i] = 1;
        }
        cur = tmp;
    }
    applyMaskOperation(cur, 'replace');
}

// ─── Reselect (restore last saved selection) ─────────────────────────────────
export function reselectLast() {
    const last = state.lastSelectionMask;
    if (!last || !last.some(v => v > 0)) return false;
    applyMaskOperation(last.slice(), 'replace');
    return true;
}

// ─── Select all opaque pixels from active layer ───────────────────────────────
export function selectLayerPixels() {
    const W = state.canvasWidth, H = state.canvasHeight;
    const src = getSelectionSourcePixels();
    if (!src) return false;
    const mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
        if (src.data[i * 4 + 3] > 10) mask[i] = 1;
    }
    applyMaskOperation(mask, 'replace');
    return true;
}
