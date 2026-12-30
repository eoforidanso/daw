import { describe, it, expect } from 'vitest';
import { interpolate, morphAt, applyAutomation, applyClipAutomation } from './AutomationEngine.js';

function fakeBus() {
  const calls = { setVolume: [], setPan: [], setEQ: [], fxUpdates: [] };
  const inserts = {};
  return {
    calls,
    setVolume: (v) => calls.setVolume.push(v),
    setPan:    (v) => calls.setPan.push(v),
    setEQ:     (band, v) => calls.setEQ.push([band, v]),
    getInsert: (slot) => inserts[slot] ?? null,
    _addInsert(slot) {
      const updates = [];
      inserts[slot] = { update: (key, val) => updates.push([key, val]), updates };
      return inserts[slot];
    },
  };
}

function fakeEngine(busesById) {
  return { getBus: (id) => busesById[id] ?? null };
}

describe('interpolate', () => {
  it('clamps to the first point before the range starts', () => {
    expect(interpolate([{ beat: 4, value: 50 }, { beat: 8, value: 100 }], 2)).toBe(50);
  });

  it('clamps to the last point after the range ends', () => {
    expect(interpolate([{ beat: 4, value: 50 }, { beat: 8, value: 100 }], 10)).toBe(100);
  });

  it('linearly interpolates between two points', () => {
    expect(interpolate([{ beat: 4, value: 50 }, { beat: 8, value: 100 }], 6)).toBe(75);
  });

  it('sorts unsorted input before interpolating', () => {
    expect(interpolate([{ beat: 8, value: 100 }, { beat: 4, value: 50 }], 6)).toBe(75);
  });

  it('returns null for an empty points array', () => {
    expect(interpolate([], 6)).toBeNull();
  });
});

describe('applyAutomation (track-level)', () => {
  it('applies an interpolated volume value to the correct track bus', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 1: bus });
    const lanes = [{ trackId: 1, param: 'volume', points: [{ beat: 0, value: 20 }, { beat: 4, value: 80 }] }];
    applyAutomation(lanes, 2, engine);
    expect(bus.calls.setVolume).toEqual([50]);
  });

  it('ignores lanes for a track whose bus does not exist', () => {
    const engine = fakeEngine({}); // no buses registered
    const lanes = [{ trackId: 99, param: 'volume', points: [{ beat: 0, value: 20 }] }];
    expect(() => applyAutomation(lanes, 0, engine)).not.toThrow();
  });

  it('reads the global "morph" param separately instead of routing it to a bus', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 1: bus });
    const lanes = [{ param: 'morph', points: [{ beat: 0, value: 30 }, { beat: 4, value: 70 }] }];
    applyAutomation(lanes, 2, engine);
    expect(morphAt(lanes, 2)).toBe(50);
    expect(morphAt([], 2)).toBe(null);
    expect(bus.calls.setVolume).toEqual([]);
  });

  it('routes fx:slot:key lanes to the insert at that slot, scaled to its native range', () => {
    const bus = fakeBus();
    const insert = bus._addInsert(1);
    const engine = fakeEngine({ 1: bus });
    const lanes = [{ trackId: 1, param: 'fx:1:time', points: [{ beat: 0, value: 50 }] }];
    applyAutomation(lanes, 0, engine);
    expect(insert.updates).toEqual([['time', 1]]); // 50/100 * 2s = 1s
  });
});

describe('applyClipAutomation', () => {
  it('applies clip-local interpolation only while the transport beat is inside the clip', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 5: bus });
    const clips = [{
      trackId: 5, startBeat: 8, durationBeats: 4,
      automation: [{ param: 'volume', points: [{ beat: 0, value: 100 }, { beat: 4, value: 0 }] }],
    }];
    applyClipAutomation(clips, 10, engine); // absolute beat 10 -> clip-local beat 2 -> midpoint
    expect(bus.calls.setVolume).toEqual([50]);
  });

  it('does not apply before the clip starts', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 5: bus });
    const clips = [{
      trackId: 5, startBeat: 8, durationBeats: 4,
      automation: [{ param: 'volume', points: [{ beat: 0, value: 100 }] }],
    }];
    applyClipAutomation(clips, 7.9, engine);
    expect(bus.calls.setVolume).toEqual([]);
  });

  it('does not apply at or after the clip ends (half-open interval)', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 5: bus });
    const clips = [{
      trackId: 5, startBeat: 8, durationBeats: 4,
      automation: [{ param: 'volume', points: [{ beat: 0, value: 100 }] }],
    }];
    applyClipAutomation(clips, 12, engine); // startBeat + durationBeats == 12, exclusive end
    expect(bus.calls.setVolume).toEqual([]);
  });

  it('skips clips with no automation lanes', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 5: bus });
    const clips = [{ trackId: 5, startBeat: 0, durationBeats: 4, automation: [] }];
    applyClipAutomation(clips, 1, engine);
    expect(bus.calls.setVolume).toEqual([]);
  });

  it('applies multiple simultaneously-playing clips on different tracks independently', () => {
    const busA = fakeBus();
    const busB = fakeBus();
    const engine = fakeEngine({ 1: busA, 2: busB });
    const clips = [
      { trackId: 1, startBeat: 0, durationBeats: 4, automation: [{ param: 'volume', points: [{ beat: 0, value: 10 }] }] },
      { trackId: 2, startBeat: 0, durationBeats: 4, automation: [{ param: 'pan', points: [{ beat: 0, value: -20 }] }] },
    ];
    applyClipAutomation(clips, 1, engine);
    expect(busA.calls.setVolume).toEqual([10]);
    expect(busB.calls.setPan).toEqual([-20]);
  });
});

describe('applyAutomation + applyClipAutomation precedence', () => {
  it('clip automation overrides track automation for the same param when both run in sequence', () => {
    const bus = fakeBus();
    const engine = fakeEngine({ 1: bus });
    const trackLanes = [{ trackId: 1, param: 'volume', points: [{ beat: 0, value: 20 }] }];
    const clips = [{
      trackId: 1, startBeat: 0, durationBeats: 4,
      automation: [{ param: 'volume', points: [{ beat: 0, value: 90 }] }],
    }];
    // Mirrors the scheduler's call order: track automation first, then clip automation.
    applyAutomation(trackLanes, 0, engine);
    applyClipAutomation(clips, 0, engine);
    expect(bus.calls.setVolume).toEqual([20, 90]); // last call (90) wins on the real GainNode
  });
});
