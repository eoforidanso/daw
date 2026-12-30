// Manages automation lane data and applies interpolated values to track buses.

let _ptId = 1;
export const mkPtId = () => `pt${_ptId++}`;

export const AUTO_PARAMS = {
  volume:        { label: 'VOLUME',       min: 0,   max: 100, color: 'var(--accent-cyan)'    },
  pan:           { label: 'PAN',          min: -50, max: 50,  color: 'var(--accent-purple)'  },
  eqLow:         { label: 'EQ LOW',       min: -18, max: 18,  color: 'var(--accent-orange)'  },
  eqMid:         { label: 'EQ MID',       min: -18, max: 18,  color: 'var(--accent-yellow)'  },
  eqHigh:        { label: 'EQ HIGH',      min: -18, max: 18,  color: 'var(--accent-blue)'    },
  // ── Insert FX params (slot:key, values 0–100 scaled internally) ──
  'fx:0:mix':    { label: 'REVERB MIX',   min: 0,   max: 100, color: '#4a9eff', group: 'FX'  },
  'fx:0:size':   { label: 'REVERB SIZE',  min: 0,   max: 100, color: '#4a9eff', group: 'FX'  },
  'fx:1:mix':    { label: 'DELAY MIX',    min: 0,   max: 100, color: '#00d4b4', group: 'FX'  },
  'fx:1:time':   { label: 'DELAY TIME',   min: 0,   max: 100, color: '#00d4b4', group: 'FX'  },
  'fx:1:feedback':{ label: 'DELAY FB',    min: 0,   max: 95,  color: '#00d4b4', group: 'FX'  },
  'fx:2:drive':  { label: 'DIST DRIVE',   min: 0,   max: 100, color: '#ff6b35', group: 'FX'  },
  'fx:2:mix':    { label: 'DIST MIX',     min: 0,   max: 100, color: '#ff6b35', group: 'FX'  },
  'fx:3:mix':    { label: 'CHORUS MIX',   min: 0,   max: 100, color: '#c47fff', group: 'FX'  },
  'fx:3:rate':   { label: 'CHORUS RATE',  min: 0,   max: 100, color: '#c47fff', group: 'FX'  },
  'fx:4:mix':    { label: 'PHASER MIX',   min: 0,   max: 100, color: '#7bffcc', group: 'FX'  },
  'fx:4:rate':   { label: 'PHASER RATE',  min: 0,   max: 100, color: '#7bffcc', group: 'FX'  },
  'fx:4:depth':  { label: 'PHASER DEPTH', min: 0,   max: 100, color: '#7bffcc', group: 'FX'  },
  'fx:5:mix':    { label: 'FLANGER MIX',  min: 0,   max: 100, color: '#ffdb4d', group: 'FX'  },
  'fx:5:rate':   { label: 'FLANGER RATE', min: 0,   max: 100, color: '#ffdb4d', group: 'FX'  },
  'fx:5:depth':  { label: 'FLANGER DEP',  min: 0,   max: 100, color: '#ffdb4d', group: 'FX'  },
  'fx:6:bits':   { label: 'CRUSH BITS',   min: 0,   max: 100, color: '#ff4d4d', group: 'FX'  },
  'fx:6:mix':    { label: 'CRUSH MIX',    min: 0,   max: 100, color: '#ff4d4d', group: 'FX'  },
  'fx:7:drive':  { label: 'TAPE DRIVE',   min: 0,   max: 100, color: '#c8a06e', group: 'FX'  },
  'fx:7:warmth': { label: 'TAPE WARMTH',  min: 0,   max: 100, color: '#c8a06e', group: 'FX'  },
  'fx:7:mix':    { label: 'TAPE MIX',     min: 0,   max: 100, color: '#c8a06e', group: 'FX'  },
  // ── Global params ─────────────────────────────────────────────────
  morph:         { label: 'MORPH %',     min: 0,   max: 100, color: '#ff6bcc', group: 'GLOBAL' },
};

// Linear interpolation between sorted breakpoints
export function interpolate(points, beat) {
  if (!points.length) return null;
  const sorted = [...points].sort((a, b) => a.beat - b.beat);
  if (beat <= sorted[0].beat)                       return sorted[0].value;
  if (beat >= sorted[sorted.length - 1].beat)       return sorted[sorted.length - 1].value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (beat >= a.beat && beat <= b.beat) {
      const t = (beat - a.beat) / (b.beat - a.beat);
      return a.value + t * (b.value - a.value);
    }
  }
  return null;
}

