import { INSTRUMENTS } from '../audio/instruments.js';

const GROUPS = [...new Set(INSTRUMENTS.map(i => i.group))];
const label  = { fontFamily: 'var(--font-mono)', fontSize: 'calc(8px * var(--font-scale, 1))', letterSpacing: '0.15em', color: 'var(--text-muted)' };
const field  = {
  fontFamily: 'var(--font-mono)', fontSize: 'calc(10px * var(--font-scale, 1))', height: 24, padding: '0 6px', borderRadius: 3,
  background: 'var(--bg-element)', color: 'var(--text-primary)', border: '1px solid var(--border-default)',
};

// Which track, and what it sounds like. `instrument` is null for a drum track.
export default function InstrumentPicker({ tracks, track, instrument, onTrackChange, onInstrumentChange, onPreview }) {
  if (!track) return null;
  return (
    <>
      <label style={{ ...label, display: 'flex', alignItems: 'center', gap: 6 }}>TRACK
        <select style={field} value={track.id} onChange={e => onTrackChange(Number(e.target.value))}>
          {tracks.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label style={{ ...label, display: 'flex', alignItems: 'center', gap: 6 }}>SOUND
        {instrument ? (
          <select style={field} value={instrument} onChange={e => onInstrumentChange(track.id, e.target.value)}>
            {GROUPS.map(group => (
              <optgroup key={group} label={group}>
                {INSTRUMENTS.filter(i => i.group === group).map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
              </optgroup>
            ))}
          </select>
        ) : <span style={{ ...field, display: 'inline-flex', alignItems: 'center' }}>Drum kit</span>}
      </label>
      <button style={{ ...field, cursor: 'pointer', color: 'var(--accent-cyan)', borderColor: 'var(--accent-cyan)' }}
        onClick={() => onPreview(track, instrument)}>▶ Hear it</button>
    </>
  );
}
