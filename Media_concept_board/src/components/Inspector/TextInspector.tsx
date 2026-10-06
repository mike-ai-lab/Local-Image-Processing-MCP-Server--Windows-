import React from 'react';
import { useBoardStore } from '../../state/boardStore';
import type { TextObject } from '../../types';
import { AlignLeft, AlignCenter, AlignRight } from 'lucide-react';

export default function TextInspector({ obj }: { obj: TextObject }) {
  const { updateObject } = useBoardStore();
  const upd = (patch: Partial<TextObject>) => updateObject(obj.id, patch);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      <Row label="Size">
        <input
          type="number" min={8} max={400} value={obj.fontSize}
          onChange={e => upd({ fontSize: Number(e.target.value) })}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          style={inputStyle}
        />
      </Row>

      <Row label="Weight">
        <select
          value={obj.fontWeight}
          onChange={e => upd({ fontWeight: e.target.value as TextObject['fontWeight'] })}
          onMouseDown={e => e.stopPropagation()}
          style={selectStyle}
        >
          <option value="400">Regular</option>
          <option value="500">Medium</option>
          <option value="600">Semibold</option>
          <option value="700">Bold</option>
        </select>
      </Row>

      <Row label="Align">
        <div style={{ display: 'flex', gap: 3 }}>
          {([
            { val: 'left', icon: <AlignLeft size={12} /> },
            { val: 'center', icon: <AlignCenter size={12} /> },
            { val: 'right', icon: <AlignRight size={12} /> },
          ] as const).map(({ val, icon }) => (
            <button
              key={val}
              onClick={() => upd({ textAlign: val })}
              title={val.charAt(0).toUpperCase() + val.slice(1)}
              style={{
                ...alignBtnStyle,
                background: obj.textAlign === val ? 'rgba(99,102,241,0.3)' : 'rgba(255,255,255,0.05)',
                color: obj.textAlign === val ? '#a5b4fc' : '#777',
                border: obj.textAlign === val ? '1px solid rgba(99,102,241,0.35)' : '1px solid transparent',
              }}
            >
              {icon}
            </button>
          ))}
        </div>
      </Row>

      <Row label="Color">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="color" value={obj.color}
            onChange={e => upd({ color: e.target.value })}
            style={colorStyle}
          />
          <span style={{ fontSize: 10, color: '#555', fontFamily: 'monospace' }}>{obj.color}</span>
        </div>
      </Row>

      <Row label="BG">
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <input
            type="color"
            value={obj.backgroundColor && obj.backgroundColor !== 'transparent' ? obj.backgroundColor : '#000000'}
            onChange={e => upd({ backgroundColor: e.target.value })}
            style={colorStyle}
          />
          <button
            onClick={() => upd({ backgroundColor: 'transparent' })}
            style={{
              ...clearBtnStyle,
              opacity: obj.backgroundColor && obj.backgroundColor !== 'transparent' ? 1 : 0.3,
            }}
          >
            Clear
          </button>
        </div>
      </Row>

      <Row label="Leading">
        <input
          type="number" min={1} max={4} step={0.1} value={obj.lineHeight}
          onChange={e => upd({ lineHeight: Number(e.target.value) })}
          onMouseDown={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          style={inputStyle}
        />
      </Row>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
      <span style={{ fontSize: 10, color: '#555', flex: '0 0 48px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</span>
      <div style={{ flex: 1, display: 'flex', justifyContent: 'flex-end' }}>{children}</div>
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid rgba(255,255,255,0.1)',
  borderRadius: 4, color: '#c0c0c0', fontSize: 12, padding: '3px 6px',
  width: 60, outline: 'none',
};
const selectStyle: React.CSSProperties = {
  background: '#1a1a1a', border: '1px solid rgba(255,255,255,0.1)',
  borderRadius: 4, color: '#c0c0c0', fontSize: 12, padding: '3px 5px', outline: 'none',
};
const colorStyle: React.CSSProperties = {
  width: 26, height: 20, borderRadius: 3,
  border: '1px solid rgba(255,255,255,0.12)',
  cursor: 'pointer', padding: 0,
};
const alignBtnStyle: React.CSSProperties = {
  borderRadius: 4, cursor: 'pointer',
  padding: '4px 5px',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  lineHeight: 1,
};
const clearBtnStyle: React.CSSProperties = {
  background: 'none', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 3,
  color: '#777', fontSize: 10, cursor: 'pointer', padding: '2px 5px',
};
