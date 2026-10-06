import React, { useRef, useEffect, useState } from 'react';
import type { ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import {
  Trash2, Copy, ArrowUpToLine, ArrowDownToLine, ArrowUp, ArrowDown,
  Lock, Unlock, Eye, EyeOff,
} from 'lucide-react';
import { useBoardStore } from '../../state/boardStore';
import type { BoardObject, ImageObject, TextObject, VideoObject } from '../../types';
import TextInspector from './TextInspector';
import VideoInspector from './VideoInspector';
import MediaDimensions from './MediaDimensions';
import AlignDistribute from './AlignDistribute';

interface Props {
  transformRef: React.RefObject<ReactZoomPanPinchRef>;
}

export default function Inspector({ transformRef: _ }: Props) {
  const {
    objects, selectedId, selectedIds, updateObject, deleteObject, duplicateObject,
    bringToFront, sendToBack, moveForward, moveBackward,
  } = useBoardStore();

  const barRef = useRef<HTMLDivElement>(null);
  const [panelLeft, setPanelLeft] = useState<number | undefined>(undefined);

  const obj = objects.find(o => o.id === selectedId);
  const isMulti = selectedIds.length > 1;

  useEffect(() => {
    const target = obj || (isMulti ? true : null);
    if (!target || !barRef.current) return;
    const update = () => {
      const rect = barRef.current?.getBoundingClientRect();
      if (rect) setPanelLeft(rect.right - 200);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [obj, isMulti]);

  if (!obj && !isMulti) return null;

  // Multi-selection bar (no single object)
  if (isMulti && !obj) {
    return (
      <>
        <div ref={barRef} style={barStyle}
          onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
          <span style={typeLabelStyle}>{selectedIds.length} objects</span>
        </div>
        <div style={{ ...panelStyle, left: panelLeft ?? undefined, right: panelLeft !== undefined ? undefined : 14 }}
          onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
          <AlignDistribute />
        </div>
      </>
    );
  }

  if (!obj) return null;
  const typeLabel = obj.type.charAt(0).toUpperCase() + obj.type.slice(1);

  return (
    <>
      {/* Contextual action bar — rendered inline in the flex row */}
      <div
        ref={barRef}
        style={barStyle}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
      >
        <span style={typeLabelStyle}>{typeLabel}</span>
        <Div />
        <IBtn
          onClick={() => updateObject(obj.id, { locked: !obj.locked })}
          title={obj.locked ? 'Unlock' : 'Lock'}
          icon={obj.locked ? <Lock size={14} /> : <Unlock size={14} />}
          active={obj.locked}
        />
        <IBtn
          onClick={() => updateObject(obj.id, { hidden: !obj.hidden })}
          title={obj.hidden ? 'Show' : 'Hide'}
          icon={obj.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          active={obj.hidden}
        />
        <Div />
        <IBtn onClick={() => bringToFront(obj.id)} title="Bring to Front" icon={<ArrowUpToLine size={14} />} />
        <IBtn onClick={() => moveForward(obj.id)} title="Move Forward" icon={<ArrowUp size={14} />} />
        <IBtn onClick={() => moveBackward(obj.id)} title="Move Backward" icon={<ArrowDown size={14} />} />
        <IBtn onClick={() => sendToBack(obj.id)} title="Send to Back" icon={<ArrowDownToLine size={14} />} />
        <Div />
        <IBtn onClick={() => duplicateObject(obj.id)} title="Duplicate" icon={<Copy size={14} />} />
        <IBtn onClick={() => deleteObject(obj.id)} title="Delete" icon={<Trash2 size={14} />} danger />
      </div>

      {/* Side panel for type-specific properties — fixed, right-aligned with action bar */}
      <div
        style={{
          ...panelStyle,
          left: panelLeft !== undefined ? panelLeft : undefined,
          right: panelLeft !== undefined ? undefined : 14,
        }}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
      >
        {(obj.type === 'image' || obj.type === 'video') && (
          <MediaDimensions obj={obj as ImageObject | VideoObject} />
        )}
        {obj.type === 'text' && <TextInspector obj={obj as TextObject} />}
        {obj.type === 'video' && (
          <>
            <Separator />
            <VideoInspector obj={obj as VideoObject} />
          </>
        )}
        {isMulti && (
          <>
            <Separator />
            <AlignDistribute />
          </>
        )}
      </div>
    </>
  );
}

function Div() {
  return <div style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.1)', margin: '0 3px', flexShrink: 0 }} />;
}

function Separator() {
  return <div style={{ height: 1, background: 'rgba(255,255,255,0.07)', margin: '8px 0' }} />;
}

function IBtn({ onClick, title, icon, danger, active }: {
  onClick: () => void;
  title: string;
  icon: React.ReactNode;
  danger?: boolean;
  active?: boolean;
}) {
  return (
    <button
      onClick={e => { e.stopPropagation(); onClick(); }}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      title={title}
      style={{
        background: active ? 'rgba(99,102,241,0.2)' : 'none',
        border: active ? '1px solid rgba(99,102,241,0.35)' : '1px solid transparent',
        color: danger ? '#f87171' : active ? '#a5b4fc' : '#909090',
        cursor: 'pointer',
        borderRadius: 5,
        padding: '4px 5px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 1,
        flexShrink: 0,
        transition: 'background 0.1s, color 0.1s',
      }}
      onMouseEnter={e => {
        (e.currentTarget as HTMLElement).style.background =
          danger ? 'rgba(248,113,113,0.12)' : 'rgba(255,255,255,0.08)';
      }}
      onMouseLeave={e => {
        (e.currentTarget as HTMLElement).style.background =
          active ? 'rgba(99,102,241,0.2)' : 'none';
      }}
    >
      {icon}
    </button>
  );
}

// Inline bar — rendered inside the flex row in App.tsx
const barStyle: React.CSSProperties = {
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
  whiteSpace: 'nowrap',
  flexShrink: 0,
  boxSizing: 'border-box',
};

const typeLabelStyle: React.CSSProperties = {
  fontSize: 10,
  color: '#555',
  textTransform: 'uppercase',
  letterSpacing: '0.1em',
  paddingRight: 4,
  userSelect: 'none',
};

const panelStyle: React.CSSProperties = {
  position: 'fixed',
  top: 62,
  width: 200,
  maxHeight: 'calc(100vh - 80px)',
  overflowY: 'auto',
  zIndex: 999,
  background: 'rgba(16,16,16,0.94)',
  backdropFilter: 'blur(12px)',
  border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 9,
  padding: '10px',
  boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
  color: '#b0b0b0',
  fontFamily: 'system-ui, sans-serif',
  fontSize: 12,
  pointerEvents: 'auto',
};
