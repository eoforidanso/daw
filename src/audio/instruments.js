// Every sound the app makes from a note. Live playback, the WAV mix and the stems
// all call playVoice/playDrum, so a track sounds the same in each of them.
// Nothing is sampled: each instrument is a short recipe for the voice builder below.

// ── Recipes ───────────────────────────────────────────────────────
// oscs   [{ type | harmonics, ratio, detune (cents), gain }]
// fm     [{ ratio, index, decay }] bends the first oscillator, for bells and tines
// env    attack, decay, release in seconds; sustain 0–1 (0 dies away like a struck string)
// filter low-pass: base Hz + track × note frequency, opening by `env` and settling over `decay`
// noise  { freq, gain, decay } a puff at the start: hammer, pick, breath
// vib    { rate Hz, depth cents }
// Decay is for middle C; struck notes ring longer below it and shorter above.
const RECIPES = {
  piano: {
    label: 'Piano', group: 'Keys', program: 0, level: 0.4,
    oscs: [{ harmonics: [1, 0.6, 0.38, 0.24, 0.16, 0.11, 0.07, 0.05, 0.03], detune: -1.5 }, { harmonics: [1, 0.3, 0.2, 0.1], detune: 2, gain: 0.5 }],
    env: { a: 0.003, d: 3.2, s: 0, r: 0.28 }, filter: { base: 700, track: 4, env: 2, decay: 0.5 }, noise: { freq: 1800, gain: 0.1, decay: 0.03 },
  },
  epiano: {
    label: 'Electric Piano', group: 'Keys', program: 4, level: 0.44,
    oscs: [{ type: 'sine' }], fm: [{ ratio: 1, index: 1.1, decay: 1.2 }, { ratio: 14, index: 0.35, decay: 0.12 }],
    env: { a: 0.003, d: 2.6, s: 0.05, r: 0.3 },
  },
  organ: {
    label: 'Organ', group: 'Keys', program: 16, level: 0.26,
    oscs: [{ harmonics: [1, 0.8, 0.6, 0.45, 0, 0.3, 0, 0.35] }, { type: 'sine', ratio: 0.5, gain: 0.5 }],
    env: { a: 0.008, d: 0.1, s: 1, r: 0.07 }, vib: { rate: 6, depth: 5 },
  },
  accordion: {
    label: 'Accordion', group: 'Keys', program: 21, level: 0.24,
    oscs: [{ type: 'sawtooth', detune: -7, gain: 0.6 }, { type: 'square', detune: 7, gain: 0.5 }],
    env: { a: 0.04, d: 0.1, s: 0.9, r: 0.1 }, filter: { base: 1800, track: 2 },
  },
  mallet: {
    label: 'Mallets', group: 'Keys', program: 12, level: 0.5,
    oscs: [{ type: 'sine' }, { type: 'sine', ratio: 4, gain: 0.18 }], fm: [{ ratio: 3, index: 0.6, decay: 0.06 }],
    env: { a: 0.002, d: 0.9, s: 0, r: 0.35 },
  },
  bells: {
    label: 'Bells', group: 'Keys', program: 14, level: 0.4,
    oscs: [{ type: 'sine' }], fm: [{ ratio: 3.5, index: 1.8, decay: 1.4 }],
    env: { a: 0.002, d: 3.5, s: 0, r: 1.2 },
  },
  guitar: {
    label: 'Guitar', group: 'Strings', program: 25, level: 0.5,
    oscs: [{ harmonics: [1, 0.75, 0.5, 0.32, 0.22, 0.2, 0.12, 0.08, 0.06] }],
    env: { a: 0.003, d: 2, s: 0, r: 0.18 }, filter: { base: 500, track: 3.5, env: 2.5, decay: 0.25 }, noise: { freq: 2600, gain: 0.14, decay: 0.02 },
  },
  drive: {
    label: 'Driven Guitar', group: 'Strings', program: 29, level: 0.24,
    oscs: [{ type: 'square', detune: -5, gain: 0.6 }, { type: 'sawtooth', detune: 5, gain: 0.6 }, { type: 'sawtooth', ratio: 0.5, gain: 0.3 }],
    env: { a: 0.005, d: 1.5, s: 0.7, r: 0.15 }, filter: { base: 1600, track: 2, env: 0.8, decay: 0.3, q: 1.5 },
  },
  pluck: {
    label: 'Harp / Pluck', group: 'Strings', program: 46, level: 0.52,
    oscs: [{ type: 'triangle' }, { harmonics: [1, 0.5, 0.35, 0.25, 0.15], gain: 0.35, detune: 3 }],
    env: { a: 0.002, d: 1.1, s: 0, r: 0.3 }, filter: { base: 600, track: 4, env: 3, decay: 0.12 },
  },
  strings: {
    label: 'Strings', group: 'Strings', program: 48, level: 0.32,
    oscs: [{ type: 'sawtooth', detune: -9, gain: 0.5 }, { type: 'sawtooth', gain: 0.5 }, { type: 'sawtooth', detune: 9, gain: 0.5 }],
    env: { a: 0.12, d: 0.2, s: 0.9, r: 0.35 }, filter: { base: 1400, track: 2 }, vib: { rate: 5.2, depth: 6 },
  },
  bass: {
    label: 'Bass Guitar', group: 'Bass', program: 33, level: 0.62,
    oscs: [{ harmonics: [1, 0.7, 0.4, 0.2, 0.1, 0.06] }],
    env: { a: 0.004, d: 1.6, s: 0.25, r: 0.1 }, filter: { base: 350, track: 4, env: 1.5, decay: 0.2 }, noise: { freq: 1200, gain: 0.08, decay: 0.02 },
  },
  synthbass: {
    label: 'Synth Bass', group: 'Bass', program: 38, level: 0.42,
    oscs: [{ type: 'sawtooth', gain: 0.7 }, { type: 'square', ratio: 0.5, gain: 0.5 }],
    env: { a: 0.004, d: 0.4, s: 0.6, r: 0.08 }, filter: { base: 200, track: 3, env: 3, decay: 0.2, q: 4 },
  },
  choir: {
    label: 'Choir', group: 'Winds & voices', program: 52, level: 0.36,
    oscs: [{ harmonics: [1, 0.7, 0.45, 0.2, 0.1], detune: -8, gain: 0.6 }, { harmonics: [1, 0.5, 0.5, 0.25], detune: 8, gain: 0.6 }],
    env: { a: 0.16, d: 0.2, s: 0.95, r: 0.4 }, filter: { base: 900, track: 1.2 }, vib: { rate: 4.8, depth: 9 },
  },
  brass: {
    label: 'Brass', group: 'Winds & voices', program: 61, level: 0.36,
    oscs: [{ type: 'sawtooth', detune: -4, gain: 0.6 }, { type: 'sawtooth', detune: 4, gain: 0.6 }],
    env: { a: 0.035, d: 0.15, s: 0.85, r: 0.12 }, filter: { base: 900, track: 3, env: -0.65, decay: 0.12 },
  },
  reed: {
    label: 'Sax / Reed', group: 'Winds & voices', program: 66, level: 0.34,
    oscs: [{ harmonics: [1, 0.35, 0.7, 0.25, 0.4, 0.15, 0.2, 0.08] }],
    env: { a: 0.03, d: 0.15, s: 0.85, r: 0.1 }, filter: { base: 1300, track: 2.5 }, noise: { freq: 2500, gain: 0.08, decay: 0.06 }, vib: { rate: 5, depth: 9 },
  },
  flute: {
    label: 'Flute', group: 'Winds & voices', program: 73, level: 0.32,
    oscs: [{ harmonics: [1, 0.22, 0.08, 0.03] }],
    env: { a: 0.05, d: 0.1, s: 0.9, r: 0.12 }, noise: { freq: 3200, gain: 0.12, decay: 0.09 }, vib: { rate: 5, depth: 8 },
  },
  lead: {
    label: 'Synth Lead', group: 'Synths', program: 81, level: 0.28,
    oscs: [{ type: 'sawtooth', detune: -6, gain: 0.6 }, { type: 'square', detune: 6, gain: 0.45 }],
    env: { a: 0.008, d: 0.2, s: 0.8, r: 0.12 }, filter: { base: 1500, track: 3, env: 0.8, decay: 0.2, q: 2 }, vib: { rate: 5.5, depth: 5 },
  },
  pad: {
    label: 'Warm Pad', group: 'Synths', program: 89, level: 0.38,
    oscs: [{ type: 'sawtooth', detune: -12, gain: 0.45 }, { type: 'sawtooth', detune: 12, gain: 0.45 }, { type: 'sine', ratio: 0.5, gain: 0.35 }],
    env: { a: 0.4, d: 0.4, s: 0.9, r: 0.9 }, filter: { base: 700, track: 1.6 },
  },
};

