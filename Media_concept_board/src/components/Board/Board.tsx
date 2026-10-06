import React, { useRef, useCallback, useState, useEffect } from 'react';
import { TransformWrapper, TransformComponent, ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { useBoardStore } from '../../state/boardStore';
import BoardItem from './BoardItem';
import type { ImageObject, VideoObject } from '../../types';
import { getAABB, aabbIntersects } from '../../types/board';
import { genId } from '../../utils/id';

interface Props {
  transformRef: React.RefObject<ReactZoomPanPinchRef>;
}

const BOARD_SIZE = 20000;
const BOARD_HALF = BOARD_SIZE / 2;
const GRID_STEP = 28;
const MARQUEE_MIN_DRAG = 6; // px in screen space before marquee activates

interface Marquee {
  startX: number; startY: number;
  curX: number; curY: number;
}

export default function Board({ transformRef }: Props) {
  const { objects, selectObject, addObject, addToSelection, setSelectedIds } = useBoardStore();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ x: 0, y: 0, scale: 1 });
  const isPanning = useRef(false);
  const [showGrid, setShowGrid] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const centeredRef = useRef(false);

  // Marquee state (board coordinates)
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const marqueeStartScreen = useRef<{ x: number; y: number } | null>(null);
  const marqueeActive = useRef(false); // true once drag exceeds threshold
  const isCtrlDrag = useRef(false);

  const centerViewport = useCallback(() => {
    const tf = transformRef.current;
    if (!tf) return;
    isPanning.current = true;
    tf.centerView(1, 0);
    setTimeout(() => { isPanning.current = false; }, 200);
  }, [transformRef]);

  useEffect(() => {
    if (centeredRef.current) return;
    const id = window.setTimeout(() => {
      if (!transformRef.current || !containerRef.current) return;
      centerViewport();
      centeredRef.current = true;
    }, 50);
    return () => window.clearTimeout(id);
  }, [centerViewport, transformRef]);

  // Screen → board coordinate conversion
  const screenToBoard = useCallback((screenX: number, screenY: number) => {
    const tf = transformRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!tf || !rect) return { x: 0, y: 0 };
    const { positionX: vpX, positionY: vpY, scale } = tf.instance.transformState;
    return {
      x: (screenX - rect.left - vpX) / scale,
      y: (screenY - rect.top - vpY) / scale,
    };
  }, [transformRef]);

  // ── Marquee pointer handling on the container level ──────────────────────
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    // Ctrl held — intercept to start potential marquee
    const target = e.target as HTMLElement;
    if (target.closest('.board-item') || target.closest('.moveable-control-box')) return;

    e.preventDefault();
    e.stopPropagation();
    isCtrlDrag.current = true;
    marqueeActive.current = false;
    marqueeStartScreen.current = { x: e.clientX, y: e.clientY };
    containerRef.current?.setPointerCapture(e.pointerId);
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!isCtrlDrag.current || !marqueeStartScreen.current) return;
    const dx = e.clientX - marqueeStartScreen.current.x;
    const dy = e.clientY - marqueeStartScreen.current.y;

    if (!marqueeActive.current) {
      if (Math.sqrt(dx * dx + dy * dy) < MARQUEE_MIN_DRAG) return;
      marqueeActive.current = true;
    }

    const start = screenToBoard(marqueeStartScreen.current.x, marqueeStartScreen.current.y);
    const cur = screenToBoard(e.clientX, e.clientY);
    setMarquee({ startX: start.x, startY: start.y, curX: cur.x, curY: cur.y });
  }, [screenToBoard]);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!isCtrlDrag.current) return;
    isCtrlDrag.current = false;

    if (marqueeActive.current && marquee) {
      // Compute marquee rect in board coords
      const selRect = {
        left: Math.min(marquee.startX, marquee.curX),
        top: Math.min(marquee.startY, marquee.curY),
        right: Math.max(marquee.startX, marquee.curX),
        bottom: Math.max(marquee.startY, marquee.curY),
      };
      // Select intersecting visible unlocked objects
      const hits = objects
        .filter(o => !o.hidden && !o.locked)
        .filter(o => aabbIntersects(getAABB(o), selRect))
        .map(o => o.id);
      if (hits.length > 0) addToSelection(hits);
    }

    marqueeActive.current = false;
    marqueeStartScreen.current = null;
    setMarquee(null);
  }, [marquee, objects, addToSelection]);

  const handleViewportClick = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.board-item')) return;
    if ((e.target as HTMLElement).closest('.moveable-control-box')) return;
    if (e.ctrlKey || e.metaKey) return; // ctrl+click on blank = don't deselect
    selectObject(null);
    setSelectedIds([]);
    setEditingId(null);
  }, [selectObject, setSelectedIds]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const tf = transformRef.current;
    if (!tf) return;
    const { positionX: vpX, positionY: vpY, scale } = tf.instance.transformState;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const boardX = (e.clientX - rect.left - vpX) / scale;
    const boardY = (e.clientY - rect.top - vpY) / scale;

    Array.from(e.dataTransfer.files).forEach((file, i) => {
      if (file.type.startsWith('image/')) {
        const src = URL.createObjectURL(file);
        const img = new window.Image();
        img.onload = () => {
          const maxW = 480;
          const ratio = img.naturalWidth / img.naturalHeight;
          const w = Math.min(img.naturalWidth, maxW);
          const h = w / ratio;
          const obj: ImageObject = {
            id: genId(), type: 'image', src, alt: file.name,
            x: boardX + i * 20 - w / 2, y: boardY + i * 20 - h / 2,
            width: w, height: h, rotation: 0, zIndex: Date.now() + i,
            locked: false, hidden: false, objectFit: 'contain',
          };
          addObject(obj);
        };
        img.src = src;
      } else if (file.type.startsWith('video/')) {
        const src = URL.createObjectURL(file);
        const obj: VideoObject = {
          id: genId(), type: 'video', src,
          x: boardX + i * 20 - 240, y: boardY + i * 20 - 135,
          width: 480, height: 270, rotation: 0, zIndex: Date.now() + i,
          locked: false, hidden: false, loop: false, muted: true, autoplay: false,
        };
        addObject(obj);
      }
    });
  }, [addObject, transformRef]);

  const sortedObjects = [...objects].sort((a, b) => a.zIndex - b.zIndex);
  const gridSpacing = Math.max(8, GRID_STEP * viewport.scale);
  const gridX = ((viewport.x % gridSpacing) + gridSpacing) % gridSpacing;
  const gridY = ((viewport.y % gridSpacing) + gridSpacing) % gridSpacing;

  // Marquee in screen coordinates for rendering
  const marqueeScreenRect = marquee && marqueeActive.current && (() => {
    const tf = transformRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!tf || !rect) return null;
    const { positionX: vpX, positionY: vpY, scale } = tf.instance.transformState;
    const toScreen = (bx: number, by: number) => ({
      sx: bx * scale + vpX + rect.left,
      sy: by * scale + vpY + rect.top,
    });
    const a = toScreen(marquee.startX, marquee.startY);
    const b = toScreen(marquee.curX, marquee.curY);
    return {
      left: Math.min(a.sx, b.sx) - rect.left,
      top: Math.min(a.sy, b.sy) - rect.top,
      width: Math.abs(a.sx - b.sx),
      height: Math.abs(a.sy - b.sy),
    };
  })();

  return (
    <div
      ref={containerRef}
      style={{ width: '100%', height: '100%', overflow: 'hidden', position: 'relative', flex: 1, background: '#111' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDrop={handleDrop}
      onDragOver={e => e.preventDefault()}
    >
      {/* Dot grid */}
      <div aria-hidden style={{
        position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none',
        backgroundImage: showGrid ? 'radial-gradient(circle, #2a2a2a 1px, transparent 1.5px)' : 'none',
        backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
        backgroundPosition: `${gridX}px ${gridY}px`,
      }} />

      {/* Marquee rectangle */}
      {marqueeScreenRect && (
        <div style={{
          position: 'absolute', zIndex: 9999, pointerEvents: 'none',
          left: marqueeScreenRect.left, top: marqueeScreenRect.top,
          width: marqueeScreenRect.width, height: marqueeScreenRect.height,
          border: '1.5px solid rgba(99,102,241,0.8)',
          background: 'rgba(99,102,241,0.08)',
          borderRadius: 2,
        }} />
      )}

      {/* Grid toggle */}
      <button onClick={() => setShowGrid(g => !g)} title={showGrid ? 'Hide grid' : 'Show grid'}
        style={{
          position: 'absolute', bottom: 16, left: 16, zIndex: 20,
          background: 'rgba(18,18,18,0.88)', border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: 6, color: showGrid ? '#888' : '#444',
          padding: '5px 9px', cursor: 'pointer', fontSize: 11,
          fontFamily: 'system-ui, sans-serif', backdropFilter: 'blur(8px)',
          display: 'flex', alignItems: 'center', gap: 5, transition: 'color 0.12s',
        }}
        onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1">
          <line x1="4" y1="0" x2="4" y2="12"/><line x1="8" y1="0" x2="8" y2="12"/>
          <line x1="0" y1="4" x2="12" y2="4"/><line x1="0" y1="8" x2="12" y2="8"/>
        </svg>
        Grid
      </button>

      {objects.length === 0 && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', userSelect: 'none' }}>
          <span style={{ color: '#3a3a3a', fontSize: 15, letterSpacing: '0.03em', fontFamily: 'system-ui, sans-serif' }}>
            Drop images, videos, or text here to build your concept board.
          </span>
        </div>
      )}

      <TransformWrapper
        ref={transformRef}
        initialScale={1} minScale={0.1} maxScale={4}
        limitToBounds={false} centerOnInit={false}
        panning={{
          excluded: ['board-item', 'moveable-control-box', 'moveable-control'],
          velocityDisabled: true,
          disabled: isCtrlDrag.current, // disable pan while marquee-dragging
        }}
        onTransformed={(_, state) => setViewport({ x: state.positionX, y: state.positionY, scale: state.scale })}
        onPanningStart={() => { isPanning.current = true; }}
        onPanningStop={() => { isPanning.current = false; }}
        wheel={{ step: 0.08 }} doubleClick={{ disabled: true }} pinch={{ step: 5 }}
      >
        <TransformComponent
          wrapperStyle={{ width: '100%', height: '100%' }}
          contentStyle={{ width: BOARD_SIZE, height: BOARD_SIZE, position: 'relative' }}
        >
          <div style={{ position: 'absolute', inset: 0, zIndex: 0 }} onClick={handleViewportClick} />
          {sortedObjects.map(obj => (
            <BoardItem
              key={obj.id}
              obj={obj}
              vpScale={viewport.scale}
              isEditing={editingId === obj.id}
              onStartEdit={() => setEditingId(obj.id)}
              onEndEdit={() => setEditingId(null)}
            />
          ))}
        </TransformComponent>
      </TransformWrapper>
    </div>
  );
}

export { BOARD_SIZE, BOARD_HALF };
