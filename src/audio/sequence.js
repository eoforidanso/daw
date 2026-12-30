// What the song plays, and when. The live scheduler asks for the next fraction of a
// second; the WAV export asks for the whole song. Both get their notes from here.
import { playDrum, playVoice, drumSound, trackInstrument } from './instruments.js';
import { meterOf, noteDuration, noteGain, notePitch, occurrences } from './notes.js';
import { morphAt } from './AutomationEngine.js';
import { WarpEngine } from './WarpEngine.js';

// Beat Grid row → the track whose fader and effects it goes through
export const STEP_ROWS = [['KICK', 1], ['SNARE', 2], ['HI-HAT', 3], ['CLAP', 4]];

const ignore = () => {};

// Chord semitone intervals above root
export const CHORD_INTERVALS = {
  maj:  [0, 4, 7],
  min:  [0, 3, 7],
  dom7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  sus4: [0, 5, 7],
  dim:  [0, 3, 6],
  aug:  [0, 4, 8],
};

// Each groove is 16 step offsets, in % of a 16th note. Negative = early, positive = late.
export const GROOVES = {
  straight:  Array(16).fill(0),
  swing50:   [0,12,0,12, 0,12,0,12, 0,12,0,12, 0,12,0,12],
  swing66:   [0,22,0,22, 0,22,0,22, 0,22,0,22, 0,22,0,22],
  mpc70:     [0,18, 0,16, 0,18, 0,16, 0,18, 0,16, 0,18, 0,16],
  drunk:     [0,-4, 6,-2, 0,8, -6,2, 0,-4, 6,-2, 0,8, -6,2],
  shuffle75: [0,20,0,20, 0,20,0,20, 0,20,0,20, 0,20,0,20],
};

/**
 * Whether one Beat Grid step sounds.
 * @returns {{ offset, velocity }|null} offset in 16th notes from the straight grid
 */
export function stepHit(name, idx, { steps, stepProbs, stepVels, feel = {}, morph = {} }, random = Math.random) {
  const { amount = 0, targetSteps, targetVels } = morph;
  const morphing = amount > 0 && targetSteps;
  const onA = !!steps?.[name]?.[idx];
  const onB = morphing ? !!targetSteps[name]?.[idx] : false;
  if (!onA && !onB) return null;

  let chance = stepProbs?.[name]?.[idx] ?? 100;
  if (morphing && onA && !onB) chance = Math.min(chance, 100 - amount);
  if (morphing && !onA && onB) chance = amount;
  if (chance < 100 && random() * 100 >= chance) return null;

  const velA = stepVels?.[name]?.[idx] ?? 100;
  const velB = targetVels?.[name]?.[idx] ?? 100;
  const swing  = idx % 2 === 1 ? (feel.trackSwings?.[name] ?? feel.swing ?? 0) / 100 * 0.5 : 0;
  const groove = ((GROOVES[feel.groove] ?? GROOVES.straight)[idx] ?? 0) / 100;
  return { offset: swing + groove, velocity: amount > 0 ? Math.round(velA + (velB - velA) * amount / 100) : velA };
}

/**
 * Plays the Beat Grid from beat `from` up to `to`. The pattern restarts with every bar,
 * so in 3/4 and 6/8 only its first 12 steps are used.
 * @param {object} song  { tracks, steps, stepProbs, stepVels, feel, morph, autoLanes, only? }
 * @param {object} out   as for playRange, and onStep?(index, time)
 */
export function playSteps(song, from, to, { ctx, loop, timeOf, destFor, onVoice = ignore, onStep }) {
  const { tracks, steps, stepProbs, stepVels, feel, autoLanes = [], only } = song;
  const perBar = meterOf(feel?.timeSig).beats * 4;
  for (let s = Math.ceil(from * 4); s < to * 4; s++) {
    // A drawn morph curve wins over the slider
    const morph = { ...song.morph, amount: morphAt(autoLanes, (s / 4) % loop) ?? song.morph?.amount ?? 0 };
    onStep?.(s % perBar, timeOf(s / 4));
    for (const [name, busId] of STEP_ROWS) {
      const track = tracks.find(t => t.name === name);
      if (track ? track.mute : only) continue;
      const hit = stepHit(name, s % perBar, { steps, stepProbs, stepVels, feel, morph });
      if (hit) onVoice(playDrum(ctx, destFor(busId), name, timeOf((s + hit.offset) / 4, track), hit.velocity / 100));
    }
  }
}