const SYNTH = 'synth'; // the one instrument whose sound comes from the knobs
export const INSTRUMENTS = [
  { id: SYNTH, label: 'Synth (knobs)', group: 'Synths', program: 80 },
  ...Object.entries(RECIPES).map(([id, { label, group, program }]) => ({ id, label, group, program })),
];
export const instrumentInfo = (id) => INSTRUMENTS.find(i => i.id === id) ?? INSTRUMENTS[0];

// General MIDI program number (0–127) → the closest instrument here.
const PROGRAMS = [
  [3, 'piano'], [5, 'epiano'], [7, 'pluck'], [10, 'bells'], [13, 'mallet'], [14, 'bells'], [15, 'pluck'],
  [20, 'organ'], [23, 'accordion'], [28, 'guitar'], [30, 'drive'], [31, 'guitar'], [37, 'bass'], [39, 'synthbass'],
  [44, 'strings'], [46, 'pluck'], [47, 'mallet'], [51, 'strings'], [54, 'choir'], [55, 'brass'], [63, 'brass'],
  [71, 'reed'], [79, 'flute'], [84, 'lead'], [85, 'choir'], [87, 'lead'], [90, 'pad'], [91, 'choir'], [103, 'pad'],
  [107, 'pluck'], [108, 'mallet'], [109, 'reed'], [110, 'strings'], [111, 'reed'], [113, 'bells'], [118, 'mallet'], [127, 'pad'],
];
export const instrumentForProgram = (program = 0) => PROGRAMS.find(([last]) => program <= last)?.[1] ?? 'piano';

