// WAV export — renders the project offline through the same instruments, track
// buses and master section as live playback, so the file is what you hear.
import { TrackBus } from './TrackBus.js';
import { MasterBus } from './MasterBus.js';
import { pluginRegistry } from './PluginAPI.js';
import { applyAutomation, applyClipAutomation, applyModSlots } from './AutomationEngine.js';
import { mixEffects } from './effects.js';
import { playRange, playSteps } from './sequence.js';
import { isAudible, meterOf, songBeats, velocityAt } from './notes.js';

function writeStr(v, off, str) {
  for (let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i));
}

export function encodeWAV(buffer) {
  const nc  = buffer.numberOfChannels;
  const sr  = buffer.sampleRate;
  const len = buffer.length;
  const bps = 16;
  const dataBytes = len * nc * 2;
  const ab  = new ArrayBuffer(44 + dataBytes);
  const v   = new DataView(ab);

  writeStr(v, 0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true);
  writeStr(v, 8, 'WAVE'); writeStr(v, 12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true);
  v.setUint16(34, bps, true); writeStr(v, 36, 'data');
  v.setUint32(40, dataBytes, true);

  const chs = Array.from({ length: nc }, (_, c) => buffer.getChannelData(c));
  let off = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < nc; c++) {
      const s = Math.max(-1, Math.min(1, chs[c][i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

// ── Rendering ─────────────────────────────────────────────────────────────────

const TAIL_SEC  = 3;     // room for reverb and echoes to die away
// A browser's compressors take a moment to reach full level, even in silence. Without
// this run-up, which is cut off again, the first beat of every file was 4 dB too quiet.
export const LEAD_SEC = 0.5;
const AHEAD_SEC = 0.15;  // notes are placed this long before they sound

const movesDuringSong = ({ clips = [], autoLanes = [], modSlots = [] }) =>
  autoLanes.some(l => l.points.length) || modSlots.some(s => s.enabled) ||
  clips.some(c => c.automation?.some(l => l.points.length));

// Moving a fader during an offline render needs OfflineAudioContext.suspend, which Firefox does not have.
export const automationLost = (state) =>
  movesDuringSong(state) && typeof globalThis.OfflineAudioContext?.prototype?.suspend !== 'function';

/**
 * @param {object} state  bpm, tracks, clips, steps, stepProbs, stepVels, synthParams, autoLanes,
 *                        mix (effects and mastering, see captureMix), and what is switched on
 *                        right now: arp, chordMode, morph, modSlots
 * @param {object} options
 * @param {number[]} [options.trackIds] only these tracks
 * @param {boolean}  [options.mastering=true] false leaves out the mastering, for stems
 * @returns {Promise<AudioBuffer>}
 */
export async function renderSong(state, { numBars = 16, sampleRate = 44100, trackIds, mastering = true, onProgress } = {}) {
  const { bpm = 128, clips = [], steps = {}, stepProbs, stepVels, synthParams, autoLanes = [], modSlots = [], chordMode, arp, morph, warpMarkers, mix = {} } = state;
  const timeSig   = mix.feel?.timeSig;
  const sidechain = mix.sidechain ?? {}; // track → the track that ducks it
  const heard  = (id) => !trackIds || trackIds.includes(id);
  // A stem still ducks, so the track behind the ducking plays too, unheard.
  const wanted = (id) => heard(id) || trackIds.some(t => sidechain[t] === id);
  const tracks = (state.tracks ?? []).map(t => ({ ...t, mute: !wanted(t.id) || !isAudible(t, state.tracks) }));

  const spb     = 60 / bpm;
  const endBeat = numBars * meterOf(timeSig).beats;
  const endSec  = endBeat * spb;
  const ctx     = new OfflineAudioContext(2, Math.ceil(sampleRate * (LEAD_SEC + endSec + TAIL_SEC)), sampleRate);

  const master = new MasterBus(ctx, ctx.destination);
  master.applySettings(mastering ? mix.master : NO_MASTERING);

  if (mastering) master.setEffects(mixEffects(synthParams));

  const buses = new Map();
  const unheard = ctx.createGain();
  unheard.gain.value = 0;
  unheard.connect(ctx.destination);
  for (const t of tracks) {
    if (t.mute) continue;
    const { eq, inserts, plugins = [] } = mix.tracks?.[t.id] ?? {};
    const bus = new TrackBus(ctx, heard(t.id) ? master.input : unheard, { volume: t.volume, pan: t.pan, eq, inserts });
    plugins.forEach(p => bus.addPlugin(pluginRegistry.instantiate(p.pluginId, ctx, p.params)));
    buses.set(t.id, bus);
  }
  buses.forEach((bus, id) => bus.setSidechain(buses.get(sidechain[id])));
  const mixer   = { getBus: (id) => buses.get(id) };
  const destFor = (id) => buses.get(id)?.input ?? master.input;
  const timeOf  = (beat, track) => Math.max(0, LEAD_SEC + beat * spb + (track?.latencyComp ?? 0) / 1000);
  const loop    = songBeats(clips, timeSig);
  const song    = { clips, tracks, bpm, synthParams, chordMode, warpMarkers, arp: arp && wanted(arp.trackId) ? arp : null };
  const grid    = { tracks, steps, stepProbs, stepVels, feel: mix.feel, morph, autoLanes, only: trackIds };

  // A finished note left plugged in still costs time, and a long song has thousands.
  let ringing = [];
  const onVoice = (voice) => ringing.push(voice);
  const unplugFinished = (now) => {
    ringing = ringing.filter(v => v.end > now || v.amp.disconnect());
  };

  let placed = 0; // beats
  const placeUntil = (sec) => { // seconds into the song, as in moveFaders
    const to = Math.min(endBeat, sec / spb);
    if (to <= placed) return;
    playRange(song, placed, to, { ctx, loop, timeOf, destFor, onVoice });
    playSteps(grid, placed, to, { ctx, loop, timeOf, destFor, onVoice });
    placed = to;
  };
  const moveFaders = (sec) => {
    const beat = (sec / spb) % loop;
    applyAutomation(autoLanes, beat, mixer);
    applyClipAutomation(clips, beat, mixer);
    applyModSlots(modSlots, sec, mixer, id => velocityAt(clips, id, beat));
  };

  const moving = movesDuringSong(state);
  let failure  = null;
  if (typeof ctx.suspend === 'function') {
    // Work through the song a little at a time: a long one would otherwise hold
    // every note in memory at once, and faders could not move.
    const every     = moving ? 0.025 : 1; // seconds
    const perSecond = Math.round(1 / every);
    const tick = (i) => {
      const now  = i * every;
      const at   = Math.max(0, now - LEAD_SEC);
      if (moving) moveFaders(at);
      if (i % perSecond === 0) {
        unplugFinished(now);
        placeUntil(at + 1 + AHEAD_SEC);
        onProgress?.(Math.min(80, Math.round((at / endSec) * 80)));
      }
      const next = now + every;
      if (next >= LEAD_SEC + endSec) return;
      ctx.suspend(next).then(() => {
        try { tick(i + 1); } catch (e) { failure = e; }
        ctx.resume();
      });
    };
    tick(0);
  } else {
    placeUntil(endSec);
  }

  const buffer = await ctx.startRendering();
  if (failure) throw failure;
  return withoutLead(ctx, buffer);
}

function withoutLead(ctx, buffer) {
  const skip = Math.round(LEAD_SEC * buffer.sampleRate);
  const out  = ctx.createBuffer(buffer.numberOfChannels, Math.max(1, buffer.length - skip), buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) out.getChannelData(c).set(buffer.getChannelData(c).subarray(skip));
  return out;
}

// Stems keep the track's own sound and level; only the safety limiter stays on.
const NO_MASTERING = { widthOff: true, bandsOff: true, comp: { threshold: 0, ratio: 1 } };

// ── Public API ────────────────────────────────────────────────────────────────

export const Bouncer = {
  async bounce(state, options = {}) {
    const buffer = await renderSong(state, options);
    options.onProgress?.(82);
    const wav = encodeWAV(buffer);
    options.onProgress?.(100);
    return wav;
  },

  download(blob, name = 'void-station-mix.wav') {
    const url = URL.createObjectURL(blob);
    const a   = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },

  formatDuration(bpm, bars, timeSig) {
    const s = Math.round((60 / bpm) * meterOf(timeSig).beats * bars);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  },
};
