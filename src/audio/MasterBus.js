import { MasteringChain } from './MasteringChain.js';

// The end of the signal path, built the same way for the speakers and for a WAV:
// gain → mastering (width + multiband) → compressor → limiter → out
export class MasterBus {
  constructor(ctx, destination) {
    this.input = ctx.createGain();
    this.input.gain.value = 0.85;

    this.mastering = new MasteringChain(ctx);

    this.compressor = ctx.createDynamicsCompressor();
    this.limiter    = ctx.createDynamicsCompressor(); // brick wall
    this.limiter.knee.value   = 0;
    this.limiter.ratio.value  = 20;
    this.limiter.attack.value = 0.001;
    this.reset();

    this.input.connect(this.mastering.input);
    this.mastering.output.connect(this.compressor);
    this.compressor.connect(this.limiter);
    this.limiter.connect(destination);
  }

  setCompressor(settings = {}) { setParams(this.compressor, settings, COMP_PARAMS); }
  setLimiter(settings = {})    { setParams(this.limiter, settings, LIMITER_PARAMS); }

  reset() {
    this.mastering.reset();
    this.setCompressor({ threshold: -18, knee: 8, ratio: 4, attack: 0.01, release: 0.25 });
    this.setLimiter({ threshold: -1, release: 0.05 });
  }

  getSettings() {
    const m = this.mastering;
    return {
      comp:    getParams(this.compressor, COMP_PARAMS),
      limiter: getParams(this.limiter, LIMITER_PARAMS),
      width: m.getStereoWidth(), widthOff: m.isStereoBypassed(), bandsOff: m.isBandBypassed(),
      bands: { low: m.getBandComp('low'), mid: m.getBandComp('mid'), high: m.getBandComp('high') },
    };
  }

  // Anything missing goes back to its default.
  applySettings(s = {}) {
    this.reset();
    this.setCompressor(s.comp);
    this.setLimiter(s.limiter);
    if (s.width !== undefined) this.mastering.setStereoWidth(s.width);
    this.mastering.setStereoBypass(s.widthOff);
    this.mastering.setBandBypass(s.bandsOff);
    for (const [band, settings] of Object.entries(s.bands ?? {})) this.mastering.setBandComp(band, settings);
  }

  disconnect() {
    this.mastering.disconnect();
    [this.input, this.compressor, this.limiter].forEach(n => { try { n.disconnect(); } catch { /* already */ } });
  }
}

const COMP_PARAMS    = ['threshold', 'knee', 'ratio', 'attack', 'release'];
const LIMITER_PARAMS = ['threshold', 'release'];
function setParams(node, settings, keys) {
  for (const k of keys) if (settings[k] !== undefined) node[k].value = settings[k];
}
const getParams = (node, keys) => Object.fromEntries(keys.map(k => [k, node[k].value]));
