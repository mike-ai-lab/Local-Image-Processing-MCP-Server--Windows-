import React, { useRef, useCallback, useState, useEffect } from 'react';
import { flushSync } from 'react-dom';
import Moveable from 'react-moveable';
import type { BoardObject, ImageObject, VideoObject, TextObject } from '../../types';
import { useBoardStore } from '../../state/boardStore';
import VideoItem from '../Media/VideoItem';
import TextItem from '../Media/TextItem';

interface Props {
  obj: BoardObject;
  vpScale: number;
  isEditing: boolean;
  onStartEdit: () => void;
  onEndEdit: () => void;
}

export default function BoardItem({ obj, vpScale, isEditing, onStartEdit, onEndEdit }: Props) {
  const {
    objects,
    selectedId,
    selectedIds,
    selectObject,
    setSelectedIds,
    updateObjectSilent,
    commitObjectUpdate,
  } = useBoardStore();

  const isSelected = selectedId === obj.id;
  const isInMultiSelect = selectedIds.includes(obj.id) && selectedIds.length > 1;
  const targetRef = useRef<HTMLDivElement>(null);
  const moveableRef = useRef<Moveable>(null);
  const [moveableReady, setMoveableReady] = useState(false);
  const gestureStartRef = useRef<BoardObject[] | null>(null);

  useEffect(() => {
    if (isSelected) {
      const raf = requestAnimationFrame(() => setMoveableReady(true));
      return () => cancelAnimationFrame(raf);
    }
    setMoveableReady(false);
    gestureStartRef.current = null;
  }, [isSelected]);

  useEffect(() => {
    moveableRef.current?.updateRect();
  }, [obj.x, obj.y, obj.width, obj.height, obj.rotation, vpScale]);

  const beginGesture = useCallback(() => {
    gestureStartRef.current = objects.map(item => ({ ...item }));
  }, [objects]);

  const endGesture = useCallback(() => {
    const previous = gestureStartRef.current;
    gestureStartRef.current = null;
    if (previous) commitObjectUpdate(previous);
  }, [commitObjectUpdate]);

  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+click: toggle this object in multi-selection
      const next = selectedIds.includes(obj.id)
        ? selectedIds.filter(id => id !== obj.id)
        : [...selectedIds, obj.id];
      setSelectedIds(next);
    } else {
      if (!isSelected) selectObject(obj.id);
    }
  }, [isSelected, selectObject, obj.id, selectedIds, setSelectedIds]);

  if (obj.hidden) return null;

  const style: React.CSSProperties = {
    position: 'absolute',
    left: 0,
    top: 0,
    width: obj.width,
    height: obj.height,
    transform: `translate(${obj.x}px, ${obj.y}px) rotate(${obj.rotation}deg)`,
    transformOrigin: 'center center',
    zIndex: obj.zIndex,
    cursor: obj.locked ? 'default' : 'grab',
    userSelect: 'none',
    outline: 'none',
    boxSizing: 'border-box',
  };

  return (
    <>
      <div
        ref={targetRef}
        style={{
          ...style,
          outline: isInMultiSelect && !isSelected ? '1.5px solid rgba(99,102,241,0.55)' : undefined,
        }}
        onClick={handleClick}
        data-board-item={obj.id}
        className="board-item"
      >
        <ItemContent
          obj={obj}
          isEditing={isEditing}
          onStartEdit={onStartEdit}
          onEndEdit={onEndEdit}
          vpScale={vpScale}
        />
      </div>

      {isSelected && !obj.locked && moveableReady && targetRef.current && (
        <Moveable
          ref={moveableRef}
          target={targetRef.current}
          container={null}
          origin={false}
          flushSync={flushSync}

          draggable={!isEditing}
          onDragStart={({ set }) => {
            beginGesture();
            set([obj.x, obj.y]);
          }}
          onDrag={({ beforeTranslate, target }) => {
            target.style.transform =
              `translate(${beforeTranslate[0]}px, ${beforeTranslate[1]}px) rotate(${obj.rotation}deg)`;
            updateObjectSilent(obj.id, {
              x: beforeTranslate[0],
              y: beforeTranslate[1],
            });
          }}
          onDragEnd={endGesture}

          resizable={!isEditing}
          keepRatio={obj.type === 'image' || obj.type === 'video'}
          renderDirections={['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se']}
          onResizeStart={({ set, setOrigin, dragStart }) => {
            beginGesture();
            setOrigin(['%', '%']);
            if (dragStart) dragStart.set([obj.x, obj.y]);
            set([obj.width, obj.height]);
          }}
          onResize={({ width, height, drag, target }) => {
            const x = drag.beforeTranslate[0];
            const y = drag.beforeTranslate[1];
            target.style.width = `${width}px`;
            target.style.height = `${height}px`;
            target.style.transform =
              `translate(${x}px, ${y}px) rotate(${obj.rotation}deg)`;
            updateObjectSilent(obj.id, {
              width: Math.max(20, width),
              height: Math.max(20, height),
              x,
              y,
            });
          }}
          onResizeEnd={endGesture}

          rotatable={!isEditing}
          rotationPosition="top"
          onRotateStart={({ set }) => {
            beginGesture();
            set(obj.rotation);
          }}
          onRotate={({ beforeRotate, target }) => {
            target.style.transform =
              `translate(${obj.x}px, ${obj.y}px) rotate(${beforeRotate}deg)`;
            updateObjectSilent(obj.id, { rotation: beforeRotate });
          }}
          onRotateEnd={endGesture}

          snappable
          snapThreshold={5}
          isDisplaySnapDigit={false}
          zoom={1 / Math.max(vpScale, 0.01)}
          throttleDrag={0}
          throttleResize={0}
          throttleRotate={0}
        />
      )}
    </>
  );
}

function ItemContent({
  obj, isEditing, onStartEdit, onEndEdit, vpScale,
}: {
  obj: BoardObject;
  isEditing: boolean;
  onStartEdit: () => void;
  onEndEdit: () => void;
  vpScale: number;
}) {
  const baseStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'block',
    pointerEvents: 'auto',
  };

  if (obj.type === 'image') return <ImageContent obj={obj as ImageObject} style={baseStyle} />;
  if (obj.type === 'video') return <VideoItem obj={obj as VideoObject} style={baseStyle} />;
  if (obj.type === 'text') {
    return (
      <TextItem
        obj={obj as TextObject}
        style={baseStyle}
        isEditing={isEditing}
        onStartEdit={onStartEdit}
        onEndEdit={onEndEdit}
        vpScale={vpScale}
      />
    );
  }
  return null;
}

function ImageContent({ obj, style }: { obj: ImageObject; style: React.CSSProperties }) {
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setErrored(false);
  }, [obj.src]);

  if (errored) {
    return (
      <div style={{
        ...style,
        background: '#1e1e1e',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: '#555',
        fontSize: 13,
        borderRadius: 4,
        border: '1px dashed #333',
      }}>
        Image unavailable
      </div>
    );
  }

  return (
    <img
      src={obj.src}
      alt={obj.alt}
      draggable={false}
      onError={() => setErrored(true)}
      style={{
        ...style,
        objectFit: obj.objectFit,
        borderRadius: 4,
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
}