// What a clip on this track plays: the track's own choice, else what the MIDI file asked for, else the synth.
export const trackInstrument = (track, clip) =>
  track?.voice ?? (clip?.program !== undefined ? instrumentForProgram(clip.program) : SYNTH);

// The synth's knobs, in the same recipe form as everything else.
// These defaults are the levels it had before the knobs worked. The LFO is off until it has a target.
export const SYNTH_DEFAULTS = { osc1Oct: 0, osc2Oct: 0, osc1Level: 100, osc2Level: 35, lfoShape: 'sine', lfoTarget: null };
const WAVES = ['sawtooth', 'sine', 'square', 'triangle'];
function synthRecipe({
  osc1Type, osc2Type = 'sine', osc1Detune = 0, osc2Detune = 7, filterType = 'lowpass',
  filterCutoff = 2000, filterRes = 20, attack = 10, decay = 20, sustain = 70, release = 30,
  lfoRate = 50, lfoDepth = 30, ...rest
} = {}) {
  const { osc1Oct, osc2Oct, osc1Level, osc2Level, lfoTarget, lfoShape } = { ...SYNTH_DEFAULTS, ...rest };
  return {
    level: Math.max(0.001, sustain / 250),
    oscs: [
      { type: WAVES.includes(osc1Type) ? osc1Type : 'sawtooth', detune: osc1Detune, ratio: 2 ** osc1Oct, gain: osc1Level / 100 },
      { type: WAVES.includes(osc2Type) ? osc2Type : 'sine', detune: osc2Detune, ratio: 2 ** osc2Oct, gain: osc2Level / 100 },
    ],
    env: { a: Math.max(0.003, attack / 5000), d: Math.max(0.003, decay / 5000), s: 0.7, r: Math.max(0.02, release / 2000) },
    filter: { type: filterType, base: Math.max(80, filterCutoff), track: 0, q: Math.max(0.01, filterRes / 10) },
    lfo: lfoTarget && lfoDepth > 0
      ? { target: lfoTarget, type: WAVES.includes(lfoShape) ? lfoShape : 'sine', rate: 0.1 * 200 ** (lfoRate / 100), depth: lfoDepth / 100 }
      : null,
  };
}

