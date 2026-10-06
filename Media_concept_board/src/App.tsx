import React, { useRef } from 'react';
import type { ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { BoardProvider } from './state/BoardProvider';
import Board from './components/Board/Board';
import Toolbar from './components/Toolbar/Toolbar';
import Inspector from './components/Inspector/Inspector';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';

function AppInner() {
  const transformRef = useRef<ReactZoomPanPinchRef>(null);
  useKeyboardShortcuts();

  return (
    <div style={{
      width: '100vw',
      height: '100vh',
      overflow: 'hidden',
      background: '#111',
      position: 'fixed',
      inset: 0,
    }}>
      {/*
        Single fixed row at top: Toolbar + contextual Inspector bar side by side.
        Centered as a unit. Neither shifts when the other appears/disappears
        because the Toolbar is left-aligned inside and the Inspector bar appends to its right.
      */}
      <div style={topRowStyle}>
        <Toolbar transformRef={transformRef} />
        <Inspector transformRef={transformRef} />
      </div>
      <Board transformRef={transformRef} />
    </div>
  );
}

const topRowStyle: React.CSSProperties = {
  position: 'fixed',
  top: 16,
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 1000,
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  // prevent the row itself from intercepting board clicks
  pointerEvents: 'none',
};

export default function App() {
  return (
    <BoardProvider>
      <AppInner />
    </BoardProvider>
  );
}
