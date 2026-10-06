import React, { useRef, useEffect, useCallback, useState } from 'react';
import type { TextObject, BoardObject } from '../../types';
import { useBoardStore } from '../../state/boardStore';

interface Props {
  obj: TextObject;
  style: React.CSSProperties;
  isEditing: boolean;
  onStartEdit: () => void;
  onEndEdit: () => void;
  vpScale: number;
}

export default function TextItem({ obj, style, isEditing, onStartEdit, onEndEdit }: Props) {
  const { objects, updateObjectSilent, commitObjectUpdate } = useBoardStore();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(obj.text);
  const committedRef = useRef(false);
  const editStartRef = useRef<BoardObject[] | null>(null);
  const objectsRef = useRef(objects);

  useEffect(() => {
    objectsRef.current = objects;
  }, [objects]);

  useEffect(() => {
    if (!isEditing) setDraft(obj.text);
  }, [obj.text, isEditing]);

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      committedRef.current = false;
      editStartRef.current = objectsRef.current.map(item => ({ ...item }));
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [isEditing]);

  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onStartEdit();
  }, [onStartEdit]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setDraft(val);
    updateObjectSilent(obj.id, { text: val });
  }, [obj.id, updateObjectSilent]);

  const commit = useCallback(() => {
    if (committedRef.current) return;
    committedRef.current = true;
    const previous = editStartRef.current;
    editStartRef.current = null;
    if (previous) commitObjectUpdate(previous);
    onEndEdit();
  }, [commitObjectUpdate, onEndEdit]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') commit();
  }, [commit]);

  const handleBlur = useCallback(() => {
    commit();
  }, [commit]);

  const textStyle: React.CSSProperties = {
    ...style,
    fontSize: obj.fontSize,
    fontFamily: obj.fontFamily,
    fontWeight: obj.fontWeight,
    color: obj.color,
    backgroundColor: obj.backgroundColor || 'transparent',
    textAlign: obj.textAlign,
    lineHeight: obj.lineHeight,
    padding: '8px 10px',
    boxSizing: 'border-box',
    borderRadius: 3,
    overflow: 'hidden',
  };

  if (isEditing) {
    return (
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        onMouseDown={e => e.stopPropagation()}
        onClick={e => e.stopPropagation()}
        placeholder="Type here..."
        style={{
          ...textStyle,
          resize: 'none',
          border: '1.5px solid rgba(99,102,241,0.6)',
          outline: 'none',
          background: obj.backgroundColor && obj.backgroundColor !== 'transparent'
            ? obj.backgroundColor
            : 'rgba(0,0,0,0.5)',
          cursor: 'text',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          overflow: 'auto',
        }}
      />
    );
  }

  return (
    <div
      style={{
        ...textStyle,
        cursor: 'grab',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        minHeight: 40,
        border: '1px solid transparent',
      }}
      onDoubleClick={handleDoubleClick}
    >
      {obj.text || <span style={{ opacity: 0.25 }}>Double-click to edit</span>}
    </div>
  );
}
