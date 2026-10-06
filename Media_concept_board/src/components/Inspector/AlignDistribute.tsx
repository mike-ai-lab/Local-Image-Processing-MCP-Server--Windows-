import React, { useState } from 'react';
import { useBoardStore } from '../../state/boardStore';

const ICONS = {
  alignLeft: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="1" y1="1" x2="1" y2="13"/><rect x="3" y="3" width="6" height="3" rx="0.5"/><rect x="3" y="8" width="9" height="3" rx="0.5"/>
    </svg>
  ),
  alignCenterH: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="7" y1="1" x2="7" y2="13"/><rect x="3" y="3" width="8" height="3" rx="0.5"/><rect x="1" y="8" width="12" height="3" rx="0.5"/>
    </svg>
  ),
  alignRight: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="13" y1="1" x2="13" y2="13"/><rect x="5" y="3" width="6" height="3" rx="0.5"/><rect x="2" y="8" width="9" height="3" rx="0.5"/>
    </svg>
  ),
  alignTop: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="1" y1="1" x2="13" y2="1"/><rect x="3" y="3" width="3" height="6" rx="0.5"/><rect x="8" y="3" width="3" height="9" rx="0.5"/>
    </svg>
  ),
  alignCenterV: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="1" y1="7" x2="13" y2="7"/><rect x="3" y="3" width="3" height="8" rx="0.5"/><rect x="8" y="1" width="3" height="12" rx="0.5"/>
    </svg>
  ),
  alignBottom: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="1" y1="13" x2="13" y2="13"/><rect x="3" y="2" width="3" height="9" rx="0.5"/><rect x="8" y="5" width="3" height="6" rx="0.5"/>
    </svg>
  ),
  distributeH: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="1" y1="2" x2="1" y2="12"/><line x1="13" y1="2" x2="13" y2="12"/><rect x="4" y="4" width="6" height="6" rx="0.5"/>
    </svg>
  ),
  distributeV: (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <line x1="2" y1="1" x2="12" y2="1"/><line x1="2" y1="13" x2="12" y2="13"/><rect x="4" y="4" width="6" height="6" rx="0.5"/>
    </svg>
  ),
};

