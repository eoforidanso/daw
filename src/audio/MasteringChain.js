// Bypassable master-bus mastering tools: stereo M/S width control and a
// 3-band multiband compressor. Spliced into engine.js's master chain between
// masterGain and the existing single-band compressor/limiter. Mirrors the
// TrackBus.js class pattern (ctx in, .input/.output nodes, tracked-link
// rebuilds) so it stays independently testable with a mock ctx.
export class MasteringChain {
  constructor(ctx) {
    this.ctx = ctx;
    this.input  = ctx.createGain();
    this.output = ctx.createGain();

    // ── Stereo width (mid/side) ───────────────────────────────
    this._stereoIn = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    this._stereoIn.connect(splitter);

    const midL = ctx.createGain(); midL.gain.value = 0.5;
    const midR = ctx.createGain(); midR.gain.value = 0.5;
    const midSum = ctx.createGain();
    splitter.connect(midL, 0);
    splitter.connect(midR, 1);
    midL.connect(midSum);
    midR.connect(midSum);

    const sideL = ctx.createGain(); sideL.gain.value = 0.5;
    const sideR = ctx.createGain(); sideR.gain.value = -0.5;
    const sideSum = ctx.createGain();
    splitter.connect(sideL, 0);
    splitter.connect(sideR, 1);
    sideL.connect(sideSum);
    sideR.connect(sideSum);

    this._widthGain = ctx.createGain();
    this._widthGain.gain.value = 1; // 0 = mono, 1 = unity stereo, up to 2 = extra wide
    sideSum.connect(this._widthGain);

    const sideInv = ctx.createGain(); sideInv.gain.value = -1;
    this._widthGain.connect(sideInv);

    const outL = ctx.createGain();
    midSum.connect(outL);
    this._widthGain.connect(outL); // Lout = mid + side

    const outR = ctx.createGain();
    midSum.connect(outR);
    sideInv.connect(outR); // Rout = mid - side

    const merger = ctx.createChannelMerger(2);
    outL.connect(merger, 0, 0);
    outR.connect(merger, 0, 1);
    this._stereoOut = merger;
    // Exposed for testing: the exact gain coefficients that make the M/S
    // matrix correct (mid=(L+R)*0.5, side=(L-R)*0.5*width, Lout=mid+side,
    // Rout=mid-side). Not used by production code paths beyond construction.
    this._stereoNodes = { splitter, midL, midR, midSum, sideL, sideR, sideSum, sideInv, outL, outR, merger };

    // ── 3-band multiband compressor (crossovers at 250Hz / 4kHz) ─
    this._bandIn = ctx.createGain();
    const lowFilter = ctx.createBiquadFilter();
    lowFilter.type = 'lowpass'; lowFilter.frequency.value = 250;
    const midHP = ctx.createBiquadFilter();
    midHP.type = 'highpass'; midHP.frequency.value = 250;
    const midLP = ctx.createBiquadFilter();
    midLP.type = 'lowpass'; midLP.frequency.value = 4000;
    const highFilter = ctx.createBiquadFilter();
    highFilter.type = 'highpass'; highFilter.frequency.value = 4000;

    this._bandIn.connect(lowFilter);
    this._bandIn.connect(midHP);
    midHP.connect(midLP);
    this._bandIn.connect(highFilter);
    this._bandFilters = { low: lowFilter, midHP, midLP, high: highFilter };

    this._bandOut = ctx.createGain();
    this._bandComps = {};
    this._bandTrims = {};
    [['low', lowFilter], ['mid', midLP], ['high', highFilter]].forEach(([name, filterNode]) => {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24;
      comp.ratio.value     = 3;
      comp.knee.value      = 6;
      comp.attack.value    = 0.005;
      comp.release.value   = 0.25;
      const trim = ctx.createGain();
      trim.gain.value = 1;
      filterNode.connect(comp);
      comp.connect(trim);
      trim.connect(this._bandOut);
      this._bandComps[name] = comp;
      this._bandTrims[name] = trim;
    });

    // ── Stage routing (bypassable, tracked-link rebuild like TrackBus) ─
    this._stereoBypassed = false;
    this._bandBypassed   = false;
    this._links = [];
    this._rebuildRouting();
  }

  _rebuildRouting() {
    this._links.forEach(([from, to]) => { try { from.disconnect(to); } catch {} });
    this._links = [];
    const link = (from, to) => { from.connect(to); this._links.push([from, to]); };
    let node = this.input;
    if (!this._stereoBypassed) { link(node, this._stereoIn); node = this._stereoOut; }
    if (!this._bandBypassed)   { link(node, this._bandIn);   node = this._bandOut; }
    link(node, this.output);
  }

  // ── Stereo width ────────────────────────────────────────────
  setStereoWidth(v) { this._widthGain.gain.value = v; }
  setStereoBypass(bypassed) { this._stereoBypassed = !!bypassed; this._rebuildRouting(); }

  // ── Multiband ───────────────────────────────────────────────
  setBandComp(band, { threshold, ratio } = {}) {
    const c = this._bandComps[band];
    if (!c) return;
    if (threshold !== undefined) c.threshold.value = threshold;
    if (ratio     !== undefined) c.ratio.value      = ratio;
  }
  setBandBypass(bypassed) { this._bandBypassed = !!bypassed; this._rebuildRouting(); }
  getBandReduction(band) { return this._bandComps[band]?.reduction ?? 0; }

  // ── Getters (let UI resync to live engine state on mount) ─────
  getStereoWidth() { return this._widthGain.gain.value; }
  isStereoBypassed() { return this._stereoBypassed; }
  isBandBypassed() { return this._bandBypassed; }
  getBandComp(band) {
    const c = this._bandComps[band];
    return c ? { threshold: c.threshold.value, ratio: c.ratio.value } : { threshold: -24, ratio: 3 };
  }

  reset() {
    this._widthGain.gain.value = 1;
    this._stereoBypassed = false;
    this._bandBypassed = false;
    Object.values(this._bandComps).forEach(c => { c.threshold.value = -24; c.ratio.value = 3; });
    this._rebuildRouting();
  }

  disconnect() {
    this._links.forEach(([from, to]) => { try { from.disconnect(to); } catch {} });
    this._links = [];
  }
}
