import { MasteringChain } from './MasteringChain.js';
import { createEffect } from './effects.js';

export const MASTER_EQ = [
  { id: 'lo', type: 'lowshelf',  freq: 80,   Q: 0.7 },
  { id: 'lm', type: 'peaking',   freq: 500,  Q: 1 },
  { id: 'hm', type: 'peaking',   freq: 3000, Q: 1 },
  { id: 'hi', type: 'highshelf', freq: 8000, Q: 0.7 },
];

// The end of the signal path, built the same way for the speakers and for a WAV:
// gain → whole-mix effects → EQ → mastering (width + multiband) → compressor → limiter → volume → out
export class MasterBus {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.input.gain.value = 0.85;

    this._effects = new Map(); // type → effect that is switched on
    this._links   = [];        // connections made around the effects

    this.eq = Object.fromEntries(MASTER_EQ.map(({ id, type, freq, Q }) => {
      const node = ctx.createBiquadFilter();
      node.type = type; node.frequency.value = freq; node.Q.value = Q; node.gain.value = 0;
      return [id, node];
    }));

    this.mastering = new MasteringChain(ctx);

    this.compressor = ctx.createDynamicsCompressor();
    this.limiter    = ctx.createDynamicsCompressor(); // brick wall
    this.limiter.knee.value   = 0;
    this.limiter.ratio.value  = 20;
    this.limiter.attack.value = 0.001;
    this.volume = ctx.createGain(); // last, so turning it down does not change how hard the limiter works
    this.reset();

    const { lo, lm, hm, hi } = this.eq;
    lo.connect(lm); lm.connect(hm); hm.connect(hi);
    hi.connect(this.mastering.input);
    this.mastering.output.connect(this.compressor);
    this.compressor.connect(this.limiter);
    this.limiter.connect(this.volume);
    this.volume.connect(destination);
    this.setEffects([]);
  }

  setCompressor(settings = {}) { setParams(this.compressor, settings, COMP_PARAMS); }
  setLimiter(settings = {})    { setParams(this.limiter, settings, LIMITER_PARAMS); }
  setVolume(v = 100)           { this._volume = v; this.volume.gain.value = v / 100; }

  setEQ(id, { freq, gain } = {}) {
    const node = this.eq[id];
    if (!node) return;
    if (freq !== undefined) node.frequency.value = freq;
    if (gain !== undefined) node.gain.value = gain;
  }

  // wanted: [{ type, params }] in the order the sound passes through them
  setEffects(wanted) {
    const same = wanted.map(w => w.type).join() === [...this._effects.keys()].join() && this._links.length > 0;
    const next = new Map(wanted.map(({ type, params }) => {
      const effect = this._effects.get(type) ?? createEffect(this.ctx, type);
      Object.entries(params).forEach(([k, v]) => effect.update(k, v));
      return [type, effect];
    }));
    if (same) return;
    this._links.forEach(([from, to]) => { try { from.disconnect(to); } catch { /* already */ } });
    this._links = [];
    this._effects.forEach((effect, type) => { if (!next.has(type)) effect.destroy?.(); });
    this._effects = next;
    let node = this.input;
    const link = (to) => { node.connect(to); this._links.push([node, to]); };
    next.forEach(effect => { link(effect.inputNode); node = effect.outputNode; });
    link(this.eq.lo);
  }

  reset() {
    this.mastering.reset();
    this.setCompressor({ threshold: -18, knee: 8, ratio: 4, attack: 0.01, release: 0.25 });
    this.setLimiter({ threshold: -1, release: 0.05 });
    MASTER_EQ.forEach(({ id, freq }) => this.setEQ(id, { freq, gain: 0 }));
    this.setVolume(100);
  }

  getSettings() {
    const m = this.mastering;
    return {
      comp:    getParams(this.compressor, COMP_PARAMS),
      limiter: getParams(this.limiter, LIMITER_PARAMS),
      width: m.getStereoWidth(), widthOff: m.isStereoBypassed(), bandsOff: m.isBandBypassed(),
      bands: { low: m.getBandComp('low'), mid: m.getBandComp('mid'), high: m.getBandComp('high') },
      eq: Object.fromEntries(MASTER_EQ.map(({ id }) => [id, { freq: this.eq[id].frequency.value, gain: this.eq[id].gain.value }])),
      volume: this._volume,
    };
  }

  // Anything missing goes back to its default. The whole-mix effects are kept with the synth knobs, not here.
  applySettings(s = {}) {
    this.reset();
    this.setCompressor(s.comp);
    this.setLimiter(s.limiter);
    if (s.width !== undefined) this.mastering.setStereoWidth(s.width);
    this.mastering.setStereoBypass(s.widthOff);
    this.mastering.setBandBypass(s.bandsOff);
    for (const [band, settings] of Object.entries(s.bands ?? {})) this.mastering.setBandComp(band, settings);
    for (const [id, band] of Object.entries(s.eq ?? {})) this.setEQ(id, band);
    this.setVolume(s.volume);
  }

  disconnect() {
    this.setEffects([]);
    this.mastering.disconnect();
    [this.input, ...Object.values(this.eq), this.compressor, this.limiter, this.volume]
      .forEach(n => { try { n.disconnect(); } catch { /* already */ } });
  }
}

const COMP_PARAMS    = ['threshold', 'knee', 'ratio', 'attack', 'release'];
const LIMITER_PARAMS = ['threshold', 'release'];
function setParams(node, settings, keys) {
  for (const k of keys) if (settings[k] !== undefined) node[k].value = settings[k];
}
const getParams = (node, keys) => Object.fromEntries(keys.map(k => [k, node[k].value]));
