import { describe, it, expect } from 'vitest';
import { isAudible, occurrences, songBeats, noteGain } from './notes.js';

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

it('keeps velocity 100, the default, at full level', () => expect(noteGain({})).toBe(1));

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

describe('mute and solo', () => {
  const a = { mute: false, solo: false }, b = { mute: false, solo: true }, c = { mute: true, solo: true };
  it('plays only soloed tracks once one is soloed, and never a muted one', () => {
    expect(isAudible(a, [a])).toBe(true);
    expect([a, b, c].map(t => isAudible(t, [a, b, c]))).toEqual([false, true, false]);
  });
});
