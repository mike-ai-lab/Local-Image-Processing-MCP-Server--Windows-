/**
 * history.js — Single coherent document/selection history manager.
 *
 * Replaces ALL previous undo systems:
 *   - state.undoStack / redoStack (selection mask snapshots)
 *   - state.imageUndoStack / imageRedoStack (canvas pixel snapshots)
 *
 * ALL undoable operations must go through this module.
 * There is exactly one HistoryManager instance: `historyManager`.
 *
 * Command kinds:
 *   'selection'      — globalSelectionMask changed
 *   'layerContent'   — a layer's ImageData changed (includes image loads, BG Remove)
 *   'layerProperty'  — visible, opacity, blendMode, locked, name changed
 *   'layerCreated'   — a layer was added
 *   'layerDeleted'   — a layer was removed
 *   'layerDuplicated'— a layer was duplicated (special case of created, with source info)
 *   'layerReordered' — layer order changed
 *
 * Undo/redo apply the inverse operation through layerStore / state setters,
 * then trigger a re-render. They NEVER write to imageCanvas directly.
 *
 * The UI reads canUndo() / canRedo() to drive button enabled state.
 * updateUndoRedoBtns() must be called after every push/undo/redo.
 */

import { layerStore } from './layers.js';
import * as state from './state.js';
import { appDocument } from './document.js';

// ─── Lazy imports to break circular dependencies ──────────────────────────────
// renderer and ui are imported lazily inside methods that need them.
// This avoids the circular chain: history → renderer → document → (back)
// and history → ui → state → (back).

const MAX_HISTORY = 50;

class HistoryManager {
    constructor() {
        this._undo = [];  // Command[]
        this._redo = [];
    }

    // ─── Query ────────────────────────────────────────────────────────────────
    canUndo() { return this._undo.length > 0; }
    canRedo() { return this._redo.length > 0; }

    // ─── Push a new command ───────────────────────────────────────────────────
    push(command) {
        this._undo.push(command);
        if (this._undo.length > MAX_HISTORY) this._undo.shift();
        this._redo = [];
        console.log(`[history] PUSH kind=${command.kind}`, {
            toolBefore: command.toolBefore,
            toolAfter:  command.toolAfter,
            undoDepth:  this._undo.length,
        });
        this._refreshUI();
    }

    // ─── Undo ─────────────────────────────────────────────────────────────────
    undo() {
        if (!this._undo.length) { console.log('[history] UNDO — stack empty'); return; }
        const cmd = this._undo.pop();
        console.log(`[history] UNDO kind=${cmd.kind}`, {
            toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter,
            currentTool: state.currentTool,
        });
        const inverse = this._applyUndo(cmd);
        console.log(`[history] UNDO inverse pushed to redo:`, inverse
            ? { kind: inverse.kind, toolBefore: inverse.toolBefore, toolAfter: inverse.toolAfter }
            : null
        );
        if (inverse) this._redo.push(inverse);
        this._refreshUI();
    }

    // ─── Redo ─────────────────────────────────────────────────────────────────
    redo() {
        if (!this._redo.length) { console.log('[history] REDO — stack empty'); return; }
        const cmd = this._redo.pop();
        console.log(`[history] REDO kind=${cmd.kind}`, {
            toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter,
            currentTool: state.currentTool,
        });
        const inverse = this._applyRedo(cmd);
        console.log(`[history] REDO inverse pushed to undo:`, inverse
            ? { kind: inverse.kind, toolBefore: inverse.toolBefore, toolAfter: inverse.toolAfter }
            : null
        );
        if (inverse) this._undo.push(inverse);
        this._refreshUI();
    }

    // ─── Clear all history ────────────────────────────────────────────────────
    clear() {
        this._undo = [];
        this._redo = [];
        this._refreshUI();
    }

