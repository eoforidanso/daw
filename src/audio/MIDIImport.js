// Pure-JS Standard MIDI File reader — no dependencies. The other half of MIDIExport.js.
// Turns a .mid file into a project: one track and one clip per part, with every
// note's timing, length and velocity as written. Anything this app cannot play
// back yet is reported in `warnings`, never dropped in silence.

import { instrumentForProgram } from './instruments.js';
import { meterOf, TIME_SIGNATURES } from './notes.js';

const DRUM_CHANNEL  = 9;
const FIRST_TRACK_ID = 101; // 1–8 belong to the built-in drum and synth tracks
const COLORS = ['#9b72ff', '#ffbe45', '#4a9eff', '#00d4b4', '#ff4466', '#ff6b35'];

const GM_INSTRUMENTS = [
  'Acoustic Grand Piano', 'Bright Piano', 'Electric Grand Piano', 'Honky-tonk Piano', 'Electric Piano 1', 'Electric Piano 2', 'Harpsichord', 'Clavinet',
  'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba', 'Xylophone', 'Tubular Bells', 'Dulcimer',
  'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ', 'Reed Organ', 'Accordion', 'Harmonica', 'Tango Accordion',
  'Nylon Guitar', 'Steel Guitar', 'Jazz Guitar', 'Clean Guitar', 'Muted Guitar', 'Overdriven Guitar', 'Distortion Guitar', 'Guitar Harmonics',
  'Acoustic Bass', 'Fingered Bass', 'Picked Bass', 'Fretless Bass', 'Slap Bass 1', 'Slap Bass 2', 'Synth Bass 1', 'Synth Bass 2',
  'Violin', 'Viola', 'Cello', 'Contrabass', 'Tremolo Strings', 'Pizzicato Strings', 'Harp', 'Timpani',
  'String Ensemble 1', 'String Ensemble 2', 'Synth Strings 1', 'Synth Strings 2', 'Choir Aahs', 'Voice Oohs', 'Synth Voice', 'Orchestra Hit',
  'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass Section', 'Synth Brass 1', 'Synth Brass 2',
  'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn', 'Bassoon', 'Clarinet',
  'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi', 'Whistle', 'Ocarina',
  'Square Lead', 'Sawtooth Lead', 'Calliope Lead', 'Chiff Lead', 'Charang Lead', 'Voice Lead', 'Fifths Lead', 'Bass and Lead',
  'New Age Pad', 'Warm Pad', 'Polysynth Pad', 'Choir Pad', 'Bowed Pad', 'Metallic Pad', 'Halo Pad', 'Sweep Pad',
  'Rain FX', 'Soundtrack FX', 'Crystal FX', 'Atmosphere FX', 'Brightness FX', 'Goblins FX', 'Echoes FX', 'Sci-fi FX',
  'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bagpipe', 'Fiddle', 'Shanai',
  'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom', 'Synth Drum', 'Reverse Cymbal',
  'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet', 'Telephone Ring', 'Helicopter', 'Applause', 'Gunshot',
];

function readText(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('latin1').decode(bytes); }
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x1f]/g, ' ').trim();
}

// ── Bytes → events ────────────────────────────────────────────────

// One MTrk chunk. `complete` is false when the data stops making sense part way.
function readTrack(bytes, start, end, trackIndex) {
  const events = [];
  let pos = start, tick = 0, status = 0;

  const next = () => {
    if (pos >= end) throw new RangeError('track ended early');
    return bytes[pos++];
  };
  const varLen = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = next();
      value = value * 128 + (b & 0x7f);
      if (!(b & 0x80)) return value;
    }
    throw new RangeError('bad length');
  };
  const block = () => {
    const length = varLen();
    if (pos + length > end) throw new RangeError('track ended early');
    pos += length;
    return bytes.subarray(pos - length, pos);
  };

  try {
    while (pos < end) {
      tick += varLen();
      let first = next();
      if (first === 0xff) {
        const type = next();
        const data = block();
        if (type === 0x2f) break;
        events.push({ tick, trackIndex, kind: 'meta', type, data });
        continue;
      }
      if (first === 0xf0 || first === 0xf7) { block(); status = 0; continue; }
      if (first >= 0x80) { status = first; first = next(); } // otherwise running status
      const kind = status & 0xf0;
      if (kind < 0x80 || kind === 0xf0) throw new RangeError('unknown event');
      const two = kind !== 0xc0 && kind !== 0xd0;
      events.push({ tick, trackIndex, kind, channel: status & 0x0f, a: first & 0x7f, b: two ? next() & 0x7f : 0 });
    }
    return { events, complete: true };
  } catch (e) {
    if (e instanceof RangeError) return { events, complete: false };
    throw e;
  }
}

