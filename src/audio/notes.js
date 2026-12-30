// Shared rules for the notes inside MIDI clips. Live playback, the WAV mix and
// the stems all read notes through here, so they cannot drift apart again.
// A note is { id, pitch, startBeat, durationBeats, velocity }.

export const MIN_SONG_BEATS = 32;
const BEATS_PER_BAR = 4;

export const notePitch    = (n) => n.pitch ?? n.note ?? 60;
export const noteDuration = (n) => n.durationBeats ?? n.duration ?? 0.5;

// Loudness of a note. 100, the velocity new notes get, leaves the synth's own level unchanged.
export const noteGain = (n) => Math.max(1, Math.min(127, n.velocity ?? 100)) / 100;

const clipLength = (c) => c.durationBeats ?? c.duration ?? 0;

// Where the arrangement ends, in whole bars. Never shorter than the 8 bars a new project shows.
export function songBeats(clips) {
  let end = MIN_SONG_BEATS;
  for (const clip of clips ?? []) {
    const start = clip.startBeat ?? 0;
    end = Math.max(end, start + clipLength(clip));
    for (const n of clip.notes ?? []) end = Math.max(end, start + (n.startBeat ?? 0) + noteDuration(n));
  }
  // Rounding noise must not add an empty bar.
  return Math.ceil((end - 1e-6) / BEATS_PER_BAR) * BEATS_PER_BAR;
}

export const songBars = (clips) => songBeats(clips) / BEATS_PER_BAR;

// Every transport beat in [from, to) at which something at `localBeat` in the looping song starts.
export function occurrences(localBeat, from, to, loopBeats) {
  const out = [];
  for (let loop = Math.max(0, Math.floor(from / loopBeats)); loop * loopBeats < to; loop++) {
    const beat = loop * loopBeats + localBeat;
    if (beat >= from && beat < to) out.push(beat);
  }
  return out;
}

// General MIDI percussion → the four drum voices this app can make.
export function drumVoice(pitch) {
  if (pitch === 35 || pitch === 36) return 'KICK';
  if ([41, 43, 45, 47, 48, 50].includes(pitch)) return 'KICK'; // toms, until there is a tom voice
  if ([37, 38, 40].includes(pitch)) return 'SNARE';
  if (pitch === 39 || (pitch >= 60 && pitch <= 68)) return 'CLAP'; // hand clap, bongos, congas, agogo
  return 'HI-HAT'; // hats, cymbals, shakers
}
