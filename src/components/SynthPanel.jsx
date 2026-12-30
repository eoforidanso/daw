import { useRef, useEffect } from 'react';
import Knob from './Knob';
import { MIX_EFFECTS } from '../audio/effects.js';
import { SYNTH_DEFAULTS } from '../audio/instruments.js';

function ADSRCanvas({ a, d, s, r }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 90, H = 40;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const atk = (a / 100) * W * 0.25;
    const dec = (d / 100) * W * 0.2;
    const sus = (s / 100) * H * 0.9;
    const rel = (r / 100) * W * 0.25;
    const baseX = W * 0.3;
    ctx.beginPath();
    ctx.moveTo(0, H);
    ctx.lineTo(atk, 4);
    ctx.lineTo(atk + dec, H - sus);
    ctx.lineTo(baseX + dec, H - sus);
    ctx.lineTo(baseX + dec + rel, H);
    ctx.strokeStyle = 'var(--accent-cyan)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineTo(0, H);
    ctx.fillStyle = 'rgba(0,212,180,0.08)';
    ctx.fill();
    ctx.beginPath();
    [
      [0, H], [atk, 4], [atk + dec, H - sus],
      [baseX + dec, H - sus], [baseX + dec + rel, H]
    ].forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = 'var(--accent-cyan)';
      ctx.fill();
    });
  }, [a, d, s, r]);
  return <canvas ref={ref} width={90} height={40} className="adsr-canvas" />;
}

const WAVES = [['∿','sine'],['⊓','square'],['∧','sawtooth'],['⌇','triangle']];

