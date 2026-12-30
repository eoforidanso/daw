import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { automationLost, Bouncer, LEAD_SEC, renderSong } from './Bouncer.js';
import { StemExport } from './StemExport.js';
import { instrumentForProgram, INSTRUMENTS, playDrum, playVoice, trackInstrument } from './instruments.js';
import { playClicks, playSteps, stepHit } from './sequence.js';
import { applyModSlots } from './AutomationEngine.js';
import { createEffect, mixEffects, mixEffectSwitch } from './effects.js';
import { WarpEngine } from './WarpEngine.js';
import '../plugins/index.js';

// A stand-in audio context: every node records what it was told, nothing is rendered.
let made;
class FakeContext {
  constructor(channels, length, sampleRate) { Object.assign(this, { sampleRate, length, currentTime: 0, destination: {} }); made = []; }
  createBuffer(numberOfChannels, length, sampleRate) {
    return { numberOfChannels, length, sampleRate, getChannelData: () => new Float32Array(8) };
  }
  createPeriodicWave() { return {}; }
  async startRendering() { return this.createBuffer(2, 8, this.sampleRate); }
}
const param = () => {
  const p = { value: 0, log: [] };
  for (const m of ['setValueAtTime', 'setTargetAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime']) p[m] = (...a) => p.log.push([m, ...a]);
  return p;
};
for (const kind of ['Gain', 'Oscillator', 'BiquadFilter', 'BufferSource', 'DynamicsCompressor', 'Convolver', 'Delay', 'WaveShaper', 'StereoPanner', 'Analyser', 'ChannelSplitter', 'ChannelMerger']) {
  FakeContext.prototype[`create${kind}`] = () => {
    const node = {
      kind, fftSize: 512, to_: [], connect(n) { this.to_.push(n); }, disconnect() {}, setPeriodicWave() {},
      start(t) { this.from = t; }, stop(t) { this.to = t; },
    };
    for (const k of ['gain', 'frequency', 'detune', 'Q', 'pan', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release', 'playbackRate']) node[k] = param();
    made.push(node);
    return node;
  };
}

const notes = [[60, 0, 1, 100], [64, 1, 2, 50], [67, 3, 4, 127]]
  .map(([pitch, startBeat, durationBeats, velocity], i) => ({ id: i, pitch, startBeat, durationBeats, velocity }));
const clip  = { id: 'c', type: 'midi', trackId: 6, startBeat: 0, durationBeats: 8, notes };
const lead  = { id: 6, name: 'LEAD', type: 'synth', volume: 80, pan: 0, mute: false, solo: false };
const other = { ...lead, id: 7, name: 'PAD' };
const state = { bpm: 120, steps: {}, clips: [clip], tracks: [lead] };
const starts = () => made.filter(n => n.kind === 'Oscillator' && n.frequency.value > 20).map(n => n.from);

beforeEach(() => vi.stubGlobal('OfflineAudioContext', FakeContext));
afterEach(() => vi.unstubAllGlobals());

describe('WAV rendering', () => {
  it('plays the written pitch, length and velocity', async () => {
    await renderSong(state, { numBars: 8 });
    const oscs = made.filter(n => n.kind === 'Oscillator').filter((_, i) => i % 2 === 0); // the synth has two per note
    expect(oscs.map(o => Math.round(o.frequency.value))).toEqual([262, 330, 392]);
    const held = oscs.map(o => o.to - o.from);
    expect(held[1] - held[0]).toBeCloseTo(0.5);
    expect(held[2] - held[1]).toBeCloseTo(1);
    const peaks = made.filter(n => n.kind === 'Gain').map(n => n.gain.log.find(l => l[0] === 'setTargetAtTime')?.[1]).filter(Boolean);
    expect(peaks[1] / peaks[0]).toBeCloseTo(0.5);
    expect(peaks[2] / peaks[0]).toBeCloseTo(1.27);
  });

  it('repeats a short song to fill the chosen length, as playback does, and stops there', async () => {
    await renderSong(state, { numBars: 16 });
    expect(starts()).toHaveLength(12);
    await renderSong({ ...state, clips: [clip, { ...clip, startBeat: 16 }] }, { numBars: 4 });
    expect(starts()).toHaveLength(6);
  });

  it('uses the mixer: volume, pan, EQ, effects, plugins and mastering', async () => {
    const mix = {
      tracks: { 6: { eq: { low: 6, mid: 0, high: -3 }, inserts: [null, { type: 'DLY', params: { time: 0.5 } }], plugins: [{ pluginId: 'void.eq', params: { midGain: 9 } }] } },
      master: { comp: { threshold: -30 }, limiter: { threshold: -4 }, width: 1.5 },
    };
    await renderSong({ ...state, tracks: [{ ...lead, volume: 40, pan: -50 }], mix }, { numBars: 8 });
    const gains = made.map(n => n.gain.value);
    expect(gains).toEqual(expect.arrayContaining([0.4, 6, -3, 9, 1.5]));
    expect(made.find(n => n.kind === 'StereoPanner').pan.value).toBe(-0.5);
    expect(made.find(n => n.kind === 'Delay').delayTime.value).toBe(0.5);
    expect(made.filter(n => n.kind === 'DynamicsCompressor').map(n => n.threshold.value)).toEqual(expect.arrayContaining([-30, -4]));
  });

  it('leaves out muted tracks and everything but a soloed one', async () => {
    const clips = [clip, { ...clip, id: 'd', trackId: 7 }];
    await renderSong({ ...state, clips, tracks: [lead, { ...other, mute: true }] }, { numBars: 8 });
    expect(starts()).toHaveLength(6);
    await renderSong({ ...state, clips, tracks: [lead, { ...other, solo: true }] }, { numBars: 8 });
    expect(starts()).toHaveLength(6);
  });

  it('includes recorded audio and the arpeggiator', async () => {
    const audio = { id: 'a', type: 'audio', trackId: 6, startBeat: 4, durationBeats: 4, audioBuffer: { duration: 2 } };
    await renderSong({ ...state, clips: [audio], arp: { enabled: true, notes: [60, 64], rate: '1/4', gate: 0.5, trackId: 6 } }, { numBars: 1 });
    expect(starts()).toHaveLength(8);
    await renderSong({ ...state, clips: [audio] }, { numBars: 2 });
    expect(made.find(n => n.kind === 'BufferSource').from).toBe(LEAD_SEC + 2);
  });

  it('says when this browser cannot render automation', () => {
    const autoLanes = [{ trackId: 6, param: 'volume', points: [{ beat: 0, value: 10 }] }];
    expect(automationLost(state)).toBe(false);
    expect(automationLost({ ...state, autoLanes })).toBe(true);
  });

  it('gives each stem only its own track and a file name of its own', async () => {
    const files = [];
    vi.spyOn(Bouncer, 'download').mockImplementation((_, name) => files.push(name));
    const tracks = [lead, { ...other, name: 'LEAD' }, { ...other, id: 8, name: 'EMPTY' }];
    await StemExport.export({ ...state, tracks, clips: [clip, { ...clip, id: 'd', trackId: 7 }] }, { numBars: 8 });
    expect(files).toEqual(['stem-lead.wav', 'stem-lead-2.wav']);
    expect(starts()).toHaveLength(6);
  });
});

describe('controls that shape the whole mix', () => {
  const kinds = (kind) => made.filter(n => n.kind === kind);

  it('uses the master volume and master EQ, but not in stems', async () => {
    const mix = { master: { volume: 30, eq: { lm: { freq: 640, gain: -7 } } } };
    const cut = () => made.some(n => n.frequency.value === 640 && n.gain.value === -7);
    await renderSong({ ...state, mix }, { numBars: 1 });
    expect(cut()).toBe(true);
    expect(kinds('Gain').some(n => n.gain.value === 0.3)).toBe(true);
    await renderSong({ ...state, mix }, { numBars: 1, trackIds: [6], mastering: false });
    expect(cut()).toBe(false);
    expect(kinds('Gain').some(n => n.gain.value === 0.3)).toBe(false);
  });

  it('adds the EFFECTS tab only when an effect is on', async () => {
    const knobs = { reverbMix: 30, reverbSize: 70, delayTime: 25, delayFeedback: 40, delayMix: 20 };
    await renderSong({ ...state, synthParams: knobs }, { numBars: 1 });
    expect(kinds('Delay')).toHaveLength(0);
    await renderSong({ ...state, synthParams: { ...knobs, delayOn: true } }, { numBars: 1 });
    expect(kinds('Delay')[0].delayTime.value).toBe(0.5);
    expect(mixEffects({ ...knobs, reverbOn: true, delayOn: true }).map(e => e.type)).toEqual(['DLY', 'REV']);
    expect([mixEffectSwitch('delayMix'), mixEffectSwitch('filterCutoff')]).toEqual(['delayOn', undefined]);
  });

  it('ducks a track under another, even in a stem where the other is not heard', async () => {
    const clips = [clip, { ...clip, id: 'd', trackId: 7 }];
    const mix = { sidechain: { 6: 7 } };
    await renderSong({ ...state, clips, tracks: [lead, other], mix }, { numBars: 8 });
    expect(kinds('WaveShaper')).toHaveLength(1);
    await renderSong({ ...state, clips, tracks: [lead, other], mix }, { numBars: 8, trackIds: [6] });
    expect(kinds('WaveShaper')).toHaveLength(1);
    expect(starts()).toHaveLength(12);
    await renderSong({ ...state, clips, tracks: [lead, other], mix }, { numBars: 8, trackIds: [7] });
    expect(starts()).toHaveLength(6);
  });
});

describe('time signature and metronome', () => {
  it('plays shorter bars in 3/4 and 6/8', async () => {
    const steps = { KICK: Array.from({ length: 16 }, (_, i) => i === 0) };
    const kicks = async (timeSig) => {
      await renderSong({ ...state, clips: [], steps, mix: { feel: { timeSig } } }, { numBars: 4 });
      return made.filter(n => n.kind === 'Oscillator').map(n => n.from - LEAD_SEC);
    };
    expect(await kicks('4/4')).toEqual([0, 2, 4, 6]);
    expect(await kicks('3/4')).toEqual([0, 1.5, 3, 4.5]);
    expect(await kicks('6/8')).toEqual([0, 1.5, 3, 4.5]);
  });

  it('clicks on every beat, and says which step the grid is on', () => {
    const ctx = new FakeContext(2, 1, 44100), timeOf = (b) => b;
    playClicks(0, 4, { ctx, dest: {}, timeSig: '3/4', timeOf });
    expect(made.filter(n => n.kind === 'Oscillator').map(n => n.from)).toEqual([0, 1, 2, 3]);
    const seen = [];
    playSteps({ tracks: [], feel: { timeSig: '3/4' } }, 2.5, 3.5, { ctx, loop: 24, timeOf, destFor: () => ({}), onStep: (i) => seen.push(i) });
    expect(seen).toEqual([10, 11, 0, 1]);
  });
});

describe('warp markers', () => {
  const at = (markers, beat, natural) => WarpEngine.getPlayback(markers, beat, 120, natural);
  it('meets each marker on its beat and runs at the clip’s own speed after the last', () => {
    const markers = [{ beatTime: 4, audioTime: 1 }, { beatTime: 2, audioTime: 2 }].map((m, i) => ({ ...m, audioTime: i ? 0.5 : 2.5 }));
    expect(at(markers, 0)).toEqual({ audioTime: 0, playbackRate: 0.5 });
    expect(at(markers, 2).audioTime).toBeCloseTo(0.5);
    expect(at(markers, 3).audioTime).toBeCloseTo(1.5);
    expect(at(markers, 4)).toEqual({ audioTime: 2.5, playbackRate: 1 });
    expect(at([], 2, 1.5)).toEqual({ audioTime: 1.5, playbackRate: 1.5 });
  });
});

describe('mod matrix', () => {
  const bus = () => ({ set: {}, setVolume(v) { this.set.volume = v; }, setEQ(b, v) { this.set[b] = v; }, setPan(v) { this.set.pan = v; }, getInsert: () => null, getLevel: () => 0.5 });
  const run = (slot, velocityOf) => {
    const b = bus();
    applyModSlots([{ enabled: true, destTrackId: '6', depth: 50, sourceRate: 1, ...slot }], 0.25, { getBus: () => b }, velocityOf);
    return b.set;
  };
  it('moves any setting, from any source', () => {
    expect(run({ sourceType: 'LFO_SINE', destParam: 'eqLow' }).low).toBeCloseTo(9);
    expect(run({ sourceType: 'ENV_FOLLOW', destParam: 'eqHigh' }).high).toBeCloseTo(4.5);
    expect(run({ sourceType: 'VELOCITY', destParam: 'pan' }, () => 127).pan).toBeCloseTo(50);
  });
});

describe('synth knobs', () => {
  const play = (synthParams) => {
    playVoice(new FakeContext(2, 1, 44100), {}, { instrument: 'synth', pitch: 69, time: 0, duration: 1, synthParams });
    return made.filter(n => n.kind === 'Oscillator');
  };
  it('shifts octaves and levels, and leaves old projects as they were', () => {
    expect(play({}).map(o => o.frequency.value)).toEqual([440, 440]);
    expect(play({ osc1Oct: 1, osc2Oct: -1 }).map(o => o.frequency.value)).toEqual([880, 220]);
    play({ osc2Level: 80 });
    expect(made.some(n => n.kind === 'Gain' && n.gain.value === 0.8)).toBe(true);
  });
  it('adds the LFO only once it has a target', () => {
    expect(play({ lfoRate: 50, lfoDepth: 30 })).toHaveLength(2);
    for (const lfoTarget of ['filter', 'pitch', 'amp']) {
      const [a, , lfo] = play({ lfoTarget, lfoDepth: 50, lfoShape: 'square' });
      expect(lfo.type).toBe('square');
      const goesTo = lfo.to_[0].to_;
      expect(goesTo).not.toContain(undefined);
      expect(goesTo.includes(a.detune)).toBe(lfoTarget === 'pitch');
    }
  });
});

describe('instruments', () => {
  it('has a sound for every General MIDI program', () => {
    const ids = INSTRUMENTS.map(i => i.id);
    for (let p = 0; p < 128; p++) expect(ids).toContain(instrumentForProgram(p));
    expect([0, 25, 33, 40, 56, 73].map(instrumentForProgram)).toEqual(['piano', 'guitar', 'bass', 'strings', 'brass', 'flute']);
  });

  it('names a program that comes back as the same instrument, so a .mid export keeps the sound', () => {
    for (const { id, program } of INSTRUMENTS) if (id !== 'synth') expect(instrumentForProgram(program)).toBe(id);
  });

  it("prefers the track's own choice, then the file's program, then the synth", () => {
    expect(trackInstrument({ voice: 'organ' }, { program: 0 })).toBe('organ');
    expect(trackInstrument({}, { program: 0 })).toBe('piano');
    expect(trackInstrument({}, {})).toBe('synth');
  });

  it('gives every instrument an ending, however short the note', () => {
    const ctx = new FakeContext(2, 8, 44100);
    for (const { id } of INSTRUMENTS) {
      const { sources } = playVoice(ctx, {}, { instrument: id, pitch: 60, time: 1, duration: 0.01 });
      for (const s of sources) expect(s.to).toBeGreaterThan(s.from);
    }
  });

  it('closes the open hat when the closed one is played', () => {
    const ctx = new FakeContext(2, 8, 44100), kit = {};
    const open = playDrum(ctx, kit, 'OPEN HAT', 1);
    playDrum(ctx, kit, 'HI-HAT', 1.2);
    expect(open.amp.gain.log).toEqual([['setTargetAtTime', 0, 1.2, 0.008]]);
  });
});

describe('Beat Grid steps', () => {
  const on = (i) => Array.from({ length: 16 }, (_, s) => s === i);
  it('follows velocity, chance and swing', () => {
    const grid = { steps: { KICK: on(1) }, stepVels: { KICK: Array(16).fill(60) }, stepProbs: { KICK: Array(16).fill(50) }, feel: { swing: 50 } };
    expect(stepHit('KICK', 0, grid, () => 0)).toBe(null);
    expect(stepHit('KICK', 1, grid, () => 0.4)).toEqual({ offset: 0.25, velocity: 60 });
    expect(stepHit('KICK', 1, grid, () => 0.6)).toBe(null);
  });
  it('morphs towards the other pattern', () => {
    const grid = { steps: { KICK: on(0) }, morph: { amount: 30, targetSteps: { KICK: on(4) } } };
    expect(stepHit('KICK', 4, grid, () => 0.2)).not.toBe(null);
    expect(stepHit('KICK', 4, grid, () => 0.4)).toBe(null);
    expect(stepHit('KICK', 0, grid, () => 0.8)).toBe(null);
  });
});

it('distortion, bitcrusher and tape turn silence into silence', () => {
  const ctx = new FakeContext(2, 1, 44100);
  for (const type of ['DIST', 'BIT', 'TAPE']) {
    createEffect(ctx, type).update(type === 'BIT' ? 'bits' : 'drive', 0.6);
    const { curve } = made.filter(n => n.kind === 'WaveShaper').pop();
    const middle = (curve.length - 1) / 2; // where an input of 0 is read from
    expect(curve[Math.floor(middle)] + curve[Math.ceil(middle)]).toBeCloseTo(0);
  }
});
