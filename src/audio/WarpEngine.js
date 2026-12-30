// Warp markers anchor audio time positions to beat positions, enabling tempo-matched playback.
// A warp marker { id, audioTime, beatTime } means:
//   at project beat `beatTime`, play the audio sample at `audioTime` seconds.
// Between markers, linear interpolation of playback rate is applied.

let _wid = 1;
const SESSION = Date.now().toString(36); // saved markers keep their ids
export const mkWarpId = () => `w${SESSION}_${_wid++}`;

export const WarpEngine = {
  // Compute playback position and local rate for a clip at a given project beat.
  // markers must be sorted by beatTime.
  // `beatTime` counts from the start of the clip; `natural` is the clip's own speed.
  getPlayback(markers, beatTime, bpm, natural = 1) {
    const sorted     = [...(markers ?? [])].sort((a, b) => a.beatTime - b.beatTime);
    const secPerBeat = 60 / bpm;
    const speed = (audioSpan, beatSpan) =>
      (beatSpan > 0 ? Math.max(0.05, Math.min(16, audioSpan / (beatSpan * secPerBeat))) : natural);
    let from = { audioTime: 0, beatTime: 0 };
    for (const to of sorted) {
      if (beatTime < to.beatTime) {
        const rate = speed(to.audioTime - from.audioTime, to.beatTime - from.beatTime);
        return { audioTime: from.audioTime + (beatTime - from.beatTime) * secPerBeat * rate, playbackRate: rate };
      }
      from = to;
    }
    return { audioTime: from.audioTime + (beatTime - from.beatTime) * secPerBeat * natural, playbackRate: natural };
  },

  // Sets a source to follow the markers. Returns how long the clip then lasts, in seconds.
  apply(src, markers, time, bpm, natural = 1) {
    const at = (beat) => this.getPlayback(markers, beat, bpm, natural);
    src.playbackRate.value = at(0).playbackRate;
    let last = 0;
    for (const { beatTime } of markers ?? []) {
      if (beatTime > 0) src.playbackRate.setValueAtTime(at(beatTime).playbackRate, time + beatTime * 60 / bpm);
      last = Math.max(last, beatTime);
    }
    return last * 60 / bpm + Math.max(0, src.buffer.duration - at(last).audioTime) / natural;
  },

  // Auto-detect transients in an AudioBuffer and create warp markers at each transient
  async detectTransients(audioBuffer, bpm, clipStartBeat, sensitivity = 0.5) {
    const sr       = audioBuffer.sampleRate;
    const data     = audioBuffer.getChannelData(0);
    const hopSize  = Math.floor(sr * 0.01); // 10ms hops
    const markers  = [];
    let   prevRMS  = 0;
    const threshold = 0.15 + sensitivity * 0.4;

    for (let i = hopSize; i < data.length - hopSize; i += hopSize) {
      let sum = 0;
      for (let j = 0; j < hopSize; j++) sum += data[i + j] ** 2;
      const rms = Math.sqrt(sum / hopSize);
      const flux = rms - prevRMS;
      if (flux > threshold && i > hopSize * 3) {
        const audioTime = i / sr;
        const beatTime  = (audioTime / (60 / bpm));
        markers.push({ id: mkWarpId(), audioTime, beatTime });
        i += hopSize * 4; // Skip ahead to avoid dense detections
      }
      prevRMS = rms;
    }
    return markers;
  },

  // Snap all warp marker beat positions to nearest beat grid
  snapToGrid(markers, grid = 0.25) {
    return markers.map(m => ({
      ...m,
      beatTime: Math.round(m.beatTime / grid) * grid,
    }));
  },
};