/** Metronome clicks in beats [from, to), higher on the first beat of each bar. */
export function playClicks(from, to, { ctx, dest, timeSig, timeOf, onVoice = ignore }) {
  const { beats, click } = meterOf(timeSig);
  for (let i = Math.ceil(from / click); i * click < to; i++) {
    const first = (i * click) % beats === 0;
    onVoice(playDrum(ctx, dest, 'CLICK', timeOf(i * click), first ? 0.5 : 0.3, first ? 1600 : 1000));
  }
}

const ARP_STEPS_PER_BEAT = { '1/4': 1, '1/8': 2, '1/16': 4, '1/32': 8 };

/**
 * Plays every clip and arpeggiator note that starts in beats [from, to).
 * @param {object} song  { clips, tracks, bpm, synthParams, chordMode, arp, warpMarkers }
 * @param {object} out   { ctx, loop, timeOf(beat, track), destFor(trackId), onVoice? }
 */
export function playRange(song, from, to, { ctx, loop, timeOf, destFor, onVoice }) {
  const { clips, tracks, bpm, synthParams, chordMode, arp, warpMarkers } = song;
  const spb   = 60 / bpm;
  const chord = chordMode?.enabled ? CHORD_INTERVALS[chordMode.type] ?? [0] : [0];
  const keep  = (voice) => { if (voice) onVoice?.(voice); };

  for (const clip of clips) {
    const track = tracks.find(t => t.id === clip.trackId);
    if (!track || track.mute) continue;
    const start = clip.startBeat ?? 0;
    const dest  = destFor(clip.trackId);

    if (clip.type === 'midi') {
      const instrument = trackInstrument(track, clip);
      const hits = [];
      for (const note of clip.notes ?? []) {
        for (const beat of occurrences(start + (note.startBeat ?? 0), from, to, loop)) hits.push([beat, note]);
      }
      hits.sort((a, b) => a[0] - b[0]); // a hat must know which one rang before it
      for (const [beat, note] of hits) {
        const time = timeOf(beat, track), level = noteGain(note);
        if (clip.isDrums) {
          const [sound, size] = drumSound(notePitch(note));
          keep(playDrum(ctx, dest, sound, time, level, size));
          continue;
        }
        chord.forEach((semitones, i) => keep(playVoice(ctx, dest, {
          instrument, time, pitch: notePitch(note) + semitones, duration: noteDuration(note) * spb,
          level: i ? level * 0.6 : level, synthParams: track.synthParams ?? synthParams,
        })));
      }
    } else if (clip.type === 'audio' && clip.audioBuffer) {
      for (const beat of occurrences(start, from, to, loop)) {
        const src = ctx.createBufferSource();
        src.buffer = clip.audioBuffer;
        const amp = ctx.createGain();
        src.connect(amp); amp.connect(dest);
        const time = timeOf(beat, track);
        const length = WarpEngine.apply(src, warpMarkers?.[clip.id], time, bpm, clip.rate);
        src.start(time);
        keep({ amp, sources: [src], end: time + length });
      }
    }
  }

  if (arp?.enabled && arp.notes.length) {
    const track = tracks.find(t => t.id === arp.trackId);
    if (track?.mute) return;
    const perBeat = ARP_STEPS_PER_BEAT[arp.rate] ?? 2;
    for (let s = Math.ceil(from * perBeat); s / perBeat < to; s++) {
      keep(playVoice(ctx, destFor(arp.trackId), {
        instrument: trackInstrument(track), pitch: arp.notes[s % arp.notes.length], time: timeOf(s / perBeat, track),
        duration: (arp.gate / perBeat) * spb, synthParams: track?.synthParams ?? synthParams,
      }));
    }
  }
}
