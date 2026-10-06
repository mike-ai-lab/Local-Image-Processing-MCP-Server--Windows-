import React, { useRef, useState, useCallback, useEffect } from 'react';
import type { VideoObject } from '../../types';
import { useBoardStore } from '../../state/boardStore';

interface Props {
  obj: VideoObject;
  style: React.CSSProperties;
}

export default function VideoItem({ obj, style }: Props) {
  const { selectedId, updateObject } = useBoardStore();
  const isSelected = selectedId === obj.id;
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [errored, setErrored] = useState(false);
  const [showControls, setShowControls] = useState(false);

  // Keep video element in sync with obj state (source of truth = obj)
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.muted !== obj.muted) v.muted = obj.muted;
  }, [obj.muted]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.loop !== obj.loop) v.loop = obj.loop;
  }, [obj.loop]);

  // Reset error on src change (undo restore)
  useEffect(() => { setErrored(false); }, [obj.src]);

  const togglePlay = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) { v.play().catch(() => {}); } else { v.pause(); }
  }, []);

  const toggleMute = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !obj.muted;
    updateObject(obj.id, { muted: next });
  }, [obj.id, obj.muted, updateObject]);

  const toggleLoop = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    updateObject(obj.id, { loop: !obj.loop });
  }, [obj.id, obj.loop, updateObject]);

  const handleScrub = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    const v = videoRef.current;
    if (!v || !duration) return;
    const val = parseFloat(e.target.value);
    v.currentTime = val * duration;
    setProgress(val);
  }, [duration]);

  const fmt = (s: number) => {
    if (!isFinite(s)) return '0:00';
    const m = Math.floor(s / 60);
    const ss = Math.floor(s % 60);
    return `${m}:${ss.toString().padStart(2, '0')}`;
  };

  if (errored) {
    return (
      <div style={{ ...style, background: '#1a1a1a', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#555', fontSize: 13, borderRadius: 4, border: '1px dashed #333' }}>
        Video unavailable
      </div>
    );
  }

  return (
    <div
      style={{ ...style, position: 'relative', background: '#000', borderRadius: 4, overflow: 'hidden' }}
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => setShowControls(false)}
    >
      <video
        ref={videoRef}
        src={obj.src}
        poster={obj.poster}
        loop={obj.loop}
        muted={obj.muted}
        playsInline
        draggable={false}
        onError={() => setErrored(true)}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (!v || !v.duration) return;
          setProgress(v.currentTime / v.duration);
        }}
        onLoadedMetadata={() => {
          const v = videoRef.current;
          if (v) setDuration(v.duration);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', pointerEvents: 'none' }}
      />
      {(isSelected || showControls) && (
        <div
          style={{
            position: 'absolute', bottom: 0, left: 0, right: 0,
            background: 'linear-gradient(transparent, rgba(0,0,0,0.85))',
            padding: '18px 8px 7px',
            display: 'flex', flexDirection: 'column', gap: 4,
          }}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <input
            type="range" min={0} max={1} step={0.001}
            value={progress}
            onChange={handleScrub}
            onMouseDown={e => e.stopPropagation()}
            style={{ width: '100%', height: 3, cursor: 'pointer', accentColor: '#fff', margin: 0 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <VBtn onClick={togglePlay} title={playing ? 'Pause' : 'Play'}>
              {playing ? (
                <svg width="11" height="12" viewBox="0 0 11 12" fill="currentColor"><rect x="0" y="0" width="4" height="12"/><rect x="7" y="0" width="4" height="12"/></svg>
              ) : (
                <svg width="11" height="12" viewBox="0 0 11 12" fill="currentColor"><polygon points="0,0 11,6 0,12"/></svg>
              )}
            </VBtn>
            <VBtn onClick={toggleMute} title={obj.muted ? 'Unmute' : 'Mute'}>
              {obj.muted ? (
                <svg width="13" height="12" viewBox="0 0 13 12" fill="currentColor"><polygon points="0,3 4,3 8,0 8,12 4,9 0,9"/><line x1="10" y1="3" x2="13" y2="9" stroke="currentColor" strokeWidth="1.5"/><line x1="13" y1="3" x2="10" y2="9" stroke="currentColor" strokeWidth="1.5"/></svg>
              ) : (
                <svg width="13" height="12" viewBox="0 0 13 12" fill="currentColor"><polygon points="0,3 4,3 8,0 8,12 4,9 0,9"/><path d="M10,2 Q13,6 10,10" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
              )}
            </VBtn>
            <VBtn onClick={toggleLoop} title={obj.loop ? 'Loop on' : 'Loop off'} dim={!obj.loop}>
              <svg width="13" height="12" viewBox="0 0 13 12" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M1,8 Q1,11 4,11 L9,11 Q12,11 12,8 L12,4 Q12,1 9,1 L4,1 Q1,1 1,4"/><polyline points="4,6 1,8 4,10"/></svg>
            </VBtn>
            <span style={{ color: '#aaa', fontSize: 10, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' }}>
              {fmt(progress * duration)}&nbsp;/&nbsp;{fmt(duration)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function VBtn({ onClick, title, children, dim }: {
  onClick: (e: React.MouseEvent) => void;
  title: string;
  children: React.ReactNode;
  dim?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      style={{
        background: 'none', border: 'none', color: '#fff', cursor: 'pointer',
        padding: '2px 3px', lineHeight: 1, display: 'flex', alignItems: 'center',
        opacity: dim ? 0.4 : 1,
      }}
    >
      {children}
    </button>
  );
}
