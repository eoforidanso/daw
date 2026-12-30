import { useState, useRef, useCallback, useLayoutEffect, useMemo } from 'react';

// ── Constants ─────────────────────────────────────────────────────
const PX_PER_BEAT = 80;
const NOTE_H      = 12;       // px per semitone row
const LOW_KEY     = 21;       // A0 and C8: the ends of a full piano
const HIGH_KEY    = 108;
const RULER_H     = 20;       // .pr-ruler
const PIANO_W     = 56;
const DEFAULT_DUR = 0.5;      // beats
const RESIZE_ZONE = 8;        // px on the right edge that starts resize
const MIN_BEATS   = 32;
const WINDOW      = 16;       // beats drawn beyond each edge of the view

const NOTE_NAMES  = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const BLACK_SET   = new Set([1,3,6,8,10]);

function beatToX(beat) { return beat * PX_PER_BEAT; }
function xToBeat(x) { return Math.max(0, x / PX_PER_BEAT); }
function snapBeat(b, grid = 0.25) { return Math.round(b / grid) * grid; }
function midiFreq(pitch) { return 440 * Math.pow(2, (pitch - 69) / 12); }
function isBlack(pitch) { return BLACK_SET.has(pitch % 12); }

function VelocityBar({ note, onChange }) {
  const h = Math.round((note.velocity / 127) * 48);
  return (
    <div
      title={`Velocity: ${note.velocity}`}
      style={{
        position: 'absolute',
        left: beatToX(note.startBeat),
        bottom: 0,
        width: Math.max(4, beatToX(note.durationBeats) - 1),
        height: h,
        background: 'var(--accent-cyan)',
        borderRadius: '1px 1px 0 0',
        opacity: 0.7,
        cursor: 'ns-resize',
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        const startY = e.clientY, startVel = note.velocity;
        const onMove = (ev) => {
          const delta = startY - ev.clientY;
          onChange(Math.max(1, Math.min(127, Math.round(startVel + delta * 0.8))));
        };
        const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      }}
    />
  );
}

const NO_NOTES = [];

