import { useEffect } from 'react';
import { useBoardStore } from '../state/boardStore';

export function useKeyboardShortcuts() {
  const store = useBoardStore();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement)?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select'
        || (document.activeElement as HTMLElement)?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        if (isTyping) return;
        e.preventDefault();
        store.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        if (isTyping) return;
        e.preventDefault();
        store.redo();
        return;
      }

      if (isTyping) return;

      if (e.key === 'Escape') {
        store.selectObject(null);
        store.setSelectedIds([]);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Delete all selected objects (multi or single)
        const ids = store.selectedIds.length > 0 ? store.selectedIds : (store.selectedId ? [store.selectedId] : []);
        if (ids.length === 0) return;
        e.preventDefault();
        ids.forEach(id => store.deleteObject(id));
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [store]);
}
