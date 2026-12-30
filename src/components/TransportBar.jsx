import { useState, useRef, useEffect } from 'react';
import { meterOf, TIME_SIGNATURES } from '../audio/notes.js';

const LogoMark = () => (
  <svg width="22" height="22" viewBox="0 0 22 22">
    <rect x="1" y="1" width="7" height="20" rx="1.5" fill="var(--accent-cyan)" opacity="0.95"/>
    <rect x="10" y="6" width="11" height="15" rx="1.5" fill="var(--accent-cyan)" opacity="0.6"/>
    <rect x="10" y="1" width="11" height="4" rx="1.5" fill="var(--accent-cyan)" opacity="0.25"/>
  </svg>
);

const Icon = ({ d, w = 11, h = 11 }) => (
  <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}><path d={d} fill="currentColor"/></svg>
);

export default function TransportBar({ isPlaying, onPlayToggle, isRecording, bpm, onBpmChange, onProjectOpen, onVersionOpen, onTutorialOpen, onExportOpen, onStemExport, projectName, lastSaved, autoRecording, onAutoRecordToggle, highVis, onHighVisToggle,
  isLooping = true, onLoopToggle, isMetronome = false, onMetronomeToggle, timeSig = '4/4', onTimeSigChange,
  masterVolume = 100, onMasterVolumeChange, getBeat }) {
  const [beat, setBeat] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const bpmDrag   = useRef({ on: false, startY: 0, startBpm: bpm });
  const prevSaved = useRef(null);

  useEffect(() => {
    if (!lastSaved || lastSaved === prevSaved.current) return;
    prevSaved.current = lastSaved;
    setSavedFlash(true);
    const t = setTimeout(() => setSavedFlash(false), 3000);
    return () => clearTimeout(t);
  }, [lastSaved]);

  useEffect(() => {
    setBeat(0);
    if (!isPlaying || !getBeat) return;
    const id = setInterval(() => setBeat(Math.floor(getBeat() * 4) / 4), 40);
    return () => clearInterval(id);
  }, [isPlaying, getBeat]);

  const handleBpmDown = (e) => {
    e.preventDefault();
    const startY = e.touches ? e.touches[0].clientY : e.clientY;
    bpmDrag.current = { on: true, startY, startBpm: bpm };
    const move = (e) => {
      if (!bpmDrag.current.on) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const d = bpmDrag.current.startY - y;
      onBpmChange(Math.max(40, Math.min(240, bpmDrag.current.startBpm + Math.round(d * 0.4))));
    };
    const up = () => {
      bpmDrag.current.on = false;
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('touchmove', move);
      document.removeEventListener('touchend', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.addEventListener('touchmove', move, { passive: false });
    document.addEventListener('touchend', up);
  };

  // bar : beat : sixteenth, counting eighths as beats in 6/8
  const { beats: perBar, click } = meterOf(timeSig);
  const bars  = Math.floor(beat / perBar) + 1;
  const beats = Math.floor((beat % perBar) / click) + 1;
  const sixteenth = Math.floor((beat % click) * 4) + 1;

  return (
    <div className="transport-bar">
      <div className="transport-logo">
        <LogoMark />
        <div>
          <span className="transport-logo-name">VOID</span>
          <span className="transport-logo-sub">STATION v1.0</span>
        </div>
      </div>

      <div className="transport-divider"/>

      <div className="transport-controls">
        <button className="transport-btn" onClick={() => { if (isPlaying) onPlayToggle(); }} title="Stop">
          <Icon d="M1 1h9v9H1z" />
        </button>
        <button className={`transport-btn play-btn ${isPlaying ? 'active' : ''}`} onClick={onPlayToggle} title={isPlaying ? 'Pause' : 'Play'}>
          {isPlaying
            ? <Icon d="M2 1h3v9H2zm4 0h3v9H6z" />
            : <Icon d="M2 1l8 4.5L2 10z" />}
        </button>
        <button className={`transport-btn record-btn ${isRecording ? 'active' : ''}`} onClick={() => { if (!isPlaying) onPlayToggle(); }} title="Record (arm a track with its R button first)">
          <svg width="11" height="11" viewBox="0 0 11 11"><circle cx="5.5" cy="5.5" r="4" fill="currentColor"/></svg>
        </button>
        <button
          className={`transport-btn ${autoRecording ? 'active' : ''}`}
          onClick={onAutoRecordToggle}
          title="Automation Record — records knob/fader moves as automation while playing"
          style={{ fontSize: 'calc(6px * var(--font-scale, 1))', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em', color: autoRecording ? '#ff6bcc' : undefined, border: autoRecording ? '1px solid #ff6bcc' : undefined, background: autoRecording ? 'rgba(255,107,204,0.15)' : undefined }}
        >A·REC</button>
        <button className={`transport-btn ${isLooping ? 'active' : ''}`} onClick={onLoopToggle} title={isLooping ? 'Loop is on: the song repeats' : 'Loop is off: playback stops at the end of the song'} aria-pressed={isLooping} style={{ fontSize: 'calc(14px * var(--font-scale, 1))' }}>↺</button>
        <button className={`transport-btn ${isMetronome ? 'active' : ''}`} onClick={onMetronomeToggle} title="Metronome (not included in exports)" aria-pressed={isMetronome} style={{ fontSize: 'calc(12px * var(--font-scale, 1))' }}>♩</button>
      </div>

      <div className="transport-divider"/>

      <div className="bpm-section">
        <div className="bpm-display">
          <span className="bpm-label">BPM</span>
          <span className="bpm-value" onMouseDown={handleBpmDown} title="Drag to change BPM">{bpm}</span>
        </div>
        <div className="bpm-controls">
          <button className="bpm-btn" onClick={() => onBpmChange(Math.min(240, bpm + 1))}>▲</button>
          <button className="bpm-btn" onClick={() => onBpmChange(Math.max(40, bpm - 1))}>▼</button>
        </div>
      </div>

      <div className="transport-divider"/>

      <div className="time-display">
        {String(bars).padStart(3, '0')}<span style={{ color: 'var(--text-muted)' }}> : </span>{beats}<span style={{ color: 'var(--text-muted)' }}> : {sixteenth}</span>
      </div>

      <div className="transport-divider"/>

      <div style={{ display: 'flex', gap: 4 }}>
        {TIME_SIGNATURES.map(ts => (
          <button key={ts} className="time-sig" onClick={() => onTimeSigChange?.(ts)} aria-pressed={timeSig === ts} title={`${ts} time`}
            style={{ fontSize: 'calc(9px * var(--font-scale, 1))', ...(timeSig === ts ? { color: 'var(--accent-cyan)', borderColor: 'var(--accent-cyan)' } : {}) }}>{ts}</button>
        ))}
      </div>

      <div className="transport-right">
        {/* Auto-save indicator */}
        {lastSaved && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 4,
            fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.12em',
            color: savedFlash ? 'var(--accent-cyan)' : 'var(--text-muted)',
            transition: 'color 0.6s',
          }}>
            <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'currentColor', flexShrink: 0 }} />
            {savedFlash ? 'AUTO-SAVED' : 'AUTO'}
          </div>
        )}

        {/* Stem export */}
        {onStemExport && (
          <button onClick={onStemExport} title="Export each track as a separate WAV stem"
            style={{ height: 26, borderRadius: 3, padding: '0 7px', border: '1px solid var(--border-default)', background: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.1em', transition: 'all 0.1s' }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = '#c8a06e'; e.currentTarget.style.color = '#c8a06e'; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-muted)'; }}>
            ↓ STEMS
          </button>
        )}

        {/* Export */}
        <button
          onClick={onExportOpen}
          title="Bounce to WAV"
          style={{
            height: 26, borderRadius: 3, padding: '0 9px',
            border: '1px solid var(--border-default)', background: 'none',
            color: 'var(--text-muted)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 4,
            fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.12em',
            transition: 'all 0.1s',
          }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--accent-cyan)'; e.currentTarget.style.color = 'var(--accent-cyan)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-muted)'; }}
        >
          ↓ EXPORT
        </button>

        {/* Version History */}
        <button
          onClick={onVersionOpen}
          title="Version History"
          style={{
            width: 26, height: 26, borderRadius: 3,
            border: '1px solid var(--border-default)', background: 'none',
            color: 'var(--text-muted)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 'calc(12px * var(--font-scale, 1))', transition: 'all 0.1s',
          }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--accent-purple)'; e.currentTarget.style.color = 'var(--accent-purple)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-muted)'; }}
        >
          ⌛
        </button>

        {/* Project name + save/load */}
        <button
          onClick={onProjectOpen}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px',
            background: 'var(--bg-element)', border: '1px solid var(--border-default)',
            borderRadius: 3, cursor: 'pointer', transition: 'all 0.1s',
          }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--accent-cyan)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; }}
        >
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(8px * var(--font-scale, 1))', letterSpacing: '0.08em', color: 'var(--text-muted)' }}>PROJECT</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(9px * var(--font-scale, 1))', letterSpacing: '0.06em', color: 'var(--text-bright)', maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {projectName ?? 'Untitled'}
          </span>
        </button>

        <div className="master-vol-section">
          <span className="master-vol-label">MASTER</span>
          <input type="range" min="0" max="100" value={masterVolume} onChange={e => onMasterVolumeChange?.(+e.target.value)}
            aria-label="Master volume" title="Master volume (also applies to the exported WAV)"
            className="master-vol-slider"
            style={{ background: `linear-gradient(to right, var(--accent-cyan) ${masterVolume}%, var(--bg-section) ${masterVolume}%)` }}
          />
        </div>

        <button
          onClick={onHighVisToggle}
          title="Toggle High Visibility Mode"
          style={{
            width: 22, height: 22, borderRadius: '50%',
            border: `1px solid ${highVis ? 'var(--accent-cyan)' : 'var(--border-default)'}`,
            background: highVis ? 'var(--accent-cyan)' : 'none',
            color: highVis ? '#000' : 'var(--text-muted)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 'calc(11px * var(--font-scale, 1))',
            transition: 'all 0.1s', flexShrink: 0,
          }}
          onMouseEnter={e => { if (!highVis) { e.currentTarget.style.borderColor = 'var(--accent-cyan)'; e.currentTarget.style.color = 'var(--accent-cyan)'; } }}
          onMouseLeave={e => { if (!highVis) { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-muted)'; } }}
        >
          ◐
        </button>

        <button
          onClick={onTutorialOpen}
          title="Open Tutorial"
          style={{
            width: 22, height: 22, borderRadius: '50%',
            border: '1px solid var(--border-default)', background: 'none',
            color: 'var(--text-muted)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontFamily: 'var(--font-mono)', fontSize: 'calc(9px * var(--font-scale, 1))', fontWeight: 700,
            letterSpacing: 0, transition: 'all 0.1s', flexShrink: 0,
          }}
          onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--accent-cyan)'; e.currentTarget.style.color = 'var(--accent-cyan)'; }}
          onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border-default)'; e.currentTarget.style.color = 'var(--text-muted)'; }}
        >
          ?
        </button>
      </div>
    </div>
  );
}
