import React, { useState, useEffect, useCallback } from 'react';
import { useBoardStore } from '../../state/boardStore';
import type { ImageObject, VideoObject } from '../../types';

interface Props {
  obj: ImageObject | VideoObject;
}

export default function MediaDimensions({ obj }: Props) {
  const { updateObject } = useBoardStore();

  // Local string state so the user can type freely without forcing valid numbers on each keystroke
  const [wStr, setWStr] = useState(String(Math.round(obj.width)));
  const [hStr, setHStr] = useState(String(Math.round(obj.height)));

  // Sync when obj changes from outside (undo/redo/moveable)
  useEffect(() => {
    setWStr(String(Math.round(obj.width)));
  }, [obj.width]);
  useEffect(() => {
    setHStr(String(Math.round(obj.height)));
  }, [obj.height]);

  const aspectRatio = obj.width / obj.height;
  const keepRatio = obj.type === 'image' || obj.type === 'video';

  const commitW = useCallback(() => {
    const w = parseFloat(wStr);
    if (!isFinite(w) || w < 1) { setWStr(String(Math.round(obj.width))); return; }
    const clamped = Math.max(20, Math.round(w));
    const h = Math.max(20, Math.round(clamped / aspectRatio));
    updateObject(obj.id, { width: clamped, height: h });
  }, [wStr, obj, aspectRatio, keepRatio, updateObject]);

  const commitH = useCallback(() => {
    const h = parseFloat(hStr);
    if (!isFinite(h) || h < 1) { setHStr(String(Math.round(obj.height))); return; }
    const clamped = Math.max(20, Math.round(h));
    const w = Math.max(20, Math.round(clamped * aspectRatio));
    updateObject(obj.id, { width: w, height: clamped });
  }, [hStr, obj, aspectRatio, keepRatio, updateObject]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Row label="W">
        <input
          type="number" min={20} step={1}
          value={wStr}
          onChange={e => setWStr(e.target.value)}
          onBlur={commitW}
          onKeyDown={e => { if (e.key === 'Enter') commitW(); e.stopPropagation(); }}
          onMouseDown={e => e.stopPropagation()}
          style={inputStyle}
        />
        <span style={unitStyle}>px</span>
      </Row>
      <Row label="H">
        <input
          type="number" min={20} step={1}
          value={hStr}
          onChange={e => setHStr(e.target.value)}
          onBlur={commitH}
          onKeyDown={e => { if (e.key === 'Enter') commitH(); e.stopPropagation(); }}
          onMouseDown={e => e.stopPropagation()}
          style={inputStyle}
        />
        <span style={unitStyle}>px</span>
      </Row>
      {keepRatio && (
        <span style={{ fontSize: 10, color: '#444', marginTop: -2 }}>Aspect ratio locked</span>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, color: '#555', width: 12 }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 3, flex: 1 }}>{children}</div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  flex: 1,
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.1)',
  borderRadius: 4,
  color: '#c0c0c0',
  fontSize: 12,
  padding: '3px 6px',
  outline: 'none',
  minWidth: 0,
};

const unitStyle: React.CSSProperties = {
  fontSize: 10,
  color: '#444',
};