// ── Shared per-context material ───────────────────────────────────
const waves  = new WeakMap(); // ctx → Map(harmonics → PeriodicWave)
const noises = new WeakMap(); // ctx → two seconds of white noise

function waveFor(ctx, harmonics) {
  if (!waves.has(ctx)) waves.set(ctx, new Map());
  const cache = waves.get(ctx);
  if (!cache.has(harmonics)) {
    const imag = Float32Array.from([0, ...harmonics]);
    cache.set(harmonics, ctx.createPeriodicWave(new Float32Array(imag.length), imag));
  }
  return cache.get(harmonics);
}

function noiseSource(ctx) {
  if (!noises.has(ctx)) {
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noises.set(ctx, buffer);
  }
  const src = ctx.createBufferSource();
  src.buffer = noises.get(ctx);
  src.loop = true;
  return src;
}

// Noise starts at a random place, or every hit would be the same recording.
const startNode = (node, at) => (node.buffer ? node.start(at, Math.random() * 1.9) : node.start(at));

const gainNode = (ctx, value, dest) => {
  const g = ctx.createGain();
  g.gain.value = value;
  g.connect(dest);
  return g;
};

// ── Melodic voices ────────────────────────────────────────────────

/**
 * Plays one note.
 * @returns {{ amp, sources, end }|null} what to silence if playback stops early, and when it can be unplugged
 */
export function playVoice(ctx, dest, { instrument, pitch, time, duration, level = 1, synthParams }) {
  const freq = 440 * Math.pow(2, (pitch - 69) / 12);
  const top  = ctx.sampleRate / 2 - 100;
  if (!(freq > 8 && freq < top)) return null;

  const { oscs, fm = [], env, filter, noise, vib, lfo, level: base } = RECIPES[instrument] ?? synthRecipe(synthParams);
  const { a, s, r } = env;
  const d    = s < 0.3 ? env.d * Math.min(3, Math.pow(2, (60 - pitch) / 24)) : env.d;
  const off  = time + Math.max(0.03, duration);
  const stop = off + r * 1.75;
  const peak = base * level;

  // setTargetAtTime always carries on from wherever the level is, so a note
  // shorter than its own attack still releases cleanly.
  const amp = gainNode(ctx, 0, dest);
  amp.gain.setValueAtTime(0, time);
  amp.gain.setTargetAtTime(peak, time, a / 3);
  if (time + a < off) amp.gain.setTargetAtTime(peak * s, time + a, d / 3);
  amp.gain.setTargetAtTime(0, off, r / 4);

  let into = amp;
  let cutoff = null, tremolo = null;
  if (lfo?.target === 'amp') {
    into = gainNode(ctx, 1 - lfo.depth / 2, amp);
    tremolo = into.gain;
  }
  if (filter) {
    const lp = ctx.createBiquadFilter();
    lp.type = filter.type ?? 'lowpass';
    lp.Q.value = filter.q ?? 0.7;
    const open = Math.min(18000, top, filter.base + filter.track * freq * (0.5 + 0.5 * level)); // played harder, brighter
    lp.frequency.value = open;
    if (filter.env) {
      lp.frequency.setValueAtTime(Math.min(18000, top, open * (1 + filter.env)), time);
      lp.frequency.setTargetAtTime(open, time, filter.decay / 3);
    }
    lp.connect(into);
    into = lp;
    cutoff = lp.detune;
  }

  const sources = [];
  const play = (node, end = stop) => { startNode(node, time); node.stop(end); sources.push(node); };

  const pitched = oscs.map(({ type, harmonics, ratio = 1, detune = 0, gain = 1 }) => {
    const o = ctx.createOscillator();
    if (harmonics) o.setPeriodicWave(waveFor(ctx, harmonics)); else o.type = type;
    o.frequency.value = freq * ratio;
    o.detune.value = detune;
    o.connect(gain === 1 ? into : gainNode(ctx, gain, into));
    play(o);
    return o;
  });

  for (const { ratio, index, decay } of fm) {
    if (freq * ratio >= top) continue;
    const mod = ctx.createOscillator();
    mod.frequency.value = freq * ratio;
    const depth = gainNode(ctx, 0, pitched[0].frequency);
    depth.gain.setValueAtTime(index * freq * ratio * level, time);
    depth.gain.setTargetAtTime(0, time, decay / 3);
    mod.connect(depth);
    play(mod);
  }

  if (lfo) {
    // Filter up to two octaves each way, pitch up to one, volume down to silence.
    const [targets, amount] = {
      filter: [[cutoff], lfo.depth * 2400],
      pitch:  [pitched.map(o => o.detune), lfo.depth ** 2 * 1200],
      amp:    [[tremolo], lfo.depth / 2],
    }[lfo.target];
    const osc = ctx.createOscillator();
    osc.type = lfo.type;
    osc.frequency.value = lfo.rate;
    const depth = ctx.createGain();
    depth.gain.value = amount;
    osc.connect(depth);
    targets.forEach(t => depth.connect(t));
    play(osc);
  }

  if (vib && duration > 0.25) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = vib.rate;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, time);
    depth.gain.setTargetAtTime(vib.depth, time + 0.15, 0.15); // players settle on the note first
    lfo.connect(depth);
    pitched.forEach(o => depth.connect(o.detune));
    play(lfo);
  }

  if (noise) {
    const src = noiseSource(ctx);
    const bp  = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = noise.freq; bp.Q.value = 0.8;
    const g = gainNode(ctx, 0, amp);
    g.gain.setValueAtTime(noise.gain * 4, time);
    g.gain.setTargetAtTime(0, time, noise.decay / 3);
    src.connect(bp); bp.connect(g);
    play(src, time + noise.decay * 3);
  }
  return { amp, sources, end: stop };
}