    // ─── Apply undo: reverse the command, return the redo inverse ─────────────
    _applyUndo(cmd) {
        switch (cmd.kind) {

            case 'selection': {
                const current = state.globalSelectionMask
                    ? state.globalSelectionMask.slice()
                    : null;
                const toolAtUndo = state.currentTool;
                state.setGlobalSelectionMask(cmd.before ? cmd.before.slice() : null);
                this._rebuildContours();
                console.log(`[history] _applyUndo selection — restoring toolBefore='${cmd.toolBefore}', toolAtUndo='${toolAtUndo}'`);
                this._restoreTool(cmd.toolBefore);
                this._render();
                return { kind: 'selection', before: cmd.before, after: current,
                         toolBefore: cmd.toolBefore, toolAfter: toolAtUndo };
            }

            case 'layerContent': {
                const layer = layerStore.getLayerById(cmd.layerId);
                // Layer may not exist if before=null (image load undo blanks canvas)
                const toolAtUndo = state.currentTool;
                const currentContent = layer ? _cloneContent(layer.content) : null;

                if (cmd.before === null) {
                    // Undo of image load — blank the layer content
                    if (layer) {
                        layerStore.updateLayerContent(cmd.layerId, { type: 'empty', width: layer.content.width, height: layer.content.height });
                    }
                } else if (layer) {
                    layerStore.updateLayerContent(cmd.layerId, _cloneContent(cmd.before));
                }

                console.log(`[history] _applyUndo layerContent — toolBefore='${cmd.toolBefore}', toolAtUndo='${toolAtUndo}'`);
                if (cmd.toolBefore !== undefined) this._restoreTool(cmd.toolBefore);
                this._render();
                return { kind: 'layerContent', layerId: cmd.layerId,
                         before: cmd.before, after: currentContent,
                         toolBefore: cmd.toolBefore, toolAfter: toolAtUndo };
            }

            case 'layerProperty': {
                const layer = layerStore.getLayerById(cmd.layerId);
                if (!layer) return null;
                const currentVal = layer[cmd.prop];
                _applyLayerProperty(cmd.layerId, cmd.prop, cmd.before);
                this._render();
                return { kind: 'layerProperty', layerId: cmd.layerId,
                         prop: cmd.prop, before: cmd.before, after: currentVal };
            }

            case 'layerCreated': {
                // Undo creation = delete the layer
                const layer = layerStore.getLayerById(cmd.snapshot.id);
                const idx = layer ? layerStore.getAllLayers().indexOf(layer) : -1;
                layerStore.deleteLayer(cmd.snapshot.id);
                if (cmd.toolBefore !== undefined) this._restoreTool(cmd.toolBefore);
                this._render();
                return { kind: 'layerDeleted', snapshot: cmd.snapshot, index: idx,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerDeleted': {
                // Undo deletion = re-insert at original index
                _insertLayerFromSnapshot(cmd.snapshot, cmd.index);
                if (cmd.toolAfter !== undefined) this._restoreTool(cmd.toolAfter);
                this._render();
                return { kind: 'layerCreated', snapshot: cmd.snapshot,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerReordered': {
                _restoreLayerOrder(cmd.before);
                this._render();
                return { kind: 'layerReordered', before: cmd.before, after: cmd.after };
            }

            case 'layerMoved': {
                // Undo move → restore before offset
                layerStore.setLayerOffset(cmd.layerId, cmd.beforeX, cmd.beforeY);
                this._render();
                return { kind: 'layerMoved', layerId: cmd.layerId,
                         beforeX: cmd.beforeX, beforeY: cmd.beforeY,
                         afterX: cmd.afterX,   afterY: cmd.afterY,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerTransform': {
                // Undo transform → restore before state
                layerStore.setLayerTransform(cmd.layerId, cmd.before);
                this._render();
                return { kind: 'layerTransform', layerId: cmd.layerId,
                         before: cmd.before, after: cmd.after,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'crop': {
                // Undo crop → restore all layers and canvas dimensions
                _restoreCropState(cmd.before);
                this._render();
                return { kind: 'crop', before: cmd.before, after: cmd.after };
            }

            case 'mergeDown': {
                // Undo merge — restore both original layers
                const { snapActive, snapBelow, idxActive, idxBelow, beforeBelowContent } = cmd;
                // Restore below layer's original content
                layerStore.updateLayerContent(snapBelow.id, _cloneContent(beforeBelowContent));
                layerStore.setLayerTransform(snapBelow.id, {
                    offsetX: snapBelow.offsetX || 0, offsetY: snapBelow.offsetY || 0,
                    scaleX: snapBelow.scaleX ?? 1, scaleY: snapBelow.scaleY ?? 1,
                });
                // Re-insert the deleted active layer at its original index
                _insertLayerFromSnapshot(snapActive, idxActive);
                this._render();
                return { kind: 'mergeDown', ...cmd };
            }

            case 'flatten': {
                // Undo flatten — restore all original layers
                const { snapshots } = cmd;
                const bottom = layerStore.getAllLayers()[0];
                // Restore bottom layer original content
                const bottomSnap = snapshots[0];
                layerStore.updateLayerContent(bottom.id, _cloneContent(bottomSnap.content));
                layerStore.renameLayer(bottom.id, bottomSnap.name);
                // Re-insert all other layers
                for (let i = 1; i < snapshots.length; i++) {
                    _insertLayerFromSnapshot(snapshots[i], snapshots[i].index);
                }
                this._render();
                return { kind: 'flatten', ...cmd };
            }

            default:
                return null;
        }
    }

    // ─── Apply redo: re-apply the command, return the undo inverse ────────────
    _applyRedo(cmd) {
        // Redo is symmetric: swap before/after and re-apply the same logic.
        // For creation/deletion we flip the kind.
        switch (cmd.kind) {

            case 'selection': {
                const current = state.globalSelectionMask
                    ? state.globalSelectionMask.slice()
                    : null;
                const toolAtRedo = state.currentTool;
                state.setGlobalSelectionMask(cmd.after ? cmd.after.slice() : null);
                this._rebuildContours();
                console.log(`[history] _applyRedo selection — restoring toolAfter='${cmd.toolAfter}', toolAtRedo='${toolAtRedo}'`);
                this._restoreTool(cmd.toolAfter);
                this._render();
                return { kind: 'selection', before: current, after: cmd.after,
                         toolBefore: toolAtRedo, toolAfter: cmd.toolAfter };
            }

            case 'layerContent': {
                const layer = layerStore.getLayerById(cmd.layerId);
                if (!layer) return null;
                const toolAtRedo = state.currentTool;
                const currentContent = _cloneContent(layer.content);
                if (cmd.after !== null) {
                    layerStore.updateLayerContent(cmd.layerId, _cloneContent(cmd.after));
                }
                console.log(`[history] _applyRedo layerContent — toolAfter='${cmd.toolAfter}', toolAtRedo='${toolAtRedo}'`);
                if (cmd.toolAfter !== undefined) this._restoreTool(cmd.toolAfter);
                this._render();
                return { kind: 'layerContent', layerId: cmd.layerId,
                         before: currentContent, after: cmd.after,
                         toolBefore: toolAtRedo, toolAfter: cmd.toolAfter };
            }

            case 'layerProperty': {
                const layer = layerStore.getLayerById(cmd.layerId);
                if (!layer) return null;
                const currentVal = layer[cmd.prop];
                _applyLayerProperty(cmd.layerId, cmd.prop, cmd.after);
                this._render();
                return { kind: 'layerProperty', layerId: cmd.layerId,
                         prop: cmd.prop, before: currentVal, after: cmd.after };
            }

            case 'layerDeleted': {
                // Redo deletion = delete again
                const layer = layerStore.getLayerById(cmd.snapshot.id);
                const idx = layer ? layerStore.getAllLayers().indexOf(layer) : -1;
                layerStore.deleteLayer(cmd.snapshot.id);
                if (cmd.toolBefore !== undefined) this._restoreTool(cmd.toolBefore);
                this._render();
                return { kind: 'layerCreated', snapshot: cmd.snapshot, index: idx,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerCreated': {
                // Redo creation = re-insert
                _insertLayerFromSnapshot(cmd.snapshot, cmd.index);
                if (cmd.toolAfter !== undefined) this._restoreTool(cmd.toolAfter);
                this._render();
                return { kind: 'layerDeleted', snapshot: cmd.snapshot, index: cmd.index,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerReordered': {
                _restoreLayerOrder(cmd.after);
                this._render();
                return { kind: 'layerReordered', before: cmd.before, after: cmd.after };
            }

            case 'layerMoved': {
                // Redo move → apply after offset
                layerStore.setLayerOffset(cmd.layerId, cmd.afterX, cmd.afterY);
                this._render();
                return { kind: 'layerMoved', layerId: cmd.layerId,
                         beforeX: cmd.beforeX, beforeY: cmd.beforeY,
                         afterX: cmd.afterX,   afterY: cmd.afterY,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'layerTransform': {
                // Redo transform → apply after state
                layerStore.setLayerTransform(cmd.layerId, cmd.after);
                this._render();
                return { kind: 'layerTransform', layerId: cmd.layerId,
                         before: cmd.before, after: cmd.after,
                         toolBefore: cmd.toolBefore, toolAfter: cmd.toolAfter };
            }

            case 'crop': {
                // Redo crop → restore after state
                _restoreCropState(cmd.after);
                this._render();
                return { kind: 'crop', before: cmd.before, after: cmd.after };
            }

            case 'mergeDown': {
                // Redo merge — re-apply the merge
                const { snapActive, snapBelow, mergedContent } = cmd;
                layerStore.updateLayerContent(snapBelow.id, _cloneContent(mergedContent));
                layerStore.setLayerTransform(snapBelow.id, { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 });
                layerStore.deleteLayer(snapActive.id);
                layerStore.setActiveLayer(snapBelow.id);
                this._render();
                return { kind: 'mergeDown', ...cmd };
            }

            case 'flatten': {
                // Redo flatten — re-apply flatten
                const { snapshots, mergedContent } = cmd;
                const all = layerStore.getAllLayers();
                const bottom = all[0];
                layerStore.updateLayerContent(bottom.id, _cloneContent(mergedContent));
                layerStore.setLayerTransform(bottom.id, { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 });
                layerStore.renameLayer(bottom.id, 'Background');
                for (let i = all.length - 1; i >= 1; i--) layerStore.deleteLayer(all[i].id);
                layerStore.setActiveLayer(bottom.id);
                this._render();
                return { kind: 'flatten', ...cmd };
            }

            default:
                return null;
        }
    }

    _render() {
        // Lazy import to avoid circular dependency at module load time.
        import('./renderer.js').then(m => m.requestRender());
    }

    _rebuildContours() {
        // Lazy import — avoids circular: history → selection → history
        import('./selection.js').then(m => m.rebuildContoursFromGlobalMask());
    }

    _refreshUI() {
        // Lazy import — avoids circular: history → ui → state
        import('./ui.js').then(m => m.updateUndoRedoBtns());
    }

    /**
     * Restore the active tool when undoing/redoing a selection command.
     * Synchronous — state and DOM are updated immediately, no async race.
     * Only switches to selection tools — never to 'bgrm'.
     */
    _restoreTool(tool) {
        if (!tool) {
            console.log('[history] _restoreTool — no tool provided, skipping');
            return;
        }
        const selectionTools = ['wand','quick','rect-marquee','lasso','marquee','smart','ai'];
        const allowed = selectionTools.includes(tool) || tool === 'bgrm' || tool === 'move' || tool === 'transform';
        if (!allowed) {
            console.log(`[history] _restoreTool — tool '${tool}' not in allowed list, skipping`);
            return;
        }
        if (state.currentTool === tool) {
            console.log(`[history] _restoreTool — already on '${tool}', no switch needed`);
            return;
        }
        console.log(`[history] _restoreTool: '${state.currentTool}' → '${tool}'`);
        state.setCurrentTool(tool);
        // Query by value, not constructed ID — radio IDs don't always match tool values
        // (e.g. value="rect-marquee" has id="tool-rect", not "tool-rect-marquee")
        const radio = document.querySelector(`input[name="tool"][value="${tool}"]`);
        if (radio) {
            radio.checked = true;
            console.log(`[history] _restoreTool — radio value="${tool}" checked`);
        } else {
            console.warn(`[history] _restoreTool — radio value="${tool}" NOT FOUND in DOM`);
        }
        import('./ui.js').then(m => m.updateUIContext(tool));
    }
}

// ─── Layer property setter (no history — called from within undo/redo) ────────
// Sets a layer property to a specific value without recording history.
// 'locked' uses conditional toggle so the value lands at exactly the desired state.
function _applyLayerProperty(layerId, prop, value) {
    switch (prop) {
        case 'visible':   layerStore.setVisible(layerId, value);   break;
        case 'opacity':   layerStore.setOpacity(layerId, value);   break;
        case 'blendMode': layerStore.setBlendMode(layerId, value); break;
        case 'locked': {
            const layer = layerStore.getLayerById(layerId);
            if (layer && layer.locked !== value) layerStore.toggleLock(layerId);
            break;
        }
        case 'name':      layerStore.renameLayer(layerId, value);   break;
        default: break;
    }
}

// ─── Content cloning ──────────────────────────────────────────────────────────
export function _cloneContent(content) {
    if (!content) return null;
    if (content.type === 'raster' && content.imageData) {
        const copy = new ImageData(
            new Uint8ClampedArray(content.imageData.data),
            content.imageData.width,
            content.imageData.height
        );
        return { type: 'raster', imageData: copy, width: copy.width, height: copy.height };
    }
    return { ...content };
}

// ─── Layer order restore ──────────────────────────────────────────────────────
function _restoreLayerOrder(orderedIds) {
    // orderedIds: string[] from bottom to top
    const layers = layerStore.getAllLayers();
    orderedIds.forEach((id, targetIdx) => {
        const currentIdx = layers.findIndex(l => l.id === id);
        if (currentIdx !== targetIdx) layerStore.moveLayer(id, targetIdx);
    });
}

// ─── Layer re-insertion from snapshot ────────────────────────────────────────
function _insertLayerFromSnapshot(snapshot, index) {
    // Re-create the layer at the saved index with saved content.
    const layer = layerStore.createLayer({
        name      : snapshot.name,
        type      : snapshot.content.type,
        imageData : snapshot.content.imageData
            ? new ImageData(
                new Uint8ClampedArray(snapshot.content.imageData.data),
                snapshot.content.imageData.width,
                snapshot.content.imageData.height)
            : undefined,
        width     : snapshot.content.width,
        height    : snapshot.content.height,
    });
    // createLayer inserts above active and activates — move to saved index
    if (index >= 0) layerStore.moveLayer(layer.id, index);
    // Restore properties
    layerStore.setVisible(layer.id, snapshot.visible);
    layerStore.setOpacity(layer.id, snapshot.opacity);
    layerStore.setBlendMode(layer.id, snapshot.blendMode);
    if (layer.locked !== snapshot.locked) layerStore.toggleLock(layer.id);
    layerStore.renameLayer(layer.id, snapshot.name);
    // Restore canvas offset if present in snapshot
    if (snapshot.offsetX !== undefined || snapshot.offsetY !== undefined) {
        layerStore.setLayerTransform(layer.id, {
            offsetX: snapshot.offsetX || 0,
            offsetY: snapshot.offsetY || 0,
            scaleX:  snapshot.scaleX  ?? 1,
            scaleY:  snapshot.scaleY  ?? 1,
        });
    }
}

// ─── Crop state restore (used by undo/redo crop) ──────────────────────────────
function _restoreCropState(snapshot) {
    const { layers, w, h } = snapshot;

    // Resize canvases and update document model
    const imgCanvas    = document.getElementById('imageCanvas');
    const selectCanvas = document.getElementById('selectionCanvas');
    if (imgCanvas)    { imgCanvas.width    = w; imgCanvas.height    = h; }
    if (selectCanvas) { selectCanvas.width = w; selectCanvas.height = h; }
    appDocument.setDimensions(w, h);
    state.setCanvasDimensions(w, h);
    state.setGlobalSelectionMask(new Uint8Array(w * h));

    // Restore each layer's content and offset
    layers.forEach(snap => {
        const layer = layerStore.getLayerById(snap.id);
        if (!layer) return;
        layerStore.updateLayerContent(snap.id, _cloneContent(snap.content));
        layerStore.setLayerOffset(snap.id, snap.offsetX || 0, snap.offsetY || 0);
    });
}

// ─── Singleton ────────────────────────────────────────────────────────────────
export const historyManager = new HistoryManager();
