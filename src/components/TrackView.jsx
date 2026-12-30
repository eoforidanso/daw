import { memo, useEffect, useRef, useState } from 'react';
import AutomationLane from './AutomationLane';
import { WarpOverlay } from './WarpMarkerEditor';
import { AUTO_PARAMS } from '../audio/AutomationEngine';

const PX_PER_BEAT  = 30;
const TRACK_H      = 60;

function ClipAudioWaveform({ waveformData, width }) {
  const canRef = useRef(null);
  useEffect(() => {
    const canvas = canRef.current;
    if (!canvas || !waveformData) return;
    const dpr = window.devicePixelRatio || 1;
    const W = width, H = 36;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth   = 1;
    ctx.beginPath();
    for (let i = 0; i < waveformData.length; i++) {
      const x   = (i / waveformData.length) * W;
      const amp = waveformData[i] * H * 0.45;
      const mid = H / 2;
      ctx.moveTo(x, mid - amp); ctx.lineTo(x, mid + amp);
    }
    ctx.stroke();
  }, [waveformData, width]);
  return <canvas ref={canRef} width={width} height={36} style={{ position: 'absolute', top: 14, left: 0, width, height: 36 }} />;
}

// Live-updating waveform for the armed track currently being recorded into —
// polls the rolling peak buffer from useDAWEngine's analyser tap every frame.
function LiveWaveformCanvas({ getLiveWaveform, width, height = TRACK_H }) {
  const canRef = useRef(null);
  const rafRef = useRef(null);
  useEffect(() => {
    const canvas = canRef.current;
    if (!canvas || !getLiveWaveform) return;
    const dpr = window.devicePixelRatio || 1;
    const W = width, H = height;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const draw = () => {
      const peaks = getLiveWaveform() ?? [];
      ctx.clearRect(0, 0, W, H);
      if (peaks.length > 1) {
        const mid = H / 2;
        ctx.strokeStyle = 'rgba(255,68,102,0.85)';
        ctx.lineWidth   = 1;
        ctx.beginPath();
        for (let i = 0; i < peaks.length; i++) {
          const x   = (i / (peaks.length - 1)) * W;
          const amp = peaks[i] * H * 0.48;
          ctx.moveTo(x, mid - amp); ctx.lineTo(x, mid + amp);
        }
        ctx.stroke();
      }
      rafRef.current = requestAnimationFrame(draw);
    };
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [getLiveWaveform, width, height]);
  return <canvas ref={canRef} style={{ position: 'absolute', inset: 0, width, height, pointerEvents: 'none' }} />;
}

// Memoised and drawn as one shape: an imported part can hold thousands of notes.
const MidiMiniRoll = memo(function MidiMiniRoll({ notes, beats, width }) {
  if (!notes?.length) return null;
  let maxB = beats || 1, lo = 127, hi = 0;
  for (const n of notes) {
    maxB = Math.max(maxB, n.startBeat + n.durationBeats);
    lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch);
  }
  const range = Math.max(hi - lo, 4);
  return (
    <svg width={width} height={36} style={{ position: 'absolute', top: 14, left: 0 }}>
      <path fill="#fff" opacity={0.85} d={notes.map(n => {
        const x = (n.startBeat / maxB) * width;
        const w = Math.max(2, (n.durationBeats / maxB) * width - 1);
        const y = 32 - ((n.pitch - lo) / range) * 30;
        return `M${x.toFixed(1)},${y.toFixed(1)}h${w.toFixed(1)}v2.5h${(-w).toFixed(1)}z`;
      }).join('')} />
    </svg>
  );
});