// ── Drum kit ──────────────────────────────────────────────────────
// tone   [from Hz, to Hz, sweep s, gain, decay s]
// noise  [filter type, Hz, Q, gain, decay s]
// metal  [base Hz, gain, decay s] clashing square waves, for cymbals and bells
// repeat start times of quick repeated bursts
const KIT = {
  KICK:      { tone: [165, 46, 0.09, 1, 0.42], noise: ['lowpass', 3000, 0.7, 0.15, 0.015] },
  SNARE:     { tone: [200, 175, 0.04, 0.35, 0.1], noise: ['bandpass', 2800, 0.7, 0.75, 0.19] },
  RIM:       { tone: [820, 780, 0.01, 0.35, 0.03], noise: ['bandpass', 2400, 2, 0.35, 0.03] },
  CLAP:      { noise: ['bandpass', 1200, 0.8, 1.1, 0.12], repeat: [0, 0.009, 0.019] },
  'HI-HAT':  { noise: ['highpass', 8500, 0.7, 0.35, 0.06] },
  'OPEN HAT':{ noise: ['highpass', 7500, 0.7, 0.33, 0.42] },
  TOM:       { tone: [1.6, 1, 0.09, 0.8, 0.38], noise: ['bandpass', 900, 0.7, 0.1, 0.04] },
  CRASH:     { noise: ['highpass', 5000, 0.5, 0.38, 1.6], metal: [420, 0.05, 1.1] },
  RIDE:      { noise: ['highpass', 7000, 0.7, 0.12, 0.7], metal: [520, 0.07, 0.7] },
  BELL:      { metal: [560, 0.14, 0.45] },
  TAMB:      { noise: ['highpass', 7000, 1, 0.3, 0.14], repeat: [0, 0.025] },
  SHAKER:    { noise: ['bandpass', 6500, 1.2, 0.3, 0.07] },
  HAND:      { tone: [1.25, 1, 0.03, 0.6, 0.2], noise: ['bandpass', 1800, 0.8, 0.14, 0.02] },
  BLOCK:     { tone: [1.05, 1, 0.01, 0.5, 0.06] },
  SCRAPE:    { noise: ['bandpass', 3500, 2, 0.35, 0.05], repeat: [0, 0.03, 0.06, 0.09] },
  CLICK:     { tone: [1, 1, 0.01, 1, 0.04] }, // metronome
  TRIANGLE:  { tone: [1, 1, 0.01, 0.2, 0.7] },
};

