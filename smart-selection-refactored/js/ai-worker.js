/**
 * ai-worker.js — Web Worker for AI segmentation.
 *
 * Primary path: SAM (Segment Anything Model) via @xenova/transformers,
 * loading model files from /models/sam/ on our own server (permanent disk storage).
 *
 * Fallback path: histogram + edge-aware flood fill (original CPU algorithm),
 * used if SAM models are not yet downloaded.
 *
 * Message protocol (in):
 *   { type: 'segment', pixels, width, height, fgHints, bgHints, sensitivity, refineEdge }
 *   { type: 'encode',  pixels, width, height }   — pre-encode image (optional warm-up)
 *
 * Message protocol (out):
 *   { type: 'progress', value: 0-100 }
 *   { type: 'status',   text: string }
 *   { type: 'done',     mask: ArrayBuffer }
 *   { type: 'error',    message: string }
 *   { type: 'sam_ready', quantized: bool }  — SAM loaded successfully
 *   { type: 'sam_unavailable' }              — falling back to CPU
 */

// ─── Transformers.js import (ES module worker) ────────────────────────────────
// Points env.localModelPath at our server so ONNX files come from disk, not CDN.
import { env, SamModel, AutoProcessor, RawImage } from
    '/js/transformers.min.js';

// ── Tell Transformers.js to load from our local server ────────────────────────
// localModelPath = '/models/sam/' means it will fetch:
//   /models/sam/Xenova/sam-vit-base/config.json  etc.
// which our server maps to:
//   smart-selection-refactored/models/sam/Xenova/sam-vit-base/config.json
//
// allowRemoteModels = false: don't fall back to HuggingFace for model weights
// useBrowserCache   = false: always read from localModelPath, not browser cache
// WASM runtime itself is loaded from CDN (part of the transformers.js package import above)
env.localModelPath        = '/models/sam/';
env.allowRemoteModels     = false;
env.allowLocalModels      = true;
env.useBrowserCache       = false;
env.backends.onnx.wasm.numThreads = 1;

const MODEL_ID = 'Xenova/sam-vit-base';

// ─── Module-level SAM state (persists across messages) ───────────────────────
let _processor = null;
let _model     = null;
let _embedding = null;   // { tensor, srcWidth, srcHeight } — cached image embedding
let _samReady  = false;
let _samFailed = false;

// ─── Load SAM (called once) ───────────────────────────────────────────────────
async function _loadSam() {
    if (_samReady || _samFailed) return;
    try {
        post('status', 'Loading SAM model…');
        [_processor, _model] = await Promise.all([
            AutoProcessor.from_pretrained(MODEL_ID),
            SamModel.from_pretrained(MODEL_ID, { quantized: true }),
        ]);
        _samReady = true;
        self.postMessage({ type: 'sam_ready', quantized: true });
    } catch (e) {
        _samFailed = true;
        self.postMessage({ type: 'sam_unavailable', reason: e.message });
    }
}

// ─── Message handler ──────────────────────────────────────────────────────────
self.onmessage = async function(ev) {
    const msg = ev.data;

    if (msg.type === 'load') {
        // Only attempt SAM load if caller confirms models are on disk
        if (msg.modelsPresent) {
            await _loadSam();
        } else {
            self.postMessage({ type: 'sam_unavailable', reason: 'Models not downloaded yet' });
        }
        return;
    }

    const { pixels, width, height, fgHints, bgHints, sensitivity, refineEdge, modelsPresent } = msg;

    // Try SAM only if models are confirmed on disk
    if (modelsPresent && !_samFailed) {
        if (!_samReady) await _loadSam();
        if (_samReady) {
            await _runSam(pixels, width, height, fgHints, bgHints);
            return;
        }
    }

    // Fallback to CPU algorithm
    if (!modelsPresent) {
        post('status', 'SAM models not downloaded — using CPU selection.');
    } else {
        post('status', 'SAM failed — using CPU selection fallback.');
    }
    _runCpu(pixels, width, height, fgHints, bgHints, sensitivity, refineEdge);
};

