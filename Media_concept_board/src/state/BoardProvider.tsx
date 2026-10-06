import React, { useState, useCallback, useEffect } from 'react';
import type { BoardObject, HistoryEntry } from '../types';
import { BoardContext } from './boardStore';
import { saveMediaBlob, loadMediaBlob, fetchBlobFromUrl } from '../utils/mediaStorage';

const MAX_HISTORY = 100;

function cloneObjects(objects: BoardObject[]): BoardObject[] {
  return objects.map(o => ({ ...o }));
}

/**
 * Media registry: keeps blob URLs alive for the lifetime of the session.
 * Keyed by object id. When an object is permanently gone from ALL history
 * entries AND the live board, then and only then we revoke the URL.
 * During undo/redo the blob URL must remain valid.
 */
const mediaRegistry = new Map<string, string>();

function registerMedia(id: string, blobUrl: string) {
  mediaRegistry.set(id, blobUrl);
}

/** Returns a safe src for a media object — falls back to registry if needed */
export function resolveMediaSrc(id: string, src: string): string {
  if (src && src.length > 0) return src;
  return mediaRegistry.get(id) ?? src;
}

function loadFromStorage(): BoardObject[] {
  try {
    const raw = localStorage.getItem('mcb_objects');
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BoardObject[];
    // Keep all objects. Blob src fields will be restored from IndexedDB in useEffect.
    // Clear stale blob: URLs that won't work after reload (IDB restore handles them).
    return parsed.map(o => {
      if ((o.type === 'image' || o.type === 'video') && o.src.startsWith('blob:')) {
        return { ...o, src: '' } as BoardObject;
      }
      return o;
    });
  } catch {
    return [];
  }
}

function saveToStorage(objects: BoardObject[]) {
  try {
    // Save all objects; strip blob: URLs since they don't survive reload
    // (IDB holds the actual blobs)
    const serializable = objects.map(o => {
      if ((o.type === 'image' || o.type === 'video') && o.src.startsWith('blob:')) {
        return { ...o, src: '' };
      }
      return o;
    });
    localStorage.setItem('mcb_objects', JSON.stringify(serializable));
  } catch {
    // ignore quota errors
  }
}