// Applies one interpolated automation value to a track bus. Shared by both
// track-level (applyAutomation) and clip-level (applyClipAutomation) engines
// so the fx-param scaling logic only lives in one place.
function applyValueToBus(bus, param, val) {
  if (param.startsWith('fx:')) {
    const parts  = param.split(':');
    const slot   = parseInt(parts[1], 10);
    const key    = parts[2];
    const effect = bus.getInsert(slot);
    if (effect) {
      // Scale 0–100 range to each parameter's native range
      let scaled = val / 100;
      if (key === 'time')     scaled = val / 100 * 2;        // 0–2 s
      if (key === 'feedback') scaled = val / 100 * 0.95;     // 0–0.95
      if (key === 'rate')     scaled = val / 100 * 10;       // 0–10 Hz
      if (key === 'depth')    scaled = val / 100;            // 0–1
      if (key === 'bits')     scaled = 1 + val / 100 * 15;  // 1–16 bits
      if (key === 'warmth')   scaled = val / 100;            // 0–1
      effect.update(key, scaled);
    }
    return;
  }
  switch (param) {
    case 'volume':  bus.setVolume(val); break;
    case 'pan':     bus.setPan(val);    break;
    case 'eqLow':   bus.setEQ('low',  val); break;
    case 'eqMid':   bus.setEQ('mid',  val); break;
    case 'eqHigh':  bus.setEQ('high', val); break;
  }
}

// The automated beat-morph amount at this beat, or null when it is not automated.
export function morphAt(lanes, beat) {
  const lane = lanes.find(l => l.param === 'morph' && l.points.length);
  return lane ? interpolate(lane.points, beat) : null;
}

// Mod matrix: each slot swings one setting around its middle. `time` is in seconds;
// `velocityOf(trackId)` gives the last note's velocity on a track, 0–127.
export function applyModSlots(slots, time, engine, velocityOf) {
  for (const slot of slots) {
    if (!slot.enabled || !slot.destTrackId || slot.depth === 0) continue;
    const trackId = Number(slot.destTrackId);
    const bus = engine.getBus(trackId);
    if (!bus) continue;
    const phase = (slot.sourceRate ?? 1) * time;
    const source = {
      LFO_SINE:   () => Math.sin(2 * Math.PI * phase),
      LFO_TRI:    () => 4 * Math.abs((phase % 1) - 0.5) - 1,
      LFO_SQ:     () => (phase % 1 < 0.5 ? 1 : -1),
      RANDOM:     () => Math.random() * 2 - 1,
      VELOCITY:   () => (velocityOf?.(trackId) ?? 0) / 127,
      ENV_FOLLOW: () => bus.getLevel(),
    }[slot.sourceType]?.() ?? 0;
    const { min, max } = slot.destParam === 'pan' ? { min: -100, max: 100 } : AUTO_PARAMS[slot.destParam] ?? {};
    if (min === undefined) continue;
    // Volume swings around a normal fader position, and over the whole fader.
    const [middle, reach] = slot.destParam === 'volume' ? [80, 100] : [(min + max) / 2, (max - min) / 2];
    applyValueToBus(bus, slot.destParam, Math.max(min, Math.min(max, middle + (slot.depth / 100) * source * reach)));
  }
}

// Call from scheduler on every tick to push automation to bus parameters.
export function applyAutomation(lanes, beat, engine) {
  const byTrack = {};
  for (const lane of lanes) {
    if (lane.param === 'morph') continue; // not a bus setting; see morphAt
    if (!byTrack[lane.trackId]) byTrack[lane.trackId] = [];
    byTrack[lane.trackId].push(lane);
  }
  for (const [trackId, trackLanes] of Object.entries(byTrack)) {
    const bus = engine.getBus(Number(trackId));
    if (!bus) continue;
    for (const lane of trackLanes) {
      const val = interpolate(lane.points, beat);
      if (val === null) continue;
      applyValueToBus(bus, lane.param, val);
    }
  }
}

// Call from scheduler on every tick, after applyAutomation, so clip automation
// takes precedence over track automation while its clip is actively playing.
// `beat` is the absolute transport beat; each clip's lanes use clip-local
// beats (0..clip.durationBeats), matching the clip's own timeline position.
export function applyClipAutomation(clips, beat, engine) {
  for (const clip of clips) {
    if (!clip.automation?.length) continue;
    const start = clip.startBeat ?? 0;
    const dur   = clip.durationBeats ?? 0;
    if (beat < start || beat >= start + dur) continue;
    const bus = engine.getBus(clip.trackId);
    if (!bus) continue;
    const localBeat = beat - start;
    for (const lane of clip.automation) {
      const val = interpolate(lane.points, localBeat);
      if (val === null) continue;
      applyValueToBus(bus, lane.param, val);
    }
  }
}
