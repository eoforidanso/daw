import { describe, it, expect } from 'vitest';
import { MIDIImport } from './MIDIImport.js';
import { MIDIExport } from './MIDIExport.js';

const chunk = (tag, bytes) => [...tag].map(c => c.charCodeAt(0)).concat([bytes.length >>> 24, (bytes.length >> 16) & 255, (bytes.length >> 8) & 255, bytes.length & 255], bytes);
const END = [0, 0xff, 0x2f, 0];
// 96 ticks to the beat, so a one-byte delta covers a beat
const file = (format, ...tracks) => new Uint8Array([
  ...chunk('MThd', [0, format, 0, tracks.length, 0, 96]), ...tracks.flatMap(t => chunk('MTrk', t)),
]);
const name = (s) => [0, 0xff, 0x03, s.length, ...[...s].map(c => c.charCodeAt(0))];
const tempo = (delta, bpm) => { const us = Math.round(6e7 / bpm); return [delta, 0xff, 0x51, 3, us >> 16, (us >> 8) & 255, us & 255]; };
const shape = (clip) => clip.notes.map(n => [n.pitch, n.startBeat, n.durationBeats, n.velocity]);

describe('MIDIImport', () => {
  it('makes one track per part and keeps timing, length and velocity', () => {
    const song = MIDIImport.parse(file(1,
      [...tempo(0, 97), ...END],
      [...name('Piano'), 0, 0xb0, 7, 127, 0, 0xb0, 10, 0, 0, 0x90, 60, 33, 48, 0x80, 60, 0, 5, 0x90, 64, 127, 96, 0x80, 64, 0, ...END],
      [...name('Bass'), 0, 0xc1, 33, 96, 0x91, 36, 90, 96, 0x81, 36, 0, ...END],
    ), 'My Song.mid');

    expect(song.projectName).toBe('My Song');
    expect(song.bpm).toBe(97);
    expect(song.tracks.map(t => t.name)).toEqual(['Piano', 'Bass']);
    expect(song.tracks[0]).toMatchObject({ volume: 100, pan: -100 });
    expect(song.tracks[1].instrument).toBe('Fingered Bass');
    expect(shape(song.clips[0])).toEqual([[60, 0, 0.5, 33], [64, 53 / 96, 1, 127]]);
    expect(shape(song.clips[1])).toEqual([[36, 1, 1, 90]]);
    expect(song.warnings).toEqual([]);
  });

  it('splits a single-track file by channel and marks channel 10 as drums', () => {
    const song = MIDIImport.parse(file(0, [...name('Everything'), 0, 0x90, 60, 100, 0, 0x99, 36, 100, 96, 0x80, 60, 0, 0, 0x89, 36, 0, ...END]));
    expect(song.tracks.map(t => [t.name, t.type])).toEqual([['Acoustic Grand Piano', 'synth'], ['Drums', 'drum']]);
    expect(song.clips.map(c => c.isDrums)).toEqual([false, true]);
  });

  it('reads running status and velocity-0 note-offs', () => {
    const song = MIDIImport.parse(file(0, [0, 0x90, 60, 100, 96, 60, 0, 0, 62, 80, 96, 62, 0, ...END]));
    expect(shape(song.clips[0])).toEqual([[60, 0, 1, 100], [62, 1, 1, 80]]);
  });

  it('holds notes until the sustain pedal comes up, or the key is struck again', () => {
    const song = MIDIImport.parse(file(0, [
      0, 0xb0, 64, 127, 0, 0x90, 60, 100, 0, 0x90, 67, 100, 24, 0x80, 60, 0, 0, 0x80, 67, 0,
      72, 0x90, 60, 90, 24, 0x80, 60, 0, 72, 0xb0, 64, 0, ...END]));
    expect(shape(song.clips[0])).toEqual([[60, 0, 1, 100], [67, 0, 2, 100], [60, 1, 1, 90]]);
  });

  it('keeps the time signature of the song', () => {
    const inMeter = (...meters) => MIDIImport.parse(file(0, [...meters.flatMap(([n, d]) => [0, 0xff, 0x58, 4, n, d, 24, 8]), 0, 0x90, 60, 100, 96, 0x80, 60, 0, ...END]));
    expect(inMeter([6, 3]).mix.feel.timeSig).toBe('6/8');
    expect(inMeter([6, 3]).warnings).toEqual([]);
    expect(inMeter([3, 2]).clips[0].durationBeats).toBe(3);
    expect(inMeter([7, 3]).warnings.join()).toMatch(/7\/8.*drawn in 4\/4/);
  });

  it('says what it could not keep', () => {
    const { bpm, warnings } = MIDIImport.parse(file(0, [
      ...tempo(0, 120), 0, 0xff, 0x58, 4, 6, 3, 24, 8, 0, 0x90, 60, 100, 96, 0x80, 60, 0, ...tempo(0, 90), 0, 0xe0, 0, 80, ...END]));
    expect(bpm).toBe(120);
    expect(warnings.join(' ')).toMatch(/tempo changes.*120 BPM.*Pitch bends/);
  });

  it('keeps what it can of a cut-off file, and says so', () => {
    const whole = file(0, [0, 0x90, 60, 100, 96, 0x80, 60, 0, 0, 0x90, 62, 100, 96, 0x80, 62, 0, ...END]);
    const song = MIDIImport.parse(whole.slice(0, whole.length - 7));
    expect(song.clips[0].notes[0].pitch).toBe(60);
    expect(song.warnings[0]).toMatch(/damaged or cut short/);
  });

  it('refuses what it cannot read, in plain words', () => {
    expect(() => MIDIImport.parse(new Uint8Array(40))).toThrow('not a standard MIDI file');
    expect(() => MIDIImport.parse(file(0, END))).toThrow('no notes');
    expect(() => MIDIImport.parse(file(2, END))).toThrow('format 2');
  });

  it('round-trips through the exporter, with only drums on channel 10', () => {
    const notes = [{ pitch: 60, startBeat: 0, durationBeats: 1, velocity: 40 }, { pitch: 60, startBeat: 1, durationBeats: 3, velocity: 110 }];
    const clips = Array.from({ length: 12 }, (_, i) => ({ type: 'midi', trackId: i, name: `Part ${i}`, program: i, startBeat: 0, notes, isDrums: i === 3 }));
    const back = MIDIImport.parse(MIDIExport.encode(clips, 104));
    expect(back.bpm).toBe(104);
    expect(back.tracks.map(t => t.name)).toEqual(clips.map(c => c.name));
    expect(back.clips.map(c => c.isDrums)).toEqual(clips.map(c => c.isDrums));
    expect(back.clips[11].program).toBe(11);
    back.clips.forEach(c => expect(shape(c)).toEqual([[60, 0, 1, 40], [60, 1, 3, 110]]));
  });
});