export function BoardProvider({ children }: { children: React.ReactNode }) {
  const [objects, setObjectsRaw] = useState<BoardObject[]>(loadFromStorage);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIdsRaw] = useState<string[]>([]);
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);

  // On mount: restore blob URLs from IndexedDB for any media objects
  useEffect(() => {
    setObjectsRaw(prev => {
      const mediaObjs = prev.filter(
        o => (o.type === 'image' || o.type === 'video') && !o.src.startsWith('blob:')
      );
      if (mediaObjs.length === 0) return prev;

      // Kick off async restores; update objects as each resolves
      mediaObjs.forEach(async (obj) => {
        if (obj.type !== 'image' && obj.type !== 'video') return;
        const blobUrl = await loadMediaBlob(obj.id);
        if (!blobUrl) return;
        // Register in session registry
        mediaRegistry.set(obj.id, blobUrl);
        setObjectsRaw(cur =>
          cur.map(o => o.id === obj.id ? { ...o, src: blobUrl } as BoardObject : o)
        );
      });

      return prev;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------------
  // History helpers
  // ---------------------------------------------------------------------------

  /** Push a snapshot of `prev` onto the undo stack and clear redo. */
  const pushHistory = useCallback((prev: BoardObject[]) => {
    setUndoStack(s => [...s, { objects: cloneObjects(prev) }].slice(-MAX_HISTORY));
    setRedoStack([]);
  }, []);

  /**
   * Mutate objects without adding to undo history.
   * Used during continuous pointer gestures (drag/resize/rotate frames).
   */
  const setObjectsSilent = useCallback((updater: (prev: BoardObject[]) => BoardObject[]) => {
    setObjectsRaw(prev => {
      const next = updater(prev);
      saveToStorage(next);
      return next;
    });
  }, []);

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  const setObjects = useCallback((next: BoardObject[]) => {
    setObjectsRaw(next);
    saveToStorage(next);
  }, []);

  const addObject = useCallback((obj: BoardObject) => {
    if ((obj.type === 'image' || obj.type === 'video') && obj.src.startsWith('blob:')) {
      registerMedia(obj.id, obj.src);
      fetchBlobFromUrl(obj.src).then(blob => {
        if (blob) saveMediaBlob(obj.id, blob);
      });
    }
    setObjectsRaw(prev => {
      pushHistory(prev);
      const next = [...prev, obj];
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  /** Add multiple objects as one undoable action */
  const addObjects = useCallback((objs: BoardObject[]) => {
    objs.forEach(obj => {
      if ((obj.type === 'image' || obj.type === 'video') && obj.src.startsWith('blob:')) {
        registerMedia(obj.id, obj.src);
        fetchBlobFromUrl(obj.src).then(blob => {
          if (blob) saveMediaBlob(obj.id, blob);
        });
      }
    });
    setObjectsRaw(prev => {
      pushHistory(prev);
      const next = [...prev, ...objs];
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  /**
   * updateObject: used for discrete property changes (inspector inputs, layer ops, etc.)
   * Records an undo entry for every call.
   */
  const updateObject = useCallback((id: string, patch: Partial<BoardObject>) => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      const next = prev.map(o => o.id === id ? { ...o, ...patch } as BoardObject : o);
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  /**
   * updateObjectSilent: used during continuous pointer ops (mid-drag frames).
   * Does NOT push undo history — capture the pre-gesture objects and pass them to commitObjectUpdate() at gesture end.
   */
  const updateObjectSilent = useCallback((id: string, patch: Partial<BoardObject>) => {
    setObjectsSilent(prev =>
      prev.map(o => o.id === id ? { ...o, ...patch } as BoardObject : o)
    );
  }, [setObjectsSilent]);

  /**
   * Apply new x/y/width/height to multiple objects at once — one undoable action.
   * Used for align, distribute, and batch placement.
   */
  const applyPositions = useCallback((patches: { id: string; x: number; y: number; width?: number; height?: number }[]) => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      const patchMap = new Map(patches.map(p => [p.id, p]));
      const next = prev.map(o => {
        const p = patchMap.get(o.id);
        if (!p) return o;
        return { ...o, ...p } as BoardObject;
      });
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);
  const commitObjectUpdate = useCallback((previousObjects: BoardObject[]) => {
    setObjectsRaw(current => {
      if (JSON.stringify(current) === JSON.stringify(previousObjects)) return current;
      setUndoStack(stack => [...stack, { objects: cloneObjects(previousObjects) }].slice(-MAX_HISTORY));
      setRedoStack([]);
      saveToStorage(current);
      return current;
    });
  }, []);

  const deleteObject = useCallback((id: string) => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      const next = prev.filter(o => o.id !== id);
      saveToStorage(next);
      return next;
    });
    setSelectedId(s => s === id ? null : s);
    setSelectedIdsRaw(s => s.filter(i => i !== id));
  }, [pushHistory]);

  const duplicateObject = useCallback((id: string) => {
    setObjectsRaw(prev => {
      const obj = prev.find(o => o.id === id);
      if (!obj) return prev;
      pushHistory(prev);
      const newId = `obj_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const newObj: BoardObject = {
        ...obj,
        id: newId,
        x: obj.x + 24,
        y: obj.y + 24,
        zIndex: Math.max(...prev.map(o => o.zIndex), 0) + 1,
      };
      // Register blob URL for duplicate under its new id
      if ((newObj.type === 'image' || newObj.type === 'video') && newObj.src.startsWith('blob:')) {
        registerMedia(newId, newObj.src);
        fetchBlobFromUrl(newObj.src).then(blob => {
          if (blob) saveMediaBlob(newId, blob);
        });
      }
      const next = [...prev, newObj];
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  const selectObject = useCallback((id: string | null) => {
    setSelectedId(id);
    setSelectedIdsRaw(id ? [id] : []);
  }, []);

  const setSelectedIds = useCallback((ids: string[]) => {
    setSelectedIdsRaw(ids);
    setSelectedId(ids.length === 1 ? ids[0] : null);
  }, []);

  const addToSelection = useCallback((ids: string[]) => {
    setSelectedIdsRaw(prev => {
      const merged = Array.from(new Set([...prev, ...ids]));
      setSelectedId(merged.length === 1 ? merged[0] : null);
      return merged;
    });
  }, []);

  const bringToFront = useCallback((id: string) => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      const maxZ = Math.max(...prev.map(o => o.zIndex), 0);
      const next = prev.map(o => o.id === id ? { ...o, zIndex: maxZ + 1 } as BoardObject : o);
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  const sendToBack = useCallback((id: string) => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      const minZ = Math.min(...prev.map(o => o.zIndex), 0);
      const next = prev.map(o => o.id === id ? { ...o, zIndex: minZ - 1 } as BoardObject : o);
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  const moveForward = useCallback((id: string) => {
    setObjectsRaw(prev => {
      const obj = prev.find(o => o.id === id);
      if (!obj) return prev;
      const above = prev.filter(o => o.id !== id && o.zIndex > obj.zIndex);
      if (above.length === 0) return prev;
      pushHistory(prev);
      const nextAbove = above.reduce((a, b) => a.zIndex < b.zIndex ? a : b);
      const next = prev.map(o =>
        o.id === id ? { ...o, zIndex: nextAbove.zIndex + 1 } as BoardObject : o
      );
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  const moveBackward = useCallback((id: string) => {
    setObjectsRaw(prev => {
      const obj = prev.find(o => o.id === id);
      if (!obj) return prev;
      const below = prev.filter(o => o.id !== id && o.zIndex < obj.zIndex);
      if (below.length === 0) return prev;
      pushHistory(prev);
      const nextBelow = below.reduce((a, b) => a.zIndex > b.zIndex ? a : b);
      const next = prev.map(o =>
        o.id === id ? { ...o, zIndex: nextBelow.zIndex - 1 } as BoardObject : o
      );
      saveToStorage(next);
      return next;
    });
  }, [pushHistory]);

  const undo = useCallback(() => {
    setUndoStack(stack => {
      if (stack.length === 0) return stack;
      const entry = stack[stack.length - 1];
      setObjectsRaw(cur => {
        setRedoStack(r => [...r, { objects: cloneObjects(cur) }]);
        saveToStorage(entry.objects);
        return entry.objects;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack(stack => {
      if (stack.length === 0) return stack;
      const entry = stack[stack.length - 1];
      setObjectsRaw(cur => {
        setUndoStack(u => [...u, { objects: cloneObjects(cur) }]);
        saveToStorage(entry.objects);
        return entry.objects;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const clearBoard = useCallback(() => {
    setObjectsRaw(prev => {
      pushHistory(prev);
      saveToStorage([]);
      return [];
    });
    setSelectedId(null);
    setSelectedIdsRaw([]);
  }, [pushHistory]);

  return (
    <BoardContext.Provider value={{
      objects,
      selectedId,
      selectedIds,
      undoStack,
      redoStack,
      setObjects,
      addObject,
      addObjects,
      updateObject,
      applyPositions,
      updateObjectSilent,
      commitObjectUpdate,
      deleteObject,
      duplicateObject,
      selectObject,
      setSelectedIds,
      addToSelection,
      bringToFront,
      sendToBack,
      moveForward,
      moveBackward,
      undo,
      redo,
      clearBoard,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    }}>
      {children}
    </BoardContext.Provider>
  );
}
