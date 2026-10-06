import React, { useRef, useCallback, useEffect, useState } from 'react';
import { Image, Video, Type, Undo2, Redo2, Trash2, Maximize2, ZoomIn, ZoomOut, ScanSearch } from 'lucide-react';
import type { ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { useBoardStore } from '../../state/boardStore';
import type { ImageObject, VideoObject, TextObject } from '../../types';
import { genId } from '../../utils/id';

interface Props {
  transformRef: React.RefObject<ReactZoomPanPinchRef>;
}

const BOARD_SIZE = 20000;
const BOARD_HALF = BOARD_SIZE / 2;

export default function Toolbar({ transformRef }: Props) {
  const { objects, addObject, addObjects, undo, redo, clearBoard, canUndo, canRedo, selectObject, setSelectedIds } = useBoardStore();
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  useEffect(() => {
    const tf = transformRef.current;
    if (!tf) return;
    setZoomPercent(Math.round(tf.instance.transformState.scale * 100));
    return tf.instance.onChange(ref => {
      setZoomPercent(Math.round(ref.state.scale * 100));
    });
  }, [transformRef]);

  const getDropCenter = useCallback(() => {
    const tf = transformRef.current;
    if (!tf) return { x: BOARD_HALF, y: BOARD_HALF };
    const { positionX: vpX, positionY: vpY, scale } = tf.instance.transformState;
    const el = tf.instance.wrapperComponent;
    if (!el) return { x: BOARD_HALF, y: BOARD_HALF };
    const rect = el.getBoundingClientRect();
    return {
      x: (rect.width / 2 - vpX) / scale,
      y: (rect.height / 2 - vpY) / scale,
    };
  }, [transformRef]);

  const handleImageFiles = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);
    const center = getDropCenter();

    if (fileArr.length === 1) {
      // Single file — add normally, select it
      const file = fileArr[0];
      const src = URL.createObjectURL(file);
      const img = new window.Image();
      img.onload = () => {
        const maxW = 480;
        const ratio = img.naturalWidth / img.naturalHeight;
        const w = Math.min(img.naturalWidth, maxW);
        const h = w / ratio;
        const obj: ImageObject = {
          id: genId(), type: 'image', src, alt: file.name,
          x: center.x - w / 2, y: center.y - h / 2,
          width: w, height: h, rotation: 0, zIndex: Date.now(),
          locked: false, hidden: false, objectFit: 'contain',
        };
        addObject(obj);
        selectObject(obj.id);
      };
      img.src = src;
    } else {
      // Multiple files — load all then place in a grid
      const maxW = 320;
      const gap = 24;
      const cols = Math.ceil(Math.sqrt(fileArr.length));

      let loadedCount = 0;
      const loaded: { file: File; src: string; w: number; h: number }[] = [];

      fileArr.forEach((file, idx) => {
        const src = URL.createObjectURL(file);
        const img = new window.Image();
        img.onload = () => {
          const ratio = img.naturalWidth / img.naturalHeight;
          const w = Math.min(img.naturalWidth, maxW);
          const h = w / ratio;
          loaded[idx] = { file, src, w, h };
          loadedCount++;
          if (loadedCount < fileArr.length) return;

          // All loaded — compute grid layout
          const baseZ = Date.now();
          const objs: ImageObject[] = loaded.map((item, i) => {
            const col = i % cols;
            const row = Math.floor(i / cols);
            // Each column uses the max width of items in that column
            const colWidths = Array.from({ length: cols }, (_, c) =>
              Math.max(...loaded.filter((_, ii) => ii % cols === c).map(it => it.w), maxW)
            );
            const rowHeights = Array.from({ length: Math.ceil(fileArr.length / cols) }, (_, r) =>
              Math.max(...loaded.filter((_, ii) => Math.floor(ii / cols) === r).map(it => it.h), 100)
            );
            const xOffset = colWidths.slice(0, col).reduce((sum, w) => sum + w + gap, 0);
            const yOffset = rowHeights.slice(0, row).reduce((sum, h) => sum + h + gap, 0);
            const totalW = colWidths.reduce((sum, w) => sum + w + gap, -gap);
            const totalH = rowHeights.reduce((sum, h) => sum + h + gap, -gap);
            return {
              id: genId(), type: 'image', src: item.src, alt: item.file.name,
              x: center.x - totalW / 2 + xOffset,
              y: center.y - totalH / 2 + yOffset,
              width: item.w, height: item.h,
              rotation: 0, zIndex: baseZ + i,
              locked: false, hidden: false, objectFit: 'contain',
            };
          });

          addObjects(objs);
          setSelectedIds(objs.map(o => o.id));
        };
        img.src = src;
      });
    }
    e.target.value = '';
  }, [addObject, addObjects, getDropCenter, selectObject, setSelectedIds]);

  const handleVideoFiles = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);
    const center = getDropCenter();
    const gap = 24;
    const cols = Math.ceil(Math.sqrt(fileArr.length));
    const itemW = 480, itemH = 270;
    const totalW = cols * itemW + (cols - 1) * gap;
    const rows = Math.ceil(fileArr.length / cols);
    const totalH = rows * itemH + (rows - 1) * gap;
    const baseZ = Date.now();

    const objs: VideoObject[] = fileArr.map((file, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      return {
        id: genId(), type: 'video', src: URL.createObjectURL(file),
        x: center.x - totalW / 2 + col * (itemW + gap),
        y: center.y - totalH / 2 + row * (itemH + gap),
        width: itemW, height: itemH, rotation: 0, zIndex: baseZ + i,
        locked: false, hidden: false, loop: false, muted: true, autoplay: false,
      };
    });

    if (objs.length === 1) {
      addObject(objs[0]);
      selectObject(objs[0].id);
    } else {
      addObjects(objs);
      setSelectedIds(objs.map(o => o.id));
    }
    e.target.value = '';
  }, [addObject, addObjects, getDropCenter, selectObject, setSelectedIds]);

  const handleAddText = useCallback(() => {
    const center = getDropCenter();
    const obj: TextObject = {
      id: genId(), type: 'text', text: '',
      x: center.x - 160, y: center.y - 30,
      width: 320, height: 60, rotation: 0, zIndex: Date.now(),
      locked: false, hidden: false,
      fontSize: 18, fontFamily: 'system-ui, sans-serif',
      fontWeight: '400', color: '#e8e8e8',
      backgroundColor: 'transparent', textAlign: 'left', lineHeight: 1.5,
    };
    addObject(obj);
    selectObject(obj.id);
  }, [addObject, getDropCenter, selectObject]);

  const resetViewport = useCallback(() => {
    transformRef.current?.centerView(1, 180);
  }, [transformRef]);

  const zoomToFit = useCallback(() => {
    const tf = transformRef.current;
    const wrapper = tf?.instance.wrapperComponent;
    const visible = objects.filter(obj => !obj.hidden);
    if (!tf || !wrapper || visible.length === 0) {
      resetViewport();
      return;
    }

    const rect = wrapper.getBoundingClientRect();
    const padding = 80;
    const maxWidth = Math.max(1, rect.width - padding * 2);
    const maxHeight = Math.max(1, rect.height - padding * 2);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    visible.forEach(obj => {
      const angle = (obj.rotation * Math.PI) / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const cx = obj.x + obj.width / 2;
      const cy = obj.y + obj.height / 2;
      const corners = [
        [-obj.width / 2, -obj.height / 2],
        [ obj.width / 2, -obj.height / 2],
        [-obj.width / 2,  obj.height / 2],
        [ obj.width / 2,  obj.height / 2],
      ];

      corners.forEach(([dx, dy]) => {
        const x = cx + dx * cos - dy * sin;
        const y = cy + dx * sin + dy * cos;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      });
    });

    const boundsWidth = Math.max(1, maxX - minX);
    const boundsHeight = Math.max(1, maxY - minY);
    const scale = Math.min(4, Math.max(0.1, Math.min(maxWidth / boundsWidth, maxHeight / boundsHeight)));
    const x = (rect.width - boundsWidth * scale) / 2 - minX * scale;
    const y = (rect.height - boundsHeight * scale) / 2 - minY * scale;

    tf.setTransform(x, y, scale, 220);
  }, [objects, resetViewport, transformRef]);

  const handleClear = useCallback(() => {
    if (window.confirm('Clear the board? This cannot be undone.')) clearBoard();
  }, [clearBoard]);

  return (
    <div
      style={toolbarStyle}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
    >
      <input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={handleImageFiles} />
      <input ref={videoInputRef} type="file" accept="video/*" multiple hidden onChange={handleVideoFiles} />

      <div style={groupStyle}>
        <ToolBtn onClick={() => imageInputRef.current?.click()} title="Add Image" icon={<Image size={15} />} label="Image" />
        <ToolBtn onClick={() => videoInputRef.current?.click()} title="Add Video" icon={<Video size={15} />} label="Video" />
        <ToolBtn onClick={handleAddText} title="Add Text" icon={<Type size={15} />} label="Text" />
      </div>

      <Divider />

      <div style={groupStyle}>
        <ToolBtn onClick={undo} title="Undo (Ctrl+Z)" icon={<Undo2 size={15} />} disabled={!canUndo} />
        <ToolBtn onClick={redo} title="Redo (Ctrl+Y)" icon={<Redo2 size={15} />} disabled={!canRedo} />
      </div>

      <Divider />

      <div style={groupStyle}>
        <ToolBtn onClick={() => transformRef.current?.zoomOut(0.2, 120)} title="Zoom Out" icon={<ZoomOut size={15} />} />
        <span style={zoomStyle} title="Current viewport zoom">{zoomPercent}%</span>
        <ToolBtn onClick={() => transformRef.current?.zoomIn(0.2, 120)} title="Zoom In" icon={<ZoomIn size={15} />} />
        <ToolBtn onClick={zoomToFit} title="Zoom to Fit" icon={<ScanSearch size={15} />} />
        <ToolBtn onClick={resetViewport} title="Reset Viewport" icon={<Maximize2 size={15} />} />
      </div>

      <Divider />

      <ToolBtn onClick={handleClear} title="Clear Board" icon={<Trash2 size={15} />} danger />
    </div>
  );
}