export default function PianoRoll({ clipId, clips = [], onClipChange, notes = NO_NOTES, beats = MIN_BEATS, barBeats = 4, onAddNote, onRemoveNote, onUpdateNote, onNotePlay }) {
  // Always a full piano, and further still if the clip has notes beyond it.
  const { lowest, highest, totalBeats } = useMemo(() => {
    let low = LOW_KEY, high = HIGH_KEY, end = Math.max(MIN_BEATS, beats);
    for (const n of notes) {
      low = Math.min(low, n.pitch); high = Math.max(high, n.pitch);
      end = Math.max(end, n.startBeat + n.durationBeats);
    }
    return { lowest: low, highest: high, totalBeats: Math.ceil((end - 1e-6) / barBeats) * barBeats };
  }, [notes, beats, barBeats]);
  const pitchToY = (pitch) => (highest - pitch) * NOTE_H;
  const yToPitch = (y) => Math.max(lowest, Math.min(highest, highest - Math.floor(y / NOTE_H)));

  const [playingPitch, setPlayingPitch] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [hoverBeat, setHoverBeat] = useState(null);
  const gridRef = useRef(null);
  const keysRef = useRef(null);
  // Only the notes near the view are drawn; a whole song would make dragging crawl.
  const [view, setView] = useState({ from: 0, to: MIN_BEATS });
  const updateView = useCallback(() => {
    const el = gridRef.current;
    if (!el) return;
    if (keysRef.current) keysRef.current.scrollTop = el.scrollTop;
    const from = Math.floor(el.scrollLeft / PX_PER_BEAT / WINDOW) * WINDOW - WINDOW;
    const to   = Math.ceil((el.scrollLeft + (el.clientWidth || 1600)) / PX_PER_BEAT / WINDOW) * WINDOW + WINDOW;
    setView(v => (v.from === from && v.to === to ? v : { from, to }));
  }, []);

  // Open each clip on its first notes rather than on an empty corner of the keyboard.
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const first = notes.reduce((a, n) => (!a || n.startBeat < a.startBeat ? n : a), null);
    el.scrollLeft = first ? Math.max(0, beatToX(first.startBeat) - PX_PER_BEAT) : 0;
    el.scrollTop  = Math.max(0, pitchToY(first?.pitch ?? 60) - el.clientHeight / 2);
    updateView();
    setSelectedId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId]);

  const shown = useMemo(() => notes.filter(n => n.startBeat < view.to && n.startBeat + n.durationBeats > view.from), [notes, view]);
  const dragRef = useRef({ type: 'none' });

  // ── Hit testing ──────────────────────────────────────────────────
  const noteAt = useCallback((pitch, beat) =>
    notes.find(n =>
      n.pitch === pitch &&
      beat >= n.startBeat &&
      beat < n.startBeat + n.durationBeats
    ), [notes]);

  // ── Coordinate helpers ───────────────────────────────────────────
  const eventToGrid = (e) => {
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = e.clientX - rect.left + (gridRef.current?.scrollLeft ?? 0);
    const y = e.clientY - rect.top  + (gridRef.current?.scrollTop  ?? 0) - RULER_H;
    const pitch = yToPitch(y);
    const beat  = xToBeat(x);
    return { x, y, pitch, beat };
  };

  // ── Mouse handlers on note elements ─────────────────────────────
  const handleNoteMouseDown = (e, note) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedId(note.id);
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const isResizing = localX > rect.width - RESIZE_ZONE;
    dragRef.current = {
      type: isResizing ? 'resize' : 'move',
      noteId: note.id,
      startX: e.clientX,
      startBeat: note.startBeat,
      startPitch: note.pitch,
      startDur: note.durationBeats,
    };

    const onMove = (ev) => {
      const d = dragRef.current;
      if (d.type === 'none') return;
      const dx = ev.clientX - d.startX;
      const dBeats = dx / PX_PER_BEAT;
      if (d.type === 'move') {
        // Vertical: compute delta pitch from mouse Y (use grid scroll)
        const gridEl = gridRef.current;
        const gy = ev.clientY - (gridEl?.getBoundingClientRect().top ?? 0) + (gridEl?.scrollTop ?? 0) - RULER_H;
        const newPitch = yToPitch(gy);
        onUpdateNote(d.noteId, {
          // The distance snaps, not the note, so played-in timing survives a change of pitch.
          startBeat: Math.max(0, d.startBeat + snapBeat(dBeats)),
          pitch: newPitch,
        });
      } else if (d.type === 'resize') {
        const newDur = Math.max(Math.min(0.25, d.startDur), d.startDur + snapBeat(dBeats));
        onUpdateNote(d.noteId, { durationBeats: newDur });
      }
    };
    const onUp = () => {
      dragRef.current = { type: 'none' };
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // ── Click on empty grid → add note ──────────────────────────────
  const handleGridMouseDown = (e) => {
    if (e.button === 2) return;
    const g = eventToGrid(e);
    if (!g) return;
    const snappedBeat  = snapBeat(g.beat);
    const snappedPitch = g.pitch;
    const existing = noteAt(snappedPitch, snappedBeat);
    if (!existing) {
      onAddNote({ pitch: snappedPitch, startBeat: snappedBeat, durationBeats: DEFAULT_DUR, velocity: 100 });
    }
    setSelectedId(null);
  };

  const handleNoteRightClick = (e, note) => {
    e.preventDefault();
    e.stopPropagation();
    onRemoveNote(note.id);
    if (selectedId === note.id) setSelectedId(null);
  };

  // ── Piano keyboard click ─────────────────────────────────────────
  const handleKeyClick = (pitch) => {
    setPlayingPitch(pitch);
    onNotePlay?.(midiFreq(pitch), 0.5);
    setTimeout(() => setPlayingPitch(null), 500);
  };

  // ── Grid hover for visual feedback ──────────────────────────────
  const handleGridMouseMove = (e) => {
    const g = eventToGrid(e);
    if (g) setHoverBeat(snapBeat(g.beat));
  };

  const rows = [];
  for (let p = highest; p >= lowest; p--) rows.push(p);

  const gridWidth = totalBeats * PX_PER_BEAT;
  const lines = (every, colour) => `repeating-linear-gradient(to right, ${colour} 0 1px, transparent 1px ${every * PX_PER_BEAT}px)`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
    {clips.length > 0 && (
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', background: 'var(--bg-panel)', borderBottom: '1px solid var(--border-default)', fontFamily: 'var(--font-mono)', fontSize: 'calc(9px * var(--font-scale, 1))', color: 'var(--text-secondary)' }}>
        CLIP
        <select value={clipId ?? ''} onChange={e => onClipChange?.(e.target.value)}
          style={{ font: 'inherit', background: 'var(--bg-element)', color: 'var(--text-primary)', border: '1px solid var(--border-default)', borderRadius: 2, padding: '2px 6px' }}>
          {clips.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
    )}
    <div className="piano-roll" style={{ flex: 1, minHeight: 0, height: 'auto' }}>
      {/* ── Piano keyboard ── */}
      <div className="piano-keys" ref={keysRef} style={{ paddingTop: 0 }}
        onScroll={() => { const el = gridRef.current; if (el && el.scrollTop !== keysRef.current.scrollTop) el.scrollTop = keysRef.current.scrollTop; }}>
        <div style={{ height: RULER_H, position: 'sticky', top: 0, zIndex: 3, background: 'var(--bg-void)', borderBottom: '1px solid var(--border-default)' }} />
        {rows.map(pitch => {
          const black = isBlack(pitch);
          const name  = NOTE_NAMES[pitch % 12];
          const oct   = Math.floor(pitch / 12) - 1;
          return (
            <div key={pitch} className="piano-key-row" style={{ height: NOTE_H }} onClick={() => handleKeyClick(pitch)}>
              {black ? (
                <div className={`piano-key-black ${playingPitch === pitch ? 'playing' : ''}`} style={{ height: NOTE_H, margin: 0 }} />
              ) : (
                <div className={`piano-key-white ${playingPitch === pitch ? 'playing' : ''}`}>
                  <span>{name === 'C' ? `C${oct}` : ''}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Note grid ── */}
      <div
        ref={gridRef}
        className="piano-roll-grid-area"
        onScroll={updateView}
        onMouseDown={handleGridMouseDown}
        onMouseMove={handleGridMouseMove}
        onMouseLeave={() => setHoverBeat(null)}
        onContextMenu={e => e.preventDefault()}
      >
        {/* Ruler */}
        <div className="pr-ruler" style={{ width: gridWidth }}>
          {Array.from({ length: totalBeats / barBeats }, (_, i) => (
            <div key={i} className="pr-bar-mark" style={{ width: PX_PER_BEAT * barBeats }}>
              <span>Bar {i + 1}</span>
            </div>
          ))}
        </div>

        {/* Grid rows + notes */}
        <div className="pr-canvas" style={{ width: gridWidth, position: 'relative' }}>
          {rows.map((pitch) => {
            const black  = isBlack(pitch);
            const isC    = pitch % 12 === 0;
            return (
              <div
                key={pitch}
                className={`pr-row${black ? ' black-key' : ''}${isC ? ' bar-start' : ''}`}
                style={{ width: gridWidth }}
              />
            );
          })}
          {/* Beat and bar lines, painted once instead of one element per beat per key */}
          <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundImage: `${lines(4, 'var(--border-strong)')}, ${lines(1, 'var(--border-faint)')}` }} />

          {/* MIDI notes — rendered over the rows */}
          {shown.map(note => {
            const top     = pitchToY(note.pitch);
            const left    = beatToX(note.startBeat);
            const width   = Math.max(8, beatToX(note.durationBeats) - 2);
            const isSel   = selectedId === note.id;
            const color   = isBlack(note.pitch) ? '#9b72ff' : '#4a9eff';
            const alpha   = Math.round((note.velocity / 127) * 80 + 60).toString(16);
            return (
              <div
                key={note.id}
                className="pr-note"
                style={{
                  top, left, width,
                  background: color + alpha,
                  border: `1px solid ${isSel ? '#fff' : color}`,
                  boxShadow: isSel ? `0 0 6px ${color}` : 'none',
                  cursor: 'grab',
                  userSelect: 'none',
                }}
                onMouseDown={(e) => handleNoteMouseDown(e, note)}
                onContextMenu={(e) => handleNoteRightClick(e, note)}
              >
                <span style={{ fontSize: 'calc(7px * var(--font-scale, 1))', color: '#fff', fontFamily: 'var(--font-mono)', pointerEvents: 'none' }}>
                  {NOTE_NAMES[note.pitch % 12]}
                </span>
                {/* Resize handle */}
                <div style={{
                  position: 'absolute', top: 0, right: 0, width: RESIZE_ZONE, height: '100%',
                  cursor: 'ew-resize', opacity: 0,
                }} />
              </div>
            );
          })}

          {/* Ghost note on hover */}
          {hoverBeat !== null && (
            <div style={{
              position: 'absolute',
              left: beatToX(hoverBeat),
              top: 0, bottom: 0,
              width: 2, background: 'var(--accent-cyan)',
              opacity: 0.3, pointerEvents: 'none',
            }} />
          )}
        </div>

        {/* Velocity editor */}
        <div style={{
          height: 56, borderTop: '1px solid var(--border-default)',
          background: 'var(--bg-section)', position: 'relative',
          width: gridWidth, flexShrink: 0,
        }}>
          <div style={{
            position: 'absolute', top: 2, left: 4,
            fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))',
            color: 'var(--text-muted)', letterSpacing: '0.12em',
          }}>VEL</div>
          {shown.map(note => (
            <VelocityBar
              key={note.id}
              note={note}
              onChange={(vel) => onUpdateNote(note.id, { velocity: vel })}
            />
          ))}
        </div>
      </div>
    </div>
    </div>
  );
}
