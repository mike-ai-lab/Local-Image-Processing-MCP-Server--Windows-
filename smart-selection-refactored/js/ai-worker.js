/**
 * ai-worker.js — Web Worker for AI segmentation.
 * Receives pixel data + hints from ai-selection.js, runs histogram-based
 * foreground/background classification with edge-aware flood fill,
 * and posts progress + final mask back to the main thread.
 * No DOM access. No imports.
 */

self.onmessage = function(ev) {
    const { pixels, width, height, fgHints, bgHints, sensitivity, refineEdge } = ev.data;
    const N    = width * height;
    const BINS = 16;
    post('progress', 5);

    function bin(v)      { return Math.min(BINS - 1, (v / 256 * BINS) | 0); }
    function idx3(r,g,b) { return bin(r) * BINS * BINS + bin(g) * BINS + bin(b); }

    post('progress', 10);

    // ── Seed masks ────────────────────────────────────────────────────────────
    const fgSeedMask  = new Uint8Array(N);
    const bgSeedMask  = new Uint8Array(N);
    const hintRadius  = Math.max(8, Math.round((width + height) * 0.012));

    function markHint(hints, seedMask) {
        for (const h of hints) {
            const hx = Math.round(h.x), hy = Math.round(h.y);
            for (let dy = -hintRadius; dy <= hintRadius; dy++) {
                for (let dx = -hintRadius; dx <= hintRadius; dx++) {
                    if (dx*dx + dy*dy > hintRadius*hintRadius) continue;
                    const nx = hx + dx, ny = hy + dy;
                    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                    seedMask[ny * width + nx] = 1;
                }
            }
        }
    }

    markHint(fgHints, fgSeedMask);

    if (bgHints.length === 0) {
        // Default background: border strip
        const strip = Math.max(4, Math.round((width + height) * 0.02));
        for (let x = 0; x < width; x++) {
            for (let y = 0; y < strip; y++)           bgSeedMask[y * width + x] = 1;
            for (let y = height - strip; y < height; y++) bgSeedMask[y * width + x] = 1;
        }
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < strip; x++)          bgSeedMask[y * width + x] = 1;
            for (let x = width - strip; x < width; x++) bgSeedMask[y * width + x] = 1;
        }
    } else {
        markHint(bgHints, bgSeedMask);
    }

    post('progress', 20);

    // ── Colour histograms ─────────────────────────────────────────────────────
    const fgHist = new Float32Array(BINS * BINS * BINS);
    const bgHist = new Float32Array(BINS * BINS * BINS);
    let fgCount = 0, bgCount = 0;

    for (let i = 0; i < N; i++) {
        if (fgSeedMask[i]) {
            fgHist[idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2])]++;
            fgCount++;
        } else if (bgSeedMask[i]) {
            bgHist[idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2])]++;
            bgCount++;
        }
    }

    if (fgCount > 0) for (let i = 0; i < fgHist.length; i++) fgHist[i] /= fgCount;
    if (bgCount > 0) for (let i = 0; i < bgHist.length; i++) bgHist[i] /= bgCount;

    const smooth = 1e-5;
    for (let i = 0; i < fgHist.length; i++) { fgHist[i] += smooth; bgHist[i] += smooth; }

    post('progress', 40);

    // ── Initial histogram score ───────────────────────────────────────────────
    const sens = sensitivity / 100.0;

    function scoreMask(iterFgHist, iterBgHist) {
        const next = new Uint8Array(N);
        for (let i = 0; i < N; i++) {
            const hi = idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2]);
            if (iterFgHist[hi] >= iterBgHist[hi] * (1.0 - sens)) next[i] = 1;
        }
        for (let i = 0; i < N; i++) if (fgSeedMask[i]) next[i] = 1;
        for (let i = 0; i < N; i++) if (bgSeedMask[i]) next[i] = 0;
        return next;
    }

    let mask = scoreMask(fgHist, bgHist);

    post('progress', 55);

    // ── Edge tolerance from pixel gradient distribution ───────────────────────
    const diffs = [];
    const sStep = Math.max(1, Math.floor(N / 2000));
    for (let i = 0; i < N - 1; i += sStep) {
        const a = i * 4, b = (i + 1) * 4;
        const dr = pixels[a] - pixels[b], dg = pixels[a+1] - pixels[b+1], db_ = pixels[a+2] - pixels[b+2];
        diffs.push(Math.sqrt(dr*dr + dg*dg + db_*db_));
    }
    diffs.sort((a, b) => a - b);
    const p80     = diffs[Math.floor(diffs.length * 0.80)] || 30;
    const edgeTol = p80 * (sensitivity / 30.0);

    // ── Edge-aware flood fill from FG seeds ───────────────────────────────────
    const visited = new Uint8Array(N);
    const queue   = new Int32Array(N);
    let qHead = 0, qTail = 0;

    for (let i = 0; i < N; i++) {
        if (fgSeedMask[i] && !visited[i]) { visited[i] = 1; queue[qTail++] = i; }
    }

    while (qHead < qTail) {
        const p  = queue[qHead++];
        mask[p]  = 1;
        const px = p % width, py = (p / width) | 0;
        const pr = pixels[p*4], pg = pixels[p*4+1], pb = pixels[p*4+2];
        const nbrs = [py > 0 ? p - width : -1, py < height-1 ? p + width : -1, px > 0 ? p-1 : -1, px < width-1 ? p+1 : -1];
        for (const n of nbrs) {
            if (n === -1 || visited[n] || bgSeedMask[n]) continue;
            const dr = pr - pixels[n*4], dg = pg - pixels[n*4+1], db_ = pb - pixels[n*4+2];
            if (Math.sqrt(dr*dr + dg*dg + db_*db_) > edgeTol) continue;
            visited[n] = 1; queue[qTail++] = n;
        }
    }
    for (let i = 0; i < N; i++) mask[i] = visited[i] ? 1 : 0;
    for (let i = 0; i < N; i++) if (bgSeedMask[i]) mask[i] = 0;

    post('progress', 70);

    // ── Refine histograms from first-pass mask ─────────────────────────────────
    const refFgHist = new Float32Array(BINS * BINS * BINS);
    const refBgHist = new Float32Array(BINS * BINS * BINS);
    let rfg = 0, rbg = 0;
    for (let i = 0; i < N; i++) {
        const hi = idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2]);
        if (mask[i]) { refFgHist[hi]++; rfg++; }
        else         { refBgHist[hi]++; rbg++; }
    }
    if (rfg > 0) for (let i = 0; i < refFgHist.length; i++) refFgHist[i] = refFgHist[i] / rfg + smooth;
    if (rbg > 0) for (let i = 0; i < refBgHist.length; i++) refBgHist[i] = refBgHist[i] / rbg + smooth;

    mask = scoreMask(refFgHist, refBgHist);

    // ── Second flood fill pass ─────────────────────────────────────────────────
    const v2 = new Uint8Array(N);
    const q2 = new Int32Array(N);
    let h2 = 0, t2 = 0;
    for (let i = 0; i < N; i++) if (fgSeedMask[i] && !v2[i]) { v2[i] = 1; q2[t2++] = i; }
    while (h2 < t2) {
        const p  = q2[h2++], px = p % width, py = (p / width) | 0;
        const pr = pixels[p*4], pg = pixels[p*4+1], pb = pixels[p*4+2];
        for (const n of [py > 0 ? p-width : -1, py < height-1 ? p+width : -1, px > 0 ? p-1 : -1, px < width-1 ? p+1 : -1]) {
            if (n === -1 || v2[n] || bgSeedMask[n]) continue;
            const dr = pr - pixels[n*4], dg = pg - pixels[n*4+1], db_ = pb - pixels[n*4+2];
            if (Math.sqrt(dr*dr + dg*dg + db_*db_) > edgeTol) continue;
            v2[n] = 1; q2[t2++] = n;
        }
    }
    for (let i = 0; i < N; i++) { mask[i] = v2[i] ? 1 : 0; if (bgSeedMask[i]) mask[i] = 0; }

    post('progress', 85);

    // ── Morphological clean (2 passes erode+dilate) ───────────────────────────
    let cur = mask;
    for (let pass = 0; pass < 2; pass++) {
        const e = new Uint8Array(N);
        for (let y = 1; y < height-1; y++) for (let x = 1; x < width-1; x++) {
            const i = y * width + x;
            if (cur[i] && cur[i-1] && cur[i+1] && cur[i-width] && cur[i+width]) e[i] = 1;
        }
        const d = new Uint8Array(N);
        for (let y = 1; y < height-1; y++) for (let x = 1; x < width-1; x++) {
            const i = y * width + x;
            if (e[i]) { d[i] = d[i-1] = d[i+1] = d[i-width] = d[i+width] = 1; }
        }
        cur = d;
    }
    const clean = cur;

    post('progress', 92);

    // ── Optional edge refinement ───────────────────────────────────────────────
    let finalMask = clean;
    if (refineEdge) {
        const feathered = new Uint8Array(N);
        for (let y = 1; y < height-1; y++) for (let x = 1; x < width-1; x++) {
            const i = y * width + x;
            if (!clean[i]) continue;
            const isBorder = !clean[i-1] || !clean[i+1] || !clean[i-width] || !clean[i+width];
            if (!isBorder) { feathered[i] = 1; continue; }
            const hi = idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2]);
            if (refFgHist[hi] > refBgHist[hi] * 0.7) feathered[i] = 1;
        }
        finalMask = feathered;
    }

    post('progress', 100);
    self.postMessage({ type: 'done', mask: finalMask.buffer }, [finalMask.buffer]);

    function post(type, value) { self.postMessage({ type, value }); }
};