function Divider() {
  return <div style={dividerStyle} />;
}

function ToolBtn({
  onClick, title, icon, label, disabled, danger,
}: {
  onClick: () => void;
  title: string;
  icon: React.ReactNode;
  label?: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      disabled={disabled}
      style={{
        display: 'flex', alignItems: 'center', gap: 5,
        background: 'none', border: 'none',
        color: disabled ? '#3a3a3a' : danger ? '#f87171' : '#b0b0b0',
        cursor: disabled ? 'not-allowed' : 'pointer',
        padding: '5px 7px', borderRadius: 5,
        fontSize: 12, fontFamily: 'system-ui, sans-serif',
        transition: 'background 0.12s, color 0.12s',
        whiteSpace: 'nowrap',
      }}
      onMouseEnter={e => {
        if (!disabled) e.currentTarget.style.background = 'rgba(255,255,255,0.07)';
      }}
      onMouseLeave={e => {
        e.currentTarget.style.background = 'none';
      }}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}

const toolbarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  height: 36,
  background: 'rgba(18,18,18,0.94)',
  backdropFilter: 'blur(12px)',
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 10,
  padding: '0 8px',
  boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
  fontFamily: 'system-ui, sans-serif',
  pointerEvents: 'auto',
  boxSizing: 'border-box',
  flexShrink: 0,
};

const groupStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 1,
};

const dividerStyle: React.CSSProperties = {
  width: 1, height: 20,
  background: 'rgba(255,255,255,0.1)',
  margin: '0 4px',
};

const zoomStyle: React.CSSProperties = {
  minWidth: 42,
  textAlign: 'center',
  color: '#8f8f8f',
  fontSize: 11,
  fontVariantNumeric: 'tabular-nums',
  userSelect: 'none',
};
