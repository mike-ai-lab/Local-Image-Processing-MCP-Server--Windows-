import { createContext, useContext } from 'react';
import type { BoardObject, HistoryEntry } from '../types';

export interface BoardStore {
  objects: BoardObject[];
  selectedId: string | null;
  selectedIds: string[];          // multi-selection
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  setObjects: (objects: BoardObject[]) => void;
  addObject: (obj: BoardObject) => void;
  /** Add multiple objects as one undoable action (batch upload) */
  addObjects: (objs: BoardObject[]) => void;
  /** Discrete change — records undo entry immediately */
  updateObject: (id: string, patch: Partial<BoardObject>) => void;
  /** Apply new positions/sizes to multiple objects — one undoable action */
  applyPositions: (patches: { id: string; x: number; y: number; width?: number; height?: number }[]) => void;
  /** Continuous gesture frame — no undo entry */
  updateObjectSilent: (id: string, patch: Partial<BoardObject>) => void;
  /** End of a continuous gesture — records the pre-gesture state as one undo entry */
  commitObjectUpdate: (previousObjects: BoardObject[]) => void;
  deleteObject: (id: string) => void;
  duplicateObject: (id: string) => void;
  selectObject: (id: string | null) => void;
  setSelectedIds: (ids: string[]) => void;
  addToSelection: (ids: string[]) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  moveForward: (id: string) => void;
  moveBackward: (id: string) => void;
  undo: () => void;
  redo: () => void;
  clearBoard: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

export const BoardContext = createContext<BoardStore | null>(null);

export function useBoardStore(): BoardStore {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error('useBoardStore must be used inside BoardProvider');
  return ctx;
}
