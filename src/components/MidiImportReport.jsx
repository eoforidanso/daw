// What came out of a MIDI file, and what could not be kept.
export const MIDI_ACCEPT = '.mid,.midi,audio/midi,audio/x-midi';

const text = (size, color) => ({ fontFamily: 'var(--font-sans)', fontSize: `calc(${size}px * var(--font-scale, 1))`, color, lineHeight: 1.6 });

/** @param {{ report: { error } | { projectName, bpm, trackCount, noteCount, bars, warnings }, onClose: () => void }} props */
export default function MidiImportReport({ report, onClose }) {
  const accent = report.error ? 'var(--accent-red)' : 'var(--accent-cyan)';
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(8,8,10,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div role="dialog" aria-modal="true" aria-labelledby="midi-report-title" style={{
        width: 420, maxWidth: 'calc(100vw - 32px)', background: 'var(--bg-panel)', border: '1px solid var(--border-strong)',
        borderTop: `3px solid ${accent}`, borderRadius: 6, padding: 22, display: 'flex', flexDirection: 'column', gap: 12,
      }}>
        <h2 id="midi-report-title" style={{ ...text(15, 'var(--text-bright)'), fontWeight: 700, margin: 0 }}>
          {report.error ? 'MIDI file not imported' : `Imported ${report.projectName}`}
        </h2>
        <div style={text(13, 'var(--text-primary)')}>
          {report.error ?? `${report.trackCount} ${report.trackCount === 1 ? 'track' : 'tracks'} · ${report.noteCount.toLocaleString()} notes · ${report.bars} bars · ${report.bpm} BPM`}
        </div>
        {report.warnings?.length > 0 && (
          <ul style={{ ...text(12, 'var(--accent-yellow)'), margin: 0, paddingLeft: 18 }}>
            {report.warnings.map(w => <li key={w}>{w}</li>)}
          </ul>
        )}
        <button autoFocus onClick={onClose} style={{
          alignSelf: 'flex-end', padding: '8px 22px', borderRadius: 4, border: `1px solid ${accent}`,
          background: 'none', color: accent, fontFamily: 'var(--font-mono)', fontSize: 'calc(11px * var(--font-scale, 1))', cursor: 'pointer',
        }}>OK</button>
      </div>
    </div>
  );
}
