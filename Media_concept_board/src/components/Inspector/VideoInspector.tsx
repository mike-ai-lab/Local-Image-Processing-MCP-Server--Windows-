import React from 'react';
import { useBoardStore } from '../../state/boardStore';
import type { VideoObject } from '../../types';

export default function VideoInspector({ obj }: { obj: VideoObject }) {
  const { updateObject } = useBoardStore();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Row label="Loop">
        <Toggle value={obj.loop} onChange={v => updateObject(obj.id, { loop: v })} />
      </Row>
      <Row label="Muted">
        <Toggle value={obj.muted} onChange={v => updateObject(obj.id, { muted: v })} />
      </Row>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <span style={{ fontSize: 11, color: '#666' }}>{label}</span>
      {children}
    </div>
  );
}

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!value)}
      style={{
        width: 34, height: 18, borderRadius: 9, border: 'none', cursor: 'pointer',
        background: value ? '#6366f1' : 'rgba(255,255,255,0.12)',
        position: 'relative', transition: 'background 0.15s', padding: 0,
      }}
    >
      <span style={{
        position: 'absolute', top: 2, left: value ? 16 : 2, width: 14, height: 14,
        borderRadius: '50%', background: '#fff', transition: 'left 0.15s',
      }} />
    </button>
  );
}