function readFile(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view  = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag   = (o) => String.fromCharCode(...bytes.subarray(o, o + 4));

  if (bytes.length < 14 || tag(0) !== 'MThd') throw new Error('This is not a standard MIDI file.');
  const format   = view.getUint16(8);
  const division = view.getUint16(12);
  if (format > 1) throw new Error('This MIDI file holds separate patterns (format 2), which cannot be imported.');
  if (division & 0x8000) throw new Error('This MIDI file is timed in film frames, not beats, so it cannot be imported.');
  if (!division) throw new Error('This MIDI file has no valid timing.');

  const tracks = [];
  let damaged = false;
  let pos = 8 + view.getUint32(4);
  while (pos + 8 <= bytes.length) {
    const start = pos + 8;
    const size  = view.getUint32(pos + 4);
    if (tag(pos) === 'MTrk') {
      const track = readTrack(bytes, start, Math.min(start + size, bytes.length), tracks.length);
      if (!track.complete || start + size > bytes.length) damaged = true;
      tracks.push(track.events);
    }
    pos = start + size;
  }
  if (tracks.length < view.getUint16(10)) damaged = true;
  return { division, tracks, damaged };
}

// ── Events → parts ────────────────────────────────────────────────

const PEDAL = 64, VOLUME = 7, PAN = 10, ALL_SOUND_OFF = 120, ALL_NOTES_OFF = 123;

function collectParts(tracks) {
  const parts    = new Map(); // `${track}:${port}:${channel}` → { trackIndex, channel, program, notes }
  const channels = new Map(); // `${port}:${channel}` → { pedal, program, volume, pan }
  const ports    = {};
  const names    = {};
  const tempos = [], meters = [];
  let bends = false;

  const channelState = (key) => {
    if (!channels.has(key)) channels.set(key, { pedal: false });
    return channels.get(key);
  };
  const close = (part, note, tick) => {
    note.endTick = Math.max(tick, note.tick + 1);
    part.open.delete(note);
  };

  // sort() is stable, so events at the same moment keep the file's own order.
  const events = tracks.flat().sort((x, y) => x.tick - y.tick);
  let lastTick = 0;

  for (const ev of events) {
    lastTick = Math.max(lastTick, ev.tick);
    if (ev.kind === 'meta') {
      const d = ev.data;
      if (ev.type === 0x03 && !names[ev.trackIndex]) names[ev.trackIndex] = readText(d);
      else if (ev.type === 0x21 && d.length) ports[ev.trackIndex] = d[0];
      else if (ev.type === 0x51 && d.length >= 3) {
        const micros = (d[0] << 16) | (d[1] << 8) | d[2];
        if (micros) tempos.push({ tick: ev.tick, bpm: Math.round((60_000_000 / micros) * 100) / 100 });
      } else if (ev.type === 0x58 && d.length >= 2) meters.push(`${d[0]}/${2 ** d[1]}`);
      continue;
    }

    const channelKey = `${ports[ev.trackIndex] ?? 0}:${ev.channel}`;
    const state   = channelState(channelKey);
    const partKey = `${ev.trackIndex}:${channelKey}`;
    const partsOnChannel = () => [...parts.values()].filter(p => p.channelKey === channelKey);

    if (ev.kind === 0x90 && ev.b > 0) {
      if (!parts.has(partKey)) {
        parts.set(partKey, { trackIndex: ev.trackIndex, channel: ev.channel, channelKey, program: state.program, notes: [], open: new Set() });
      }
      const part = parts.get(partKey);
      // The same key struck again while its last note still rings under the pedal.
      for (const n of part.open) if (n.pitch === ev.a && n.released) close(part, n, ev.tick);
      const note = { tick: ev.tick, pitch: ev.a, velocity: ev.b, released: false };
      part.notes.push(note);
      part.open.add(note);
    } else if (ev.kind === 0x80 || ev.kind === 0x90) {
      const part = parts.get(partKey);
      const note = part && [...part.open].find(n => n.pitch === ev.a && !n.released);
      if (!note) continue;
      if (state.pedal) note.released = true; // rings on until the pedal comes up
      else close(part, note, ev.tick);
    } else if (ev.kind === 0xb0) {
      if (ev.a === PEDAL) {
        state.pedal = ev.b >= 64;
        if (!state.pedal) for (const p of partsOnChannel()) for (const n of p.open) if (n.released) close(p, n, ev.tick);
      } else if (ev.a === VOLUME) state.volume ??= ev.b;
      else if (ev.a === PAN) state.pan ??= ev.b;
      else if (ev.a === ALL_SOUND_OFF || ev.a === ALL_NOTES_OFF) {
        for (const p of partsOnChannel()) for (const n of p.open) close(p, n, ev.tick);
      }
    } else if (ev.kind === 0xc0) state.program = ev.a;
    else if (ev.kind === 0xe0 && ((ev.b << 7) | ev.a) !== 8192) bends = true;
  }

  // Never released: let it ring to the end of the file.
  for (const p of parts.values()) for (const n of p.open) close(p, n, lastTick);

  const list = [...parts.values()].sort((x, y) => x.trackIndex - y.trackIndex || x.channel - y.channel);
  return { parts: list, channels, names, tempos, meters, bends };
}

