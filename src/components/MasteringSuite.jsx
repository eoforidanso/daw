import { useState, useEffect } from 'react';
import Knob from './Knob';

const BANDS = [
  { key: 'low',  label: 'LOW',  color: 'var(--accent-orange)' },
  { key: 'mid',  label: 'MID',  color: 'var(--accent-cyan)' },
  { key: 'high', label: 'HIGH', color: 'var(--accent-blue)' },
];

const sectionHeaderStyle = {
  fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))',
  letterSpacing: '0.18em', color: 'var(--text-muted)', display: 'flex',
  alignItems: 'center', justifyContent: 'space-between', marginBottom: 8,
};

const bypassBtnStyle = (active) => ({
  fontFamily: 'var(--font-mono)', fontSize: 'calc(6px * var(--font-scale, 1))',
  letterSpacing: '0.1em', padding: '2px 7px', borderRadius: 2, cursor: 'pointer',
  border: `1px solid ${active ? 'var(--accent-cyan)' : 'var(--border-default)'}`,
  background: active ? 'rgba(0,212,180,0.12)' : 'none',
  color: active ? 'var(--accent-cyan)' : 'var(--text-muted)',
});

function KnobReadout({ value, min, max, onChange, label, color, format }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
      <Knob value={value} min={min} max={max} onChange={onChange} label={label} size={28} color={color} showValue={false} />
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(6px * var(--font-scale, 1))', color: 'var(--text-muted)' }}>
        {format ? format(value) : value}
      </span>
    </div>
  );
}

function BandStrip({ band, onChange, reduction, initial }) {
  const [state, setState] = useState(initial ?? { threshold: -24, ratio: 3 });
  const update = (key, val) => {
    const next = { ...state, [key]: val };
    setState(next);
    onChange(band.key, { [key]: val });
  };
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
      padding: '8px 10px', border: '1px solid var(--border-faint)', borderRadius: 4,
      background: 'var(--bg-element)',
    }}>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.15em', color: band.color }}>
        {band.label}
      </span>
      <div style={{ display: 'flex', gap: 8 }}>
        <KnobReadout value={state.threshold} min={-60} max={0} onChange={v => update('threshold', v)} label="THR" color={band.color} format={v => `${v}dB`} />
        <KnobReadout value={state.ratio} min={1} max={20} onChange={v => update('ratio', v)} label="RATIO" color={band.color} format={v => `${v}:1`} />
      </div>
      <div style={{
        fontFamily: 'var(--font-mono)', fontSize: 'calc(6px * var(--font-scale, 1))',
        color: reduction < -0.5 ? band.color : 'var(--text-muted)',
      }}>
        GR {reduction.toFixed(1)} dB
      </div>
    </div>
  );
}

export default function MasteringSuite({
  isPlaying,
  setStereoWidth, setStereoBypass,
  setBandComp, setBandBypass, getBandReduction,
  setMasterLimiter, getMasterLimiterReduction,
  getStereoWidth, isStereoBypassed, isBandBypassed, getBandComp, getMasterLimiter,
}) {
  // Lazy initializers pull the live engine state on mount, so switching back
  // to this tab (it unmounts when the bottom tab changes) reflects whatever
  // was actually set last, instead of resetting to hardcoded defaults.
  const [width, setWidth]           = useState(() => Math.round((getStereoWidth?.() ?? 1) * 100));
  const [stereoBypassed, setStereoBypassedState] = useState(() => isStereoBypassed?.() ?? false);
  const [bandBypassed, setBandBypassedState]     = useState(() => isBandBypassed?.() ?? false);
  const [limiter, setLimiterState]  = useState(() => {
    const l = getMasterLimiter?.() ?? { threshold: -1, release: 0.05 };
    return { threshold: l.threshold, release: Math.round(l.release * 1000) };
  });
  const [bandGr, setBandGr]         = useState({ low: 0, mid: 0, high: 0 });
  const [limGr, setLimGr]           = useState(0);

  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => {
      setBandGr({
        low:  Math.round((getBandReduction?.('low')  ?? 0) * 10) / 10,
        mid:  Math.round((getBandReduction?.('mid')  ?? 0) * 10) / 10,
        high: Math.round((getBandReduction?.('high') ?? 0) * 10) / 10,
      });
      setLimGr(Math.round((getMasterLimiterReduction?.() ?? 0) * 10) / 10);
    }, 100);
    return () => clearInterval(id);
  }, [isPlaying, getBandReduction, getMasterLimiterReduction]);

  const updateWidth = (v) => { setWidth(v); setStereoWidth?.(v / 100); };
  const toggleStereoBypass = () => {
    const next = !stereoBypassed;
    setStereoBypassedState(next);
    setStereoBypass?.(next);
  };
  const toggleBandBypass = () => {
    const next = !bandBypassed;
    setBandBypassedState(next);
    setBandBypass?.(next);
  };
  const updateLimiter = (key, val) => {
    const next = { ...limiter, [key]: val };
    setLimiterState(next);
    setMasterLimiter?.({ [key]: key === 'release' ? val / 1000 : val });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, padding: 14, height: '100%', overflow: 'auto', background: 'var(--bg-void)' }}>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(9px * var(--font-scale, 1))', letterSpacing: '0.22em', color: 'var(--text-bright)' }}>
        MASTERING SUITE
      </div>

      {/* Stereo width */}
      <section>
        <div style={sectionHeaderStyle}>
          <span>STEREO WIDTH</span>
          <button onClick={toggleStereoBypass} style={bypassBtnStyle(!stereoBypassed)}>
            {stereoBypassed ? 'BYPASSED' : 'ACTIVE'}
          </button>
        </div>
        <KnobReadout value={width} min={0} max={200} onChange={updateWidth} label="WIDTH" color="var(--accent-purple)" format={v => `${v}%`} />
      </section>

      {/* Multiband compressor */}
      <section>
        <div style={sectionHeaderStyle}>
          <span>MULTIBAND COMPRESSOR</span>
          <button onClick={toggleBandBypass} style={bypassBtnStyle(!bandBypassed)}>
            {bandBypassed ? 'BYPASSED' : 'ACTIVE'}
          </button>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {BANDS.map(band => (
            <BandStrip key={band.key} band={band} onChange={setBandComp} reduction={bandGr[band.key]}
              initial={getBandComp?.(band.key)} />
          ))}
        </div>
      </section>

      {/* Limiter */}
      <section>
        <div style={sectionHeaderStyle}><span>LIMITER</span></div>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <KnobReadout value={limiter.threshold} min={-12} max={0} onChange={v => updateLimiter('threshold', v)} label="CEILING" color="var(--accent-red)" format={v => `${v}dB`} />
          <KnobReadout value={limiter.release} min={10} max={500} onChange={v => updateLimiter('release', v)} label="REL" color="var(--accent-red)" format={v => `${v}ms`} />
          <div style={{
            fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))',
            color: limGr < -0.5 ? 'var(--accent-red)' : 'var(--text-muted)',
          }}>
            GR {limGr.toFixed(1)} dB
          </div>
        </div>
      </section>
    </div>
  );
}
