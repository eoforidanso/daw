import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { automationLost, Bouncer, renderSong } from './Bouncer.js';
import { StemExport } from './StemExport.js';
import { instrumentForProgram, INSTRUMENTS, playDrum, playVoice, trackInstrument } from './instruments.js';
import { stepHit } from './sequence.js';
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
      kind, fftSize: 512, connect() {}, disconnect() {}, setPeriodicWave() {},
      start(t) { this.from = t; }, stop(t) { this.to = t; },
    };
    for (const k of ['gain', 'frequency', 'detune', 'Q', 'pan', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release']) node[k] = param();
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
    const audio = { id: 'a', type: 'audio', trackId: 6, startBeat: 4, durationBeats: 4, audioBuffer: {} };
    await renderSong({ ...state, clips: [audio], arp: { enabled: true, notes: [60, 64], rate: '1/4', gate: 0.5, trackId: 6 } }, { numBars: 1 });
    expect(starts()).toHaveLength(8);
    await renderSong({ ...state, clips: [audio] }, { numBars: 2 });
    expect(made.find(n => n.kind === 'BufferSource').from).toBe(2);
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
