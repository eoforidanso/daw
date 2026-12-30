// Shared rules for the notes inside MIDI clips. Live playback, the WAV mix and
// the stems all read notes through here, so they cannot drift apart again.
// A note is { id, pitch, startBeat, durationBeats, velocity }.

export const MIN_SONG_BARS = 8;

// Quarter-note beats in a bar, and how often the metronome clicks (6/8 counts eighths).
const METERS = { '4/4': { beats: 4, click: 1 }, '3/4': { beats: 3, click: 1 }, '6/8': { beats: 3, click: 0.5 } };
export const TIME_SIGNATURES = Object.keys(METERS);
export const meterOf = (timeSig) => METERS[timeSig] ?? METERS['4/4'];

export const notePitch    = (n) => n.pitch ?? n.note ?? 60;
export const noteDuration = (n) => n.durationBeats ?? n.duration ?? 0.5;

// Loudness of a note. 100, the velocity new notes get, leaves the synth's own level unchanged.
export const noteGain = (n) => Math.max(1, Math.min(127, n.velocity ?? 100)) / 100;

const clipLength = (c) => c.durationBeats ?? c.duration ?? 0;

// Where the arrangement ends, in whole bars. Never shorter than the 8 bars a new project shows.
export function songBeats(clips, timeSig) {
  const bar = meterOf(timeSig).beats;
  let end = MIN_SONG_BARS * bar;
  for (const clip of clips ?? []) {
    const start = clip.startBeat ?? 0;
    end = Math.max(end, start + clipLength(clip));
    for (const n of clip.notes ?? []) end = Math.max(end, start + (n.startBeat ?? 0) + noteDuration(n));
  }
  // Rounding noise must not add an empty bar.
  return Math.ceil((end - 1e-6) / bar) * bar;
}

export const songBars = (clips, timeSig) => songBeats(clips, timeSig) / meterOf(timeSig).beats;

// Velocity of the note that started most recently on a track, 0 before the first one.
export function velocityAt(clips, trackId, beat) {
  let latest = -1, velocity = 0;
  for (const clip of clips) {
    if (clip.trackId !== trackId) continue;
    for (const n of clip.notes ?? []) {
      const at = (clip.startBeat ?? 0) + (n.startBeat ?? 0);
      if (at <= beat && at > latest) { latest = at; velocity = n.velocity ?? 100; }
    }
  }
  return velocity;
}

// Every transport beat in [from, to) at which something at `localBeat` in the looping song starts.
export function occurrences(localBeat, from, to, loopBeats) {
  const out = [];
  for (let loop = Math.max(0, Math.floor(from / loopBeats)); loop * loopBeats < to; loop++) {
    const beat = loop * loopBeats + localBeat;
    if (beat >= from && beat < to) out.push(beat);
  }
  return out;
}

// Mute always wins; soloing any track silences the ones that are not soloed.
export const isAudible = (track, tracks) => !track.mute && (track.solo || !tracks.some(t => t.solo));