// ─── SAM segmentation ─────────────────────────────────────────────────────────
async function _runSam(pixels, width, height, fgHints, bgHints) {
    try {
        post('progress', 5);

        // Build RawImage from raw RGBA pixels — RawImage expects RGB (3 channels)
        const rgb = new Uint8ClampedArray(width * height * 3);
        for (let i = 0; i < width * height; i++) {
            rgb[i * 3]     = pixels[i * 4];
            rgb[i * 3 + 1] = pixels[i * 4 + 1];
            rgb[i * 3 + 2] = pixels[i * 4 + 2];
        }
        const rawImage = new RawImage(rgb, width, height, 3);

        post('progress', 10);

        // Re-encode only if image dimensions changed or first run
        if (!_embedding || _embedding.srcWidth !== width || _embedding.srcHeight !== height) {
            post('status', 'SAM: encoding image…');
            const inputs = await _processor(rawImage);
            post('progress', 35);
            const { image_embeddings, image_positional_embeddings } =
                await _model.get_image_embeddings(inputs);
            _embedding = {
                image_embeddings,
                image_positional_embeddings,
                reshaped_input_sizes:  inputs.reshaped_input_sizes,
                original_sizes:        inputs.original_sizes,
                srcWidth: width,
                srcHeight: height,
            };
            post('progress', 60);
        } else {
            post('progress', 60);
        }

        post('status', 'SAM: decoding mask…');

        // Build normalised point coords — shape must be [[[x,y], [x,y], ...]]
        // and labels [[[1, 0, ...]]] — all points in a single batch
        const pts = [];
        const lbs = [];

        for (const h of fgHints) {
            pts.push([h.x, h.y]);   // raw pixel coords — processor normalizes internally
            lbs.push(1);
        }
        for (const h of bgHints) {
            pts.push([h.x, h.y]);
            lbs.push(0);
        }

        if (pts.length === 0) {
            pts.push([width * 0.5, height * 0.5]);
            lbs.push(1);
        }

        // processor _call(image, input_points, input_labels) — positional args
        const decoderInputs = await _processor(
            rawImage,
            [[pts]],   // shape: [1, 1, N, 2]
            [[lbs]]    // shape: [1, 1, N]
        );

        const { pred_masks, iou_scores } = await _model({
            ...decoderInputs,
            image_embeddings:            _embedding.image_embeddings,
            image_positional_embeddings: _embedding.image_positional_embeddings,
        });

        post('progress', 88);

        // Pick best mask — highest IoU score
        const scores  = Array.from(iou_scores.data);
        const bestIdx = scores.indexOf(Math.max(...scores));

        // pred_masks: [batch, num_masks, H, W] — resize best slice to doc dims
        const mH = pred_masks.dims[2];
        const mW = pred_masks.dims[3];
        const perMask = mH * mW;
        const maskSlice = new Float32Array(perMask);
        const base = bestIdx * perMask;
        for (let i = 0; i < perMask; i++) maskSlice[i] = pred_masks.data[base + i];

        const finalMask = _resizeMask(maskSlice, mW, mH, width, height);

        post('progress', 100);
        post('status', `SAM done — ${finalMask.reduce((a,v)=>a+v,0).toLocaleString()} px selected.`);
        self.postMessage({ type: 'done', mask: finalMask.buffer }, [finalMask.buffer]);

    } catch (e) {
        // Don't permanently fail — allow retry on next click
        post('status', 'SAM error: ' + e.message + ' — falling back to CPU.');
        console.error('[SAM worker]', e);
        _runCpu(pixels, width, height, fgHints, bgHints, 22, true);
    }
}

// ─── Nearest-neighbour mask resize ───────────────────────────────────────────
function _resizeMask(src, srcW, srcH, dstW, dstH) {
    const out = new Uint8Array(dstW * dstH);
    const scaleX = srcW / dstW;
    const scaleY = srcH / dstH;
    for (let dy = 0; dy < dstH; dy++) {
        const sy = Math.min(srcH - 1, Math.floor(dy * scaleY));
        for (let dx = 0; dx < dstW; dx++) {
            const sx = Math.min(srcW - 1, Math.floor(dx * scaleX));
            // SAM outputs logits — threshold at 0
            out[dy * dstW + dx] = src[sy * srcW + sx] > 0 ? 1 : 0;
        }
    }
    return out;
}

