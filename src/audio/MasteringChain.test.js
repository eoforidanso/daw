import { describe, it, expect, beforeEach } from 'vitest';
import { MasteringChain } from './MasteringChain.js';

// Same fake-node approach as TrackBus.test.js: nodes record connect/disconnect
// calls (and channel index args, ignored) rather than processing real audio.
let nid = 0;
function fakeNode(kind) {
  const id = ++nid;
  const node = {
    kind, id,
    _out: new Set(),
    connect(dest) { node._out.add(dest); return dest; },
    disconnect(dest) {
      if (dest === undefined) node._out.clear();
      else node._out.delete(dest);
    },
    gain: { value: 0 },
    threshold: { value: 0 },
    ratio: { value: 0 },
    knee: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
    frequency: { value: 0 },
    type: null,
    reduction: 0,
  };
  return node;
}

function fakeCtx() {
  return {
    createGain: () => fakeNode('Gain'),
    createChannelSplitter: () => fakeNode('Splitter'),
    createChannelMerger: () => fakeNode('Merger'),
    createBiquadFilter: () => fakeNode('Biquad'),
    createDynamicsCompressor: () => fakeNode('Compressor'),
  };
}

const isLinked = (from, to) => from._out.has(to);

describe('MasteringChain routing', () => {
  let chain;
  beforeEach(() => { nid = 0; chain = new MasteringChain(fakeCtx()); });

  it('routes input through both stages by default', () => {
    expect(isLinked(chain.input, chain._stereoIn)).toBe(true);
    expect(isLinked(chain._stereoOut, chain._bandIn)).toBe(true);
    expect(isLinked(chain._bandOut, chain.output)).toBe(true);
  });

  it('bypassing the stereo stage skips straight to the band stage', () => {
    chain.setStereoBypass(true);
    expect(isLinked(chain.input, chain._bandIn)).toBe(true);
    expect(isLinked(chain.input, chain._stereoIn)).toBe(false);
  });

  it('bypassing the band stage routes stereo output straight to the chain output', () => {
    chain.setBandBypass(true);
    expect(isLinked(chain._stereoOut, chain.output)).toBe(true);
    expect(isLinked(chain._stereoOut, chain._bandIn)).toBe(false);
  });

  it('bypassing both stages is a direct input -> output passthrough', () => {
    chain.setStereoBypass(true);
    chain.setBandBypass(true);
    expect(isLinked(chain.input, chain.output)).toBe(true);
  });

  it('un-bypassing restores the full chain', () => {
    chain.setStereoBypass(true);
    chain.setStereoBypass(false);
    expect(isLinked(chain.input, chain._stereoIn)).toBe(true);
    expect(isLinked(chain.input, chain.output)).toBe(false);
  });
});

describe('MasteringChain stereo M/S math', () => {
  let chain;
  beforeEach(() => { nid = 0; chain = new MasteringChain(fakeCtx()); });

  it('splits L/R into mid=(L+R)*0.5 summed from both channels', () => {
    const { splitter, midL, midR, midSum } = chain._stereoNodes;
    expect(isLinked(splitter, midL)).toBe(true);
    expect(isLinked(splitter, midR)).toBe(true);
    expect(midL.gain.value).toBe(0.5);
    expect(midR.gain.value).toBe(0.5);
    expect(isLinked(midL, midSum)).toBe(true);
    expect(isLinked(midR, midSum)).toBe(true);
  });

  it('splits L/R into side=(L-R)*0.5 via an inverted right-channel gain', () => {
    const { splitter, sideL, sideR, sideSum } = chain._stereoNodes;
    expect(isLinked(splitter, sideL)).toBe(true);
    expect(isLinked(splitter, sideR)).toBe(true);
    expect(sideL.gain.value).toBe(0.5);
    expect(sideR.gain.value).toBe(-0.5); // inverted -> subtraction when summed
    expect(isLinked(sideL, sideSum)).toBe(true);
    expect(isLinked(sideR, sideSum)).toBe(true);
  });

  it('recombines as Lout = mid + side*width and Rout = mid - side*width', () => {
    const { midSum, sideInv, outL, outR } = chain._stereoNodes;
    expect(isLinked(midSum, outL)).toBe(true);
    expect(isLinked(chain._widthGain, outL)).toBe(true); // +side
    expect(midSum.gain).toBeDefined();
    expect(isLinked(midSum, outR)).toBe(true);
    expect(isLinked(sideInv, outR)).toBe(true); // -side, via the -1 inverter
    expect(sideInv.gain.value).toBe(-1);
  });

  it('at width=1 (default) the matrix is a true identity: coefficients cancel to Lout=L, Rout=R', () => {
    // mid = (L+R)*0.5, side = (L-R)*0.5. Lout = mid+side = L. Rout = mid-side = R.
    // The coefficients above (0.5/0.5/0.5/-0.5/-1) are exactly what makes this
    // algebraic identity hold; this test pins those exact values.
    expect(chain._widthGain.gain.value).toBe(1);
  });

  it('setStereoWidth(0) zeroes the side signal, collapsing Lout=Rout=mid (mono)', () => {
    chain.setStereoWidth(0);
    expect(chain._widthGain.gain.value).toBe(0);
  });

  it('setStereoWidth scales beyond unity for an extra-wide image', () => {
    chain.setStereoWidth(1.8);
    expect(chain._widthGain.gain.value).toBe(1.8);
  });
});