// ── Public API ────────────────────────────────────────────────────

export const MIDIImport = {
  /**
   * @param {ArrayBuffer|Uint8Array} buffer the .mid file
   * @param {string} [fileName]
   * @returns {{ projectName, bpm, tracks, clips, steps, noteCount, warnings }} ready for applyTemplate
   */
  parse(buffer, fileName = 'Imported') {
    const { division, tracks: fileTracks, damaged } = readFile(buffer);
    const { parts, channels, names, tempos, meters, bends } = collectParts(fileTracks);
    if (!parts.length) throw new Error('This MIDI file has no notes in it.');

    const firstNote = parts.reduce((min, p) => Math.min(min, p.notes[0].tick), Infinity);
    const bpm = tempos.filter(t => t.tick <= firstNote).pop()?.bpm ?? 120; // 120 is the MIDI standard's default
    const timeSig = TIME_SIGNATURES.includes(meters[0]) ? meters[0] : '4/4';
    const bar     = meterOf(timeSig).beats;
    const partsInTrack = (i) => parts.filter(p => p.trackIndex === i).length;

    const tracks = [], clips = [];
    let noteCount = 0;
    const stamp = Date.now().toString(36);

    parts.forEach((part, i) => {
      const isDrums    = part.channel === DRUM_CHANNEL;
      const instrument = isDrums ? 'Drums' : GM_INSTRUMENTS[part.program ?? 0];
      const trackName  = names[part.trackIndex];
      // A track name that covers several parts does not tell them apart.
      const name  = trackName && partsInTrack(part.trackIndex) === 1 ? trackName : instrument;
      const color = COLORS[i % COLORS.length];
      const id    = FIRST_TRACK_ID + i;
      const { volume, pan } = channels.get(part.channelKey);

      const notes = part.notes.map((n, ni) => ({
        id: `m${stamp}_${i}_${ni}`,
        pitch: n.pitch,
        startBeat: n.tick / division,
        durationBeats: (n.endTick - n.tick) / division,
        velocity: n.velocity,
      }));
      noteCount += notes.length;
      const end = notes.reduce((max, n) => Math.max(max, n.startBeat + n.durationBeats), 0);

      tracks.push({
        id, name, color, type: isDrums ? 'drum' : 'synth', instrument,
        ...(isDrums ? {} : { voice: instrumentForProgram(part.program) }),
        volume: volume === undefined ? 75 : Math.round((volume / 127) * 100),
        pan:    pan === undefined ? 0 : Math.max(-100, Math.min(100, Math.round(((pan - 64) / 63) * 100))),
        mute: false, solo: false,
      });
      clips.push({
        id: `m${stamp}_${i}`, trackId: id, type: 'midi', name, color, startBeat: 0,
        durationBeats: Math.ceil((end - 1e-6) / bar) * bar,
        notes, isDrums,
        ...(isDrums ? {} : { program: part.program ?? 0 }),
      });
    });

    const warnings = [];
    if (damaged) warnings.push('The file is damaged or cut short. Everything readable was imported, but some notes may be missing.');
    if (tempos.some(t => t.tick > firstNote && t.bpm !== bpm)) {
      warnings.push(`The tempo changes during this song. It will play at ${bpm} BPM throughout.`);
    }
    if (meters.some(m => m !== timeSig)) {
      warnings.push(`This song uses ${[...new Set(meters)].join(', ')} time. The notes are right, but the bar lines are drawn in ${timeSig}.`);
    }
    if (bends) warnings.push('Pitch bends were left out, because they cannot be played yet.');

    if (parts.some(p => p.channel !== DRUM_CHANNEL && p.program >= 120)) {
      warnings.push('Sound effects such as birdsong or applause play as a soft pad, because there is no matching sound.');
    }

    return {
      projectName: fileName.replace(/\.midi?$/i, '') || 'Imported',
      bpm, tracks, clips, steps: {}, noteCount, warnings,
      mix: { feel: { timeSig } },
    };
  },
};
