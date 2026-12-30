// StemExport.js — one WAV per track, with that track's instrument, fader, pan, EQ and
// effects, but without the mastering, so the stems can be mixed again elsewhere.
import { Bouncer, encodeWAV, renderSong } from './Bouncer.js';
import { isAudible } from './notes.js';
import { STEP_ROWS } from './sequence.js';

function trackHasContent(track, { steps, clips, arp }) {
  if (STEP_ROWS.some(([name]) => name === track.name) && steps?.[track.name]?.some(Boolean)) return true;
  if (arp?.enabled && arp.notes.length && arp.trackId === track.id) return true;
  return (clips ?? []).some(c => c.trackId === track.id && (c.notes?.length || c.audioBuffer));
}

export const StemExport = {
  /**
   * Renders each track you can hear and downloads them one after another.
   *
   * @param {object} state      as for renderSong
   * @param {object} [options]
   * @param {number} [options.numBars=8]
   * @param {number} [options.sampleRate=44100]
   * @param {Function} [options.onProgress] - called as onProgress(completedIndex, total)
   */
  async export(state, { numBars = 8, sampleRate = 44100, onProgress } = {}) {
    const tracks = state.tracks ?? [];
    const exportable = tracks.filter(t => isAudible(t, tracks) && trackHasContent(t, state));
    const names = new Map(); // two tracks may share a name

    for (const [i, track] of exportable.entries()) {
      const buffer = await renderSong(state, { numBars, sampleRate, trackIds: [track.id], mastering: false });
      const slug = (track.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `track-${track.id}`;
      const seen = (names.get(slug) ?? 0) + 1;
      names.set(slug, seen);
      // Browsers block downloads that start at the same moment.
      if (i) await new Promise(resolve => setTimeout(resolve, 600));
      Bouncer.download(encodeWAV(buffer), `stem-${slug}${seen > 1 ? `-${seen}` : ''}.wav`);
      onProgress?.(i + 1, exportable.length);
    }
  },
};