// ── Per-track automation panel header ────────────────────────────
function AutoHeader({ trackId, trackColor, autoLanes, onAddLane, onRemoveLane }) {
  const [open, setOpen] = useState(false);
  const params = Object.keys(AUTO_PARAMS);

  return (
    <div style={{ borderTop: '1px solid var(--border-faint)', background: 'var(--bg-panel)' }}>
      <div style={{ position: 'relative' }}>
        <button
          onClick={() => setOpen(o => !o)}
          style={{
            width: '100%', height: 17, minHeight: 17, padding: '0 8px', background: 'none', // 18 with its border, like the lane beside it
            border: 'none', display: 'flex', alignItems: 'center', gap: 6,
            cursor: 'pointer', color: 'var(--text-muted)',
          }}
        >
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.12em', color: trackColor }}>
            AUTO
          </span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', color: 'var(--text-muted)' }}>+</span>
        </button>
        {open && (
          <div style={{
            position: 'absolute', left: 0, top: '100%', zIndex: 50, width: '100%',
            background: 'var(--bg-panel)', border: '1px solid var(--border-strong)', borderRadius: 3,
            boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
          }}>
            {params.map(param => {
              const def     = AUTO_PARAMS[param];
              const exists  = autoLanes.some(l => l.trackId === trackId && l.param === param);
              return (
                <div
                  key={param}
                  onClick={() => { if (!exists) onAddLane(trackId, param); setOpen(false); }}
                  style={{
                    padding: '5px 10px', display: 'flex', alignItems: 'center', gap: 6,
                    cursor: exists ? 'default' : 'pointer', opacity: exists ? 0.4 : 1,
                    borderBottom: '1px solid var(--border-faint)',
                    fontFamily: 'var(--font-mono)', fontSize: 'calc(8px * var(--font-scale, 1))', letterSpacing: '0.1em',
                    color: def.color,
                  }}
                  onMouseEnter={e => { if (!exists) e.currentTarget.style.background = 'var(--bg-hover)'; }}
                  onMouseLeave={e => { e.currentTarget.style.background = ''; }}
                >
                  {def.label} {exists && '✓'}
                </div>
              );
            })}
          </div>
        )}
        {/* Existing lanes - close button */}
        {autoLanes.filter(l => l.trackId === trackId).map(lane => (
          <div key={lane.id} style={{ display: 'flex', alignItems: 'center', padding: '2px 8px', gap: 4 }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', color: AUTO_PARAMS[lane.param]?.color ?? '#fff', flex: 1 }}>
              {AUTO_PARAMS[lane.param]?.label ?? lane.param}
            </span>
            <button
              onClick={() => onRemoveLane(lane.id)}
              style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 'calc(10px * var(--font-scale, 1))' }}
            >×</button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Per-clip automation panel: add/remove lanes scoped to one clip ────
function ClipAutoHeader({ color, lanes, onAddLane, onRemoveLane }) {
  const [open, setOpen] = useState(false);
  const params = Object.keys(AUTO_PARAMS);

  return (
    <div style={{ position: 'relative', background: 'var(--bg-panel)', borderBottom: '1px solid var(--border-faint)' }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', padding: '3px 8px', background: 'none',
          border: 'none', display: 'flex', alignItems: 'center', gap: 6,
          cursor: 'pointer', color: 'var(--text-muted)',
        }}
      >
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.12em', color }}>
          CLIP AUTO
        </span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', color: 'var(--text-muted)' }}>+</span>
      </button>
      {open && (
        <div style={{
          position: 'absolute', left: 0, top: '100%', zIndex: 50, minWidth: 140,
          background: 'var(--bg-panel)', border: '1px solid var(--border-strong)', borderRadius: 3,
          boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
        }}>
          {params.map(param => {
            const def    = AUTO_PARAMS[param];
            const exists = lanes.some(l => l.param === param);
            return (
              <div
                key={param}
                onClick={() => { if (!exists) onAddLane(param); setOpen(false); }}
                style={{
                  padding: '5px 10px', display: 'flex', alignItems: 'center', gap: 6,
                  cursor: exists ? 'default' : 'pointer', opacity: exists ? 0.4 : 1,
                  borderBottom: '1px solid var(--border-faint)',
                  fontFamily: 'var(--font-mono)', fontSize: 'calc(8px * var(--font-scale, 1))', letterSpacing: '0.1em',
                  color: def.color,
                }}
                onMouseEnter={e => { if (!exists) e.currentTarget.style.background = 'var(--bg-hover)'; }}
                onMouseLeave={e => { e.currentTarget.style.background = ''; }}
              >
                {def.label} {exists && '✓'}
              </div>
            );
          })}
        </div>
      )}
      {lanes.map(lane => (
        <div key={lane.id} style={{ display: 'flex', alignItems: 'center', padding: '2px 8px', gap: 4 }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', color: AUTO_PARAMS[lane.param]?.color ?? '#fff', flex: 1 }}>
            {AUTO_PARAMS[lane.param]?.label ?? lane.param}
          </span>
          <button
            onClick={() => onRemoveLane(lane.id)}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 'calc(10px * var(--font-scale, 1))' }}
          >×</button>
        </div>
      ))}
    </div>
  );
}

export default function TrackView({
  tracks, clips, onTrackUpdate, armedTracks, onArmTrack,
  currentBeat, isPlaying, isRecording, getLiveWaveform, bpm,
  // automation
  autoLanes, onAddAutoLane, onRemoveAutoLane,
  onAddAutoPoint, onUpdateAutoPoint, onRemoveAutoPoint,
  // clip-level automation
  onAddClipAutoLane, onRemoveClipAutoLane,
  onAddClipAutoPoint, onUpdateClipAutoPoint, onRemoveClipAutoPoint,
  // freeze
  frozenTracks, onFreezeTrack,
  // clip selection + warp
  selectedClipId, onClipSelect, onClipOpen,
  instrumentLabel, onInstrumentOpen,
  totalBeats = 32, barBeats = 4, getBeat,
  warpMarkers, onAddWarpMarker, onUpdateWarpMarker, onDeleteWarpMarker,
}) {
  const rafRef   = useRef(null);
  const phRef    = useRef(null);
  const headersRef = useRef(null);
  const lanesRef   = useRef(null);
  // The names and the lanes scroll separately but have to stay level.
  const level = (from, to) => { if (to.current && to.current.scrollTop !== from.current.scrollTop) to.current.scrollTop = from.current.scrollTop; };

  // Track which tracks show automation
  const [autoOpen, setAutoOpen] = useState({});
  // Track which clips show their own clip-level automation editor
  const [clipAutoOpen, setClipAutoOpen] = useState({});

  useEffect(() => {
    if (!isPlaying) {
      phRef.current?.style.setProperty('--playhead', '0px');
      return;
    }
    const animate = () => {
      phRef.current?.style.setProperty('--playhead', `${(getBeat?.() ?? 0) * PX_PER_BEAT}px`);
      rafRef.current = requestAnimationFrame(animate);
    };
    rafRef.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafRef.current);
  }, [isPlaying, getBeat]);

  const laneWidth = totalBeats * PX_PER_BEAT;

  const toggleAuto = (trackId) => setAutoOpen(prev => ({ ...prev, [trackId]: !prev[trackId] }));

  return (
    <div className="track-view">
      {/* Track headers */}
      <div className="track-headers" ref={headersRef} onScroll={() => level(headersRef, lanesRef)}>
        <div className="track-ruler-spacer"><span>TRACKS</span></div>
        {tracks.map(t => {
          const isArmed  = armedTracks?.has(t.id) ?? false;
          const isFrozen = frozenTracks?.has(t.id) ?? false;
          const trackAuto = (autoLanes ?? []).filter(l => l.trackId === t.id);
          return (
            <div key={t.id} style={{ display: 'flex', flexDirection: 'column' }}>
              <div className={`track-header ${t.mute ? 'muted' : ''}`}>
                <div className="track-header-top">
                  <div className="track-color-bar" style={{ background: t.color }} />
                  <span className="track-name">{t.name}</span>
                  {instrumentLabel?.(t) ? (
                    <button className="track-type-badge" onClick={() => onInstrumentOpen(t.id)} title="Change this track's sound"
                      style={{ cursor: 'pointer', border: 'none', minHeight: 0, whiteSpace: 'nowrap' }}>{instrumentLabel(t)} ▾</button>
                  ) : <span className="track-type-badge">{t.type.toUpperCase()}</span>}
                </div>
                <div className="track-header-bottom">
                  <button className={`track-btn mute ${t.mute ? 'active' : ''}`}
                    onClick={() => onTrackUpdate(t.id, { mute: !t.mute })}>M</button>
                  <button className={`track-btn solo ${t.solo ? 'active' : ''}`}
                    onClick={() => onTrackUpdate(t.id, { solo: !t.solo })}>S</button>
                  <button
                    className="track-btn"
                    style={isArmed ? { background: 'var(--accent-red)', borderColor: 'var(--accent-red)', color: '#fff', boxShadow: '0 0 6px rgba(255,68,102,0.5)' } : {}}
                    onClick={() => onArmTrack?.(t.id, !isArmed)}
                    title="Arm for recording"
                  >R</button>
                  <button
                    className="track-btn"
                    style={isFrozen ? { color: 'var(--accent-blue)', borderColor: 'var(--accent-blue)' } : (clips ?? []).some(c => c.trackId === t.id && c.audioBuffer) ? {} : { opacity: 0.35, cursor: 'not-allowed' }}
                    onClick={() => onFreezeTrack?.(t.id)}
                    disabled={!(clips ?? []).some(c => c.trackId === t.id && c.audioBuffer)}
                    title={isFrozen ? 'Track frozen' : 'Freeze: joins this track’s recorded audio into one clip. Only for tracks with audio on them.'}
                  >❄</button>
                  <input type="range" min="0" max="100" value={t.volume}
                    onChange={e => onTrackUpdate(t.id, { volume: +e.target.value })}
                    className="track-vol-slider"
                    style={{ background: `linear-gradient(to right, ${t.color}88 ${t.volume}%, var(--bg-section) ${t.volume}%)` }}
                  />
                </div>
              </div>
              {/* Automation header (shows below track when toggled) */}
              {onAddAutoLane && (
                <AutoHeader
                  trackId={t.id}
                  trackColor={t.color}
                  autoLanes={autoLanes ?? []}
                  onAddLane={(tid, param) => { onAddAutoLane(tid, param); setAutoOpen(p => ({ ...p, [tid]: true })); }}
                  onRemoveLane={onRemoveAutoLane}
                />
              )}
              {/* Automation spacer for each lane */}
              {autoOpen[t.id] && trackAuto.map(lane => (
                <div key={lane.id} style={{ height: 52, background: 'var(--bg-panel)' }} />
              ))}
            </div>
          );
        })}
      </div>

      {/* Arrangement lanes */}
      <div className="track-lanes" ref={lanesRef} style={{ overflowY: 'auto' }} onScroll={() => level(lanesRef, headersRef)}>
        <div className="lanes-content" ref={phRef} style={{ width: laneWidth, '--bar-w': `${barBeats * PX_PER_BEAT}px` }}>
          {/* Ruler */}
          <div className="lane-ruler">
            {Array.from({ length: totalBeats / barBeats }, (_, i) => (
              <div key={i} className="ruler-mark" style={{ width: PX_PER_BEAT * barBeats }}>
                <span>Bar {i + 1}</span>
              </div>
            ))}
          </div>

          {/* Track lanes */}
          {tracks.map(t => {
            const trackClips  = (clips ?? []).filter(c => c.trackId === t.id);
            const trackLanes  = (autoLanes ?? []).filter(l => l.trackId === t.id);
            const showAuto    = autoOpen[t.id] && trackLanes.length > 0;
            return (
              <div key={t.id} style={{ display: 'flex', flexDirection: 'column' }}>
                {/* Clip lane */}
                <div className={`track-lane ${t.mute ? 'muted' : ''}`} style={{ position: 'relative', width: laneWidth }}>
                  <div className="track-lane-grid" />
                  {trackClips.map(clip => {
                    const left  = clip.startBeat * PX_PER_BEAT;
                    const width = Math.max(4, clip.durationBeats * PX_PER_BEAT - 2);
                    const isSelected = selectedClipId === clip.id;
                    const clipWarp   = warpMarkers?.[clip.id] ?? [];
                    return (
                      <div
                        key={clip.id}
                        className="clip"
                        style={{ left, width, outline: isSelected ? `2px solid var(--accent-cyan)` : 'none', outlineOffset: -1 }}
                        onClick={e => { e.stopPropagation(); onClipSelect?.(clip.id); }}
                        onDoubleClick={() => { if (clip.type === 'midi') onClipOpen?.(clip.id); }}
                        title={clip.type === 'midi' ? 'Double-click to edit in the Piano Roll' : undefined}
                      >
                        <div className="clip-body" style={{ background: clip.color + (clip.frozen ? '88' : 'cc') }} />
                        <div className="clip-header">
                          <span className="clip-label">{clip.name}</span>
                          {clip.frozen && (
                            <span style={{ marginLeft: 4, fontSize: 'calc(7px * var(--font-scale, 1))', color: 'var(--accent-blue)' }}>❄</span>
                          )}
                          {clipWarp.length > 0 && (
                            <span style={{ marginLeft: 4, fontSize: 'calc(7px * var(--font-scale, 1))', color: 'var(--accent-orange)' }}>◈{clipWarp.length}</span>
                          )}
                          {onAddClipAutoLane && (
                            <span
                              onClick={e => { e.stopPropagation(); setClipAutoOpen(prev => ({ ...prev, [clip.id]: !prev[clip.id] })); }}
                              title="Clip automation"
                              style={{
                                marginLeft: 4, fontSize: 'calc(7px * var(--font-scale, 1))', cursor: 'pointer',
                                color: (clip.automation?.length || clipAutoOpen[clip.id]) ? 'var(--accent-cyan)' : 'rgba(255,255,255,0.5)',
                              }}
                            >AUTO{clip.automation?.length > 0 ? `·${clip.automation.length}` : ''}</span>
                          )}
                        </div>
                        {clip.type === 'audio' && clip.waveformData && (
                          <ClipAudioWaveform waveformData={clip.waveformData} width={width} />
                        )}
                        {clip.type === 'midi' && (
                          <MidiMiniRoll notes={clip.notes} beats={clip.durationBeats} width={width} />
                        )}
                        {/* Warp marker overlay for selected audio clips */}
                        {isSelected && onAddWarpMarker && (
                          <WarpOverlay
                            clip={clip}
                            markers={clipWarp}
                            onAdd={onAddWarpMarker}
                            onUpdate={onUpdateWarpMarker}
                            onDelete={onDeleteWarpMarker}
                            bpm={bpm}
                          />
                        )}
                      </div>
                    );
                  })}
                  {/* Playhead */}
                  {isPlaying && <div className="playhead" style={{ left: 'var(--playhead, 0px)' }} />}
                  {/* Recording flash + live waveform preview */}
                  {isRecording && armedTracks?.has(t.id) && (
                    <>
                      <div style={{
                        position: 'absolute', inset: 0,
                        background: 'rgba(255,68,102,0.08)',
                        borderBottom: '1px solid rgba(255,68,102,0.4)',
                        pointerEvents: 'none', animation: 'blink 1s step-start infinite',
                      }} />
                      {getLiveWaveform && (
                        <LiveWaveformCanvas getLiveWaveform={getLiveWaveform} width={laneWidth} height={TRACK_H} />
                      )}
                    </>
                  )}
                </div>

                {/* Automation lane header spacer + lanes */}
                {onAddAutoLane && (
                  <div style={{ height: 18, background: 'var(--bg-panel)', borderBottom: '1px solid var(--border-faint)' }} />
                )}
                {showAuto && trackLanes.map(lane => (
                  <AutomationLane
                    key={lane.id}
                    lane={lane}
                    totalBeats={totalBeats}
                    onAdd={onAddAutoPoint}
                    onUpdate={onUpdateAutoPoint}
                    onRemove={onRemoveAutoPoint}
                  />
                ))}

                {/* Clip-level automation editors — one per open clip on this track */}
                {onAddClipAutoLane && trackClips.filter(clip => clipAutoOpen[clip.id]).map(clip => (
                  <div key={clip.id} style={{ marginLeft: clip.startBeat * PX_PER_BEAT, width: Math.max(4, clip.durationBeats * PX_PER_BEAT - 2) }}>
                    <ClipAutoHeader
                      color={clip.color}
                      lanes={clip.automation ?? []}
                      onAddLane={param => onAddClipAutoLane(clip.id, param)}
                      onRemoveLane={laneId => onRemoveClipAutoLane(clip.id, laneId)}
                    />
                    {(clip.automation ?? []).map(lane => (
                      <AutomationLane
                        key={lane.id}
                        lane={lane}
                        totalBeats={clip.durationBeats}
                        onAdd={(laneId, point) => onAddClipAutoPoint(clip.id, laneId, point)}
                        onUpdate={(laneId, pointId, updates) => onUpdateClipAutoPoint(clip.id, laneId, pointId, updates)}
                        onRemove={(laneId, pointId) => onRemoveClipAutoPoint(clip.id, laneId, pointId)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