export default function AlignDistribute() {
  const { objects, selectedIds, applyPositions } = useBoardStore();
  const [gap, setGap] = useState(20);

  const targets = objects.filter(o => selectedIds.includes(o.id) && !o.locked);
  const canAlign = targets.length >= 2;

  if (selectedIds.length < 2) return null;

  function align(type: 'left' | 'centerH' | 'right' | 'top' | 'centerV' | 'bottom') {
    if (!canAlign) return;

    // Compute bounding box of all targets
    const minX    = Math.min(...targets.map(t => t.x));
    const maxRight = Math.max(...targets.map(t => t.x + t.width));
    const minY    = Math.min(...targets.map(t => t.y));
    const maxBot  = Math.max(...targets.map(t => t.y + t.height));
    const groupCX = (minX + maxRight) / 2;
    const groupCY = (minY + maxBot) / 2;

    console.group(`[align:${type}]`);
    console.log(`  group bounds: left=${minX.toFixed(0)} right=${maxRight.toFixed(0)} top=${minY.toFixed(0)} bottom=${maxBot.toFixed(0)} centerX=${groupCX.toFixed(0)} centerY=${groupCY.toFixed(0)}`);

    const patches = targets.map(o => {
      let x = o.x, y = o.y;

      switch (type) {
        case 'left':
          // Move each object's LEFT edge to the leftmost object's left edge
          x = minX;
          break;
        case 'centerH':
          // Move each object's center-X to the group's center-X
          x = groupCX - o.width / 2;
          break;
        case 'right':
          // Move each object's RIGHT edge to the rightmost object's right edge
          x = maxRight - o.width;
          break;
        case 'top':
          // Move each object's TOP edge to the topmost object's top edge
          y = minY;
          break;
        case 'centerV':
          // Move each object's center-Y to the group's center-Y
          y = groupCY - o.height / 2;
          break;
        case 'bottom':
          // Move each object's BOTTOM edge to the bottommost object's bottom edge
          y = maxBot - o.height;
          break;
      }

      console.log(`  obj ${o.id.slice(-6)}: (${o.x.toFixed(0)},${o.y.toFixed(0)}) ${o.width.toFixed(0)}×${o.height.toFixed(0)}  →  (${x.toFixed(0)},${y.toFixed(0)})`);
      return { id: o.id, x, y };
    });

    console.groupEnd();
    applyPositions(patches);
  }

  function distribute(axis: 'h' | 'v') {
    if (targets.length < 2) return;

    // Sort by leading edge
    const sorted = [...targets].sort((a, b) =>
      axis === 'h' ? a.x - b.x : a.y - b.y
    );

    console.group(`[distribute:${axis}]  gap=${gap}px  objects=${sorted.length}`);
    sorted.forEach((o, i) => {
      console.log(`  [${i}] id=${o.id.slice(-6)} x=${o.x.toFixed(0)} y=${o.y.toFixed(0)} w=${o.width.toFixed(0)} h=${o.height.toFixed(0)}`);
    });

    // Place starting from the first object's leading edge, stepping by (size + gap)
    const patches = sorted.map((o, i) => {
      let x = o.x, y = o.y;
      if (axis === 'h') {
        // Accumulate x: start at sorted[0].x, each subsequent object = prev.x + prev.width + gap
        let cursor = sorted[0].x;
        for (let j = 0; j < i; j++) {
          cursor += sorted[j].width + gap;
        }
        x = cursor;
      } else {
        let cursor = sorted[0].y;
        for (let j = 0; j < i; j++) {
          cursor += sorted[j].height + gap;
        }
        y = cursor;
      }
      console.log(`  → [${i}] id=${o.id.slice(-6)} new ${axis === 'h' ? 'x' : 'y'}=${axis === 'h' ? x.toFixed(0) : y.toFixed(0)}`);
      return { id: o.id, x, y };
    });

    console.groupEnd();
    applyPositions(patches);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <span style={{ fontSize: 10, color: '#555', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Align ({targets.length})
      </span>

      <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
        <ABtn onClick={() => align('left')}     title="Align Left"               icon={ICONS.alignLeft} />
        <ABtn onClick={() => align('centerH')}  title="Center Horizontally"      icon={ICONS.alignCenterH} />
        <ABtn onClick={() => align('right')}    title="Align Right"              icon={ICONS.alignRight} />
        <ABtn onClick={() => align('top')}      title="Align Top"                icon={ICONS.alignTop} />
        <ABtn onClick={() => align('centerV')}  title="Center Vertically"        icon={ICONS.alignCenterV} />
        <ABtn onClick={() => align('bottom')}   title="Align Bottom"             icon={ICONS.alignBottom} />
      </div>

      {targets.length >= 2 && (
        <>
          <span style={{ fontSize: 10, color: '#555', textTransform: 'uppercase', letterSpacing: '0.08em', marginTop: 2 }}>
            Distribute
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <ABtn onClick={() => distribute('h')} title="Distribute Horizontally (left→right with gap)" icon={ICONS.distributeH} />
            <ABtn onClick={() => distribute('v')} title="Distribute Vertically (top→bottom with gap)"   icon={ICONS.distributeV} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
              <span style={{ fontSize: 10, color: '#555' }}>Gap</span>
              <input
                type="number" min={0} step={1} value={gap}
                onChange={e => setGap(Number(e.target.value))}
                onMouseDown={e => e.stopPropagation()}
                onKeyDown={e => e.stopPropagation()}
                style={{
                  width: 44, background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.1)', borderRadius: 4,
                  color: '#c0c0c0', fontSize: 11, padding: '2px 5px', outline: 'none',
                }}
              />
              <span style={{ fontSize: 10, color: '#444' }}>px</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ABtn({ onClick, title, icon }: { onClick: () => void; title: string; icon: React.ReactNode }) {
  return (
    <button
      onClick={e => { e.stopPropagation(); onClick(); }}
      onPointerDown={e => e.stopPropagation()}
      title={title}
      style={{
        background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 4, color: '#909090', cursor: 'pointer',
        padding: '5px', display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: 'background 0.1s',
      }}
      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.1)'; }}
      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.05)'; }}
    >
      {icon}
    </button>
  );
}