// ─── CPU fallback (original histogram + flood fill) ──────────────────────────
function _runCpu(pixels, width, height, fgHints, bgHints, sensitivity = 22, refineEdge = true) {
    const N    = width * height;
    const BINS = 16;

    function bin(v)      { return Math.min(BINS - 1, (v / 256 * BINS) | 0); }
    function idx3(r,g,b) { return bin(r) * BINS * BINS + bin(g) * BINS + bin(b); }

    post('progress', 10);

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
        const strip = Math.max(4, Math.round((width + height) * 0.02));
        for (let x = 0; x < width; x++) {
            for (let y = 0; y < strip; y++) bgSeedMask[y * width + x] = 1;
            for (let y = height - strip; y < height; y++) bgSeedMask[y * width + x] = 1;
        }
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < strip; x++) bgSeedMask[y * width + x] = 1;
            for (let x = width - strip; x < width; x++) bgSeedMask[y * width + x] = 1;
        }
    } else {
        markHint(bgHints, bgSeedMask);
    }

    post('progress', 20);

    const fgHist = new Float32Array(BINS * BINS * BINS);
    const bgHist = new Float32Array(BINS * BINS * BINS);
    let fgCount = 0, bgCount = 0;

    for (let i = 0; i < N; i++) {
        if (fgSeedMask[i]) { fgHist[idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2])]++; fgCount++; }
        else if (bgSeedMask[i]) { bgHist[idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2])]++; bgCount++; }
    }

    const smooth = 1e-5;
    if (fgCount > 0) for (let i = 0; i < fgHist.length; i++) fgHist[i] = fgHist[i] / fgCount + smooth;
    if (bgCount > 0) for (let i = 0; i < bgHist.length; i++) bgHist[i] = bgHist[i] / bgCount + smooth;

    post('progress', 40);

    const sens = sensitivity / 100.0;
    function scoreMask(fh, bh) {
        const m = new Uint8Array(N);
        for (let i = 0; i < N; i++) {
            const hi = idx3(pixels[i*4], pixels[i*4+1], pixels[i*4+2]);
            if (fh[hi] >= bh[hi] * (1.0 - sens)) m[i] = 1;
        }
        for (let i = 0; i < N; i++) { if (fgSeedMask[i]) m[i] = 1; if (bgSeedMask[i]) m[i] = 0; }
        return m;
    }

    let mask = scoreMask(fgHist, bgHist);
    post('progress', 55);

    const diffs = [];
    const sStep = Math.max(1, Math.floor(N / 2000));
    for (let i = 0; i < N - 1; i += sStep) {
        const a = i*4, b = (i+1)*4;
        const dr = pixels[a]-pixels[b], dg = pixels[a+1]-pixels[b+1], db = pixels[a+2]-pixels[b+2];
        diffs.push(Math.sqrt(dr*dr+dg*dg+db*db));
    }
    diffs.sort((a,b) => a-b);
    const edgeTol = (diffs[Math.floor(diffs.length * 0.80)] || 30) * (sensitivity / 30.0);

    function floodFill(prevMask) {
        const vis = new Uint8Array(N);
        const q   = new Int32Array(N);
        let h = 0, t = 0;
        for (let i = 0; i < N; i++) if (fgSeedMask[i] && !vis[i]) { vis[i] = 1; q[t++] = i; }
        while (h < t) {
            const p = q[h++], px = p % width, py = (p / width) | 0;
            const pr = pixels[p*4], pg = pixels[p*4+1], pb = pixels[p*4+2];
            for (const n of [py>0?p-width:-1, py<height-1?p+width:-1, px>0?p-1:-1, px<width-1?p+1:-1]) {
                if (n===-1||vis[n]||bgSeedMask[n]) continue;
                const dr=pr-pixels[n*4],dg=pg-pixels[n*4+1],db=pb-pixels[n*4+2];
                if (Math.sqrt(dr*dr+dg*dg+db*db) > edgeTol) continue;
                vis[n]=1; q[t++]=n;
            }
        }
        const m = new Uint8Array(N);
        for (let i = 0; i < N; i++) { m[i] = vis[i] ? 1 : 0; if (bgSeedMask[i]) m[i] = 0; }
        return m;
    }

    mask = floodFill(mask);
    post('progress', 70);

    // Refine histograms from first pass
    const rfh = new Float32Array(BINS*BINS*BINS), rbh = new Float32Array(BINS*BINS*BINS);
    let rfg = 0, rbg = 0;
    for (let i = 0; i < N; i++) {
        const hi = idx3(pixels[i*4],pixels[i*4+1],pixels[i*4+2]);
        if (mask[i]) { rfh[hi]++; rfg++; } else { rbh[hi]++; rbg++; }
    }
    if (rfg>0) for (let i=0;i<rfh.length;i++) rfh[i]=rfh[i]/rfg+smooth;
    if (rbg>0) for (let i=0;i<rbh.length;i++) rbh[i]=rbh[i]/rbg+smooth;
    mask = floodFill(scoreMask(rfh, rbh));

    post('progress', 85);

    // Morphological clean
    let cur = mask;
    for (let pass = 0; pass < 2; pass++) {
        const e = new Uint8Array(N);
        for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++) {
            const i=y*width+x; if (cur[i]&&cur[i-1]&&cur[i+1]&&cur[i-width]&&cur[i+width]) e[i]=1;
        }
        const d = new Uint8Array(N);
        for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++) {
            const i=y*width+x; if (e[i]) { d[i]=d[i-1]=d[i+1]=d[i-width]=d[i+width]=1; }
        }
        cur = d;
    }

    let finalMask = cur;
    if (refineEdge) {
        const feathered = new Uint8Array(N);
        for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++) {
            const i=y*width+x; if (!cur[i]) continue;
            const isBorder = !cur[i-1]||!cur[i+1]||!cur[i-width]||!cur[i+width];
            if (!isBorder) { feathered[i]=1; continue; }
            const hi=idx3(pixels[i*4],pixels[i*4+1],pixels[i*4+2]);
            if (rfh[hi]>rbh[hi]*0.7) feathered[i]=1;
        }
        finalMask = feathered;
    }

    post('progress', 100);
    self.postMessage({ type: 'done', mask: finalMask.buffer }, [finalMask.buffer]);
}

function post(type, value) { self.postMessage({ type, value }); }