// General MIDI percussion key → [sound, Hz for the ones that come in sizes]
const GM_DRUMS = {
  35: ['KICK'], 36: ['KICK'], 37: ['RIM'], 38: ['SNARE'], 39: ['CLAP'], 40: ['SNARE'],
  41: ['TOM', 75], 42: ['HI-HAT'], 43: ['TOM', 90], 44: ['HI-HAT'], 45: ['TOM', 110], 46: ['OPEN HAT'],
  47: ['TOM', 130], 48: ['TOM', 155], 49: ['CRASH'], 50: ['TOM', 185], 51: ['RIDE'], 52: ['CRASH'],
  53: ['BELL'], 54: ['TAMB'], 55: ['CRASH'], 56: ['BELL'], 57: ['CRASH'], 58: ['SCRAPE'], 59: ['RIDE'],
  60: ['HAND', 400], 61: ['HAND', 290], 62: ['HAND', 330], 63: ['HAND', 260], 64: ['HAND', 190],
  65: ['TOM', 330], 66: ['TOM', 240], 67: ['BLOCK', 1250], 68: ['BLOCK', 900], 69: ['SHAKER'], 70: ['SHAKER'],
  71: ['TRIANGLE', 2300], 72: ['TRIANGLE', 2100], 73: ['SCRAPE'], 74: ['SCRAPE'], 75: ['BLOCK', 2500],
  76: ['BLOCK', 1000], 77: ['BLOCK', 760], 78: ['HAND', 520], 79: ['HAND', 380], 80: ['TRIANGLE', 4200], 81: ['TRIANGLE', 4200],
};
// Keys outside the standard map: low ones are usually kicks, high ones light percussion.
export const drumSound = (pitch) => GM_DRUMS[pitch] ?? (pitch < 35 ? ['KICK'] : ['SHAKER']);

const openHats = new WeakMap(); // where hats play → the open one still ringing there

/** Plays one hit. `sound` is a KIT name, `size` the pitch in Hz of drums that come in sizes. */
export function playDrum(ctx, dest, sound, time, level = 1, size = 1) {
  const kit = KIT[sound] ?? KIT.KICK;
  const amp = gainNode(ctx, Math.max(0.01, level), dest);
  const sources = [];
  let end = time;
  const burst = (source, gain, decay, at = time) => {
    const g = gainNode(ctx, 0, amp);
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + decay);
    source.connect(g);
    return g;
  };
  const play = (node, at, decay) => { startNode(node, at); node.stop(at + decay + 0.02); sources.push(node); end = Math.max(end, at + decay + 0.02); };

  if (sound === 'HI-HAT' || sound === 'OPEN HAT') {
    // Closing the hat stops the open one, as it does on a real kit.
    const ringing = openHats.get(dest);
    if (ringing && ringing.time < time) ringing.amp.gain.setTargetAtTime(0, time, 0.008);
    if (sound === 'OPEN HAT') openHats.set(dest, { amp, time }); else openHats.delete(dest);
  }
  if (kit.tone) {
    const [from, to, sweep, gain, decay] = kit.tone;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(from * size, time);
    o.frequency.exponentialRampToValueAtTime(to * size, time + sweep);
    burst(o, gain, decay);
    play(o, time, decay);
  }
  if (kit.noise) {
    const [type, freq, q, gain, decay] = kit.noise;
    for (const delay of kit.repeat ?? [0]) {
      const src = noiseSource(ctx), f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      src.connect(f);
      burst(f, gain, decay, time + delay);
      play(src, time + delay, decay);
    }
  }
  if (kit.metal) {
    const [freq, gain, decay] = kit.metal;
    for (const ratio of [1, 1.48, 1.93, 2.55]) {
      const o = ctx.createOscillator();
      o.type = 'square'; o.frequency.value = freq * ratio;
      burst(o, gain, decay);
      play(o, time, decay);
    }
  }
  return { amp, sources, end };
}