describe('MasteringChain multiband compressor', () => {
  let chain;
  beforeEach(() => { nid = 0; chain = new MasteringChain(fakeCtx()); });

  it('splits into low/mid/high bands via lowpass, bandpass (HP+LP in series), and highpass', () => {
    const { low, midHP, midLP, high } = chain._bandFilters;
    expect(low.type).toBe('lowpass');
    expect(low.frequency.value).toBe(250);
    expect(midHP.type).toBe('highpass');
    expect(midHP.frequency.value).toBe(250);
    expect(midLP.type).toBe('lowpass');
    expect(midLP.frequency.value).toBe(4000);
    expect(isLinked(midHP, midLP)).toBe(true); // series HP->LP forms the mid bandpass
    expect(high.type).toBe('highpass');
    expect(high.frequency.value).toBe(4000);
  });

  it('feeds all three bands from the same input in parallel', () => {
    const { low, midHP, high } = chain._bandFilters;
    expect(isLinked(chain._bandIn, low)).toBe(true);
    expect(isLinked(chain._bandIn, midHP)).toBe(true);
    expect(isLinked(chain._bandIn, high)).toBe(true);
  });

  it('updates a single band\'s threshold/ratio without touching the others', () => {
    chain.setBandComp('low', { threshold: -30, ratio: 6 });
    expect(chain._bandComps.low.threshold.value).toBe(-30);
    expect(chain._bandComps.low.ratio.value).toBe(6);
    expect(chain._bandComps.mid.threshold.value).toBe(-24); // untouched default
    expect(chain._bandComps.high.ratio.value).toBe(3); // untouched default
  });

  it('ignores an unknown band name without throwing', () => {
    expect(() => chain.setBandComp('sub', { threshold: -10 })).not.toThrow();
  });

  it('getBandReduction reads the live .reduction value per band', () => {
    chain._bandComps.mid.reduction = -6.4;
    expect(chain.getBandReduction('mid')).toBe(-6.4);
    expect(chain.getBandReduction('sub')).toBe(0); // unknown band defaults to 0
  });
});

describe('MasteringChain teardown', () => {
  it('disconnect() clears all tracked stage-routing links', () => {
    const chain = new MasteringChain(fakeCtx());
    expect(isLinked(chain.input, chain._stereoIn)).toBe(true);
    chain.disconnect();
    expect(isLinked(chain.input, chain._stereoIn)).toBe(false);
    expect(chain._links).toEqual([]);
  });
});

describe('MasteringChain getters (UI resync on remount)', () => {
  let chain;
  beforeEach(() => { nid = 0; chain = new MasteringChain(fakeCtx()); });

  it('getters reflect setters, so a remounted UI can read true live state instead of hardcoded defaults', () => {
    chain.setStereoWidth(1.5);
    chain.setStereoBypass(true);
    chain.setBandComp('mid', { threshold: -18, ratio: 6 });
    chain.setBandBypass(true);

    expect(chain.getStereoWidth()).toBe(1.5);
    expect(chain.isStereoBypassed()).toBe(true);
    expect(chain.isBandBypassed()).toBe(true);
    expect(chain.getBandComp('mid')).toEqual({ threshold: -18, ratio: 6 });
  });

  it('getBandComp falls back to defaults for an unknown band', () => {
    expect(chain.getBandComp('sub')).toEqual({ threshold: -24, ratio: 3 });
  });

  it('reset() restores default width/bypass/band params and re-links the full chain', () => {
    chain.setStereoWidth(1.8);
    chain.setStereoBypass(true);
    chain.setBandBypass(true);
    chain.setBandComp('low', { threshold: -10, ratio: 8 });

    chain.reset();

    expect(chain.getStereoWidth()).toBe(1);
    expect(chain.isStereoBypassed()).toBe(false);
    expect(chain.isBandBypassed()).toBe(false);
    expect(chain.getBandComp('low')).toEqual({ threshold: -24, ratio: 3 });
    // Both stages should be back in the routing after reset (mirrors the
    // "un-bypassing restores the full chain" assertion above).
    expect(isLinked(chain.input, chain._stereoIn)).toBe(true);
    expect(isLinked(chain._stereoOut, chain._bandIn)).toBe(true);
    expect(isLinked(chain._bandOut, chain.output)).toBe(true);
  });
});