function EffectsPanel({ params, onUpdate }) {
  return (
    <div className="effects-panel">
      {MIX_EFFECTS.map(({ id, name, knobs }) => {
        const on = !!params[`${id}On`];
        return (
          <div key={id} className="effect-module" title="Applies to the whole mix">
            <div className="effect-header">
              <span className="effect-title">{name}</span>
              <button className={`effect-bypass ${on ? 'on' : ''}`} aria-pressed={on} aria-label={`${name} on or off`}
                onClick={() => onUpdate(`${id}On`, !on)}>{on ? 'ON' : 'OFF'}</button>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
              {knobs.map(([key, label]) => (
                <Knob key={key} value={params[key] ?? 0} min={0} max={100}
                  onChange={v => onUpdate(key, v)} label={label} size={34} color={EFFECT_COLORS[id]} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
const EFFECT_COLORS = { reverb: 'var(--accent-cyan)', delay: 'var(--accent-blue)', distortion: 'var(--accent-orange)', chorus: 'var(--accent-purple)' };

export default function SynthPanel({ params: given, onUpdate, effectsMode }) {
  if (effectsMode) return <EffectsPanel params={given} onUpdate={onUpdate} />;

  const params = { ...SYNTH_DEFAULTS, ...given };
  // Turning an LFO knob switches it on; pressing its target again switches it off.
  const updateLfo = (key, value) => onUpdate({ [key]: value, lfoTarget: params.lfoTarget ?? 'filter' });

  return (
    <div className="synth-panel">
      {/* OSC 1 */}
      <div className="synth-section">
        <div className="synth-section-title">OSC 1</div>
        <div className="osc-type-btns">
          {WAVES.map(([icon, type]) => (
            <button key={type} className={`osc-type-btn ${params.osc1Type === type ? 'on' : ''}`}
              onClick={() => onUpdate('osc1Type', type)} title={type}>{icon}</button>
          ))}
        </div>
        <div className="synth-row">
          <Knob value={params.osc1Detune} min={-50} max={50} onChange={v => onUpdate('osc1Detune', v)}
            label="TUNE" size={34} color="var(--accent-purple)" />
          <Knob value={params.osc1Oct} min={-3} max={3} onChange={v => onUpdate('osc1Oct', Math.round(v))} label="OCT" size={34} color="var(--accent-purple)" />
          <Knob value={params.osc1Level} min={0} max={100} onChange={v => onUpdate('osc1Level', v)} label="LEVEL" size={34} color="var(--accent-purple)" />
        </div>
      </div>

      {/* OSC 2 */}
      <div className="synth-section">
        <div className="synth-section-title">OSC 2</div>
        <div className="osc-type-btns">
          {WAVES.map(([icon, type]) => (
            <button key={type} className={`osc-type-btn ${params.osc2Type === type ? 'on' : ''}`}
              onClick={() => onUpdate('osc2Type', type)} title={type}>{icon}</button>
          ))}
        </div>
        <div className="synth-row">
          <Knob value={params.osc2Detune} min={-50} max={50} onChange={v => onUpdate('osc2Detune', v)}
            label="TUNE" size={34} color="var(--accent-blue)" />
          <Knob value={params.osc2Oct} min={-3} max={3} onChange={v => onUpdate('osc2Oct', Math.round(v))} label="OCT" size={34} color="var(--accent-blue)" />
          <Knob value={params.osc2Level} min={0} max={100} onChange={v => onUpdate('osc2Level', v)} label="LEVEL" size={34} color="var(--accent-blue)" />
        </div>
      </div>

      {/* FILTER */}
      <div className="synth-section">
        <div className="synth-section-title">FILTER</div>
        <div className="filter-type-btns">
          {['LP','HP','BP','NT'].map(t => (
            <button key={t} className={`filter-type-btn ${params.filterType?.startsWith(t.toLowerCase()) ? 'on' : ''}`}
              onClick={() => onUpdate('filterType', t === 'LP' ? 'lowpass' : t === 'HP' ? 'highpass' : t === 'BP' ? 'bandpass' : 'notch')}>
              {t}
            </button>
          ))}
        </div>
        <div className="synth-row" style={{ marginTop: 4 }}>
          <Knob value={params.filterCutoff / 20} min={0} max={100} onChange={v => onUpdate('filterCutoff', v * 20)}
            label="CUTOFF" size={34} color="var(--accent-cyan)" />
          <Knob value={params.filterRes} min={0} max={100} onChange={v => onUpdate('filterRes', v)}
            label="RESO" size={34} color="var(--accent-cyan)" />
        </div>
      </div>

      {/* ENVELOPE */}
      <div className="synth-section">
        <div className="synth-section-title">ENVELOPE</div>
        <ADSRCanvas a={params.attack} d={params.decay} s={params.sustain} r={params.release} />
        <div className="synth-row">
          {[['attack','A'],['decay','D'],['sustain','S'],['release','R']].map(([k, l]) => (
            <Knob key={k} value={params[k]} min={0} max={100} onChange={v => onUpdate(k, v)}
              label={l} size={28} color="var(--accent-orange)" />
          ))}
        </div>
      </div>

      {/* LFO */}
      <div className="synth-section">
        <div className="synth-section-title">LFO</div>
        <div className="osc-type-btns">
          {WAVES.map(([icon, type]) => (
            <button key={type} className={`osc-type-btn ${params.lfoShape === type ? 'on' : ''}`}
              onClick={() => updateLfo('lfoShape', type)} title={type}>{icon}</button>
          ))}
        </div>
        <div className="synth-row">
          <Knob value={params.lfoRate} min={0} max={100} onChange={v => updateLfo('lfoRate', v)}
            label="RATE" size={34} color="var(--accent-yellow)" />
          <Knob value={params.lfoDepth} min={0} max={100} onChange={v => updateLfo('lfoDepth', v)}
            label="DEPTH" size={34} color="var(--accent-yellow)" />
        </div>
        <div style={{ display: 'flex', gap: 3, marginTop: 2 }}>
          {['filter','pitch','amp'].map(t => (
            <button key={t} aria-pressed={params.lfoTarget === t}
              title={params.lfoTarget === t ? 'Press again to switch the LFO off' : `Move the ${t} with the LFO`}
              onClick={() => onUpdate('lfoTarget', params.lfoTarget === t ? null : t)} style={{
              flex: 1, height: 16, border: '1px solid var(--border-default)',
              background: params.lfoTarget === t ? 'var(--accent-yellow)' : 'var(--bg-element)',
              color: params.lfoTarget === t ? '#000' : 'var(--text-muted)',
              fontFamily: 'var(--font-mono)', fontSize: 'calc(6px * var(--font-scale, 1))', letterSpacing: '0.08em',
              borderRadius: 2, cursor: 'pointer',
            }}>{t.toUpperCase()}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
