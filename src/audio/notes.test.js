import { afterEach, describe, it, expect, vi } from 'vitest';
import { occurrences, songBeats, noteGain } from './notes.js';
import { Bouncer } from './Bouncer.js';
import { StemExport } from './StemExport.js';

const notes = [[60, 0, 1, 100], [64, 1, 2, 50], [67, 3, 4, 127]]
  .map(([pitch, startBeat, durationBeats, velocity], i) => ({ id: i, pitch, startBeat, durationBeats, velocity }));
const clip = { id: 'c', type: 'midi', trackId: 6, startBeat: 0, durationBeats: 8, notes };

describe('song length', () => {
  it('is 8 bars for a new project and the whole song, in full bars, for a longer one', () => {
    expect(songBeats([])).toBe(32);
    expect(songBeats([clip])).toBe(32);
    expect(songBeats([{ ...clip, startBeat: 96 }])).toBe(104);
    expect(songBeats([{ startBeat: 0, durationBeats: 4, notes: [{ startBeat: 40, durationBeats: 1 }] }])).toBe(44);
  });
});

describe('occurrences', () => {
  // The scheduler asks for back-to-back windows; whatever their size, every note plays once per loop.
  it('plays every note exactly once per loop, on or off the grid', () => {
    const starts = [0, 0.1, 0.24, 7.77, 40.013, 63.99];
    const played = starts.map(() => 0);
    for (let from = 0; from < 128; from += 0.0371) {
      starts.forEach((b, i) => { played[i] += occurrences(b, from, Math.min(128, from + 0.0371), 64).length; });
    }
    expect(played).toEqual(starts.map(() => 2));
  });
});

describe('WAV rendering', () => {
  afterEach(() => vi.unstubAllGlobals());

  function render() {
    const voices = [], peaks = [];
    const param = (log) => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime(v) { log?.push(v); } });
    const node = (log) => ({
      connect() {}, gain: param(log), frequency: param(), detune: param(), Q: param(), threshold: param(), knee: param(),
      ratio: param(), attack: param(), release: param(), start(t) { this.t = t; }, stop(t) { this.end = t; },
    });
    const buffer = { getChannelData: () => new Float32Array(1), numberOfChannels: 2, sampleRate: 44100, length: 1 };
    vi.stubGlobal('OfflineAudioContext', class {
      sampleRate = 44100;
      createGain() { return node(peaks); }
      createOscillator() { const o = node(); voices.push(o); return o; }
      createDynamicsCompressor() { return node(); }
      createConvolver() { return node(); }
      createBiquadFilter() { return node(); }
      createBuffer() { return buffer; }
      async startRendering() { return buffer; }
    });
    vi.stubGlobal('document', { createElement: () => ({ click() {} }) });
    vi.stubGlobal('URL', { createObjectURL: () => 'x', revokeObjectURL() {} });
    return { voices, peaks };
  }
  const state = { bpm: 120, steps: {}, clips: [clip], tracks: [{ id: 6, name: 'LEAD' }] };

  it.each([
    ['full mix', () => Bouncer.bounce(state, { numBars: 8 })],
    ['stems',    () => StemExport.export(state, { numBars: 8 })],
  ])('%s plays the written pitch, length and velocity', async (_, run) => {
    const { voices, peaks } = render();
    await run();
    const first = voices.filter((_, i) => i % 2 === 0); // two oscillators per note
    expect(first.map(v => Math.round(v.frequency.value))).toEqual([262, 330, 392]);
    const held = first.map(v => v.end - v.t);
    expect(held[1] - held[0]).toBeCloseTo(0.5);
    expect(held[2] - held[1]).toBeCloseTo(1);
    const attacks = peaks.filter((_, i) => i % 3 === 0);
    expect(attacks[1] / attacks[0]).toBeCloseTo(0.5);
    expect(attacks[2] / attacks[0]).toBeCloseTo(1.27);
  });

  it('leaves out notes after the chosen length instead of letting them into the tail', async () => {
    const { voices } = render();
    await Bouncer.bounce({ ...state, clips: [clip, { ...clip, startBeat: 16 }] }, { numBars: 4 });
    expect(voices).toHaveLength(6);
  });

  it('keeps velocity 100, the default, at full level', () => expect(noteGain({})).toBe(1));
});
