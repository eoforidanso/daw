import { TrackBus } from './TrackBus.js';
import { MasterBus } from './MasterBus.js';

class AudioEngine {
  constructor() {
    this._ctx = null;
    this.master = null;
    this.masterGain = null;
    this.masterAnalyser = null;
    this.trackBuses = new Map();
    this._transportStart = null;
    this._startBeat = 0;
    this._bpm = 120;
  }

  get ctx() {
    if (!this._ctx) this._boot();
    return this._ctx;
  }

  _boot() {
    this._ctx = new (window.AudioContext || window.webkitAudioContext)();

    this.masterAnalyser = this._ctx.createAnalyser();
    this.masterAnalyser.fftSize = 2048;
    this.masterAnalyser.smoothingTimeConstant = 0.8;
    this.masterAnalyser.connect(this._ctx.destination);

    this.master     = new MasterBus(this._ctx, this.masterAnalyser);
    this.masterGain = this.master.input;

    // ── Send/return buses ──────────────────────────────────────────
    // Tracks can send to FX A or FX B; returns go into masterGain
    this.sendReturnA = this._ctx.createGain(); // e.g. reverb send
    this.sendReturnB = this._ctx.createGain(); // e.g. delay send
    this.sendReturnA.gain.value = 1;
    this.sendReturnB.gain.value = 1;
    this.sendReturnA.connect(this.masterGain);
    this.sendReturnB.connect(this.masterGain);

    // ── LUFS estimation (moving RMS over 400ms window) ────────────
    this._lufsBuffer = [];
    this._lufsMs = 400;
  }

  resume() {
    const c = this.ctx;
    if (c.state === 'suspended') c.resume();
    return c;
  }

  setMasterVolume(v)          { if (this.ctx) this.master.setVolume(v); }
  setMasterEQ(id, band)       { if (this.ctx) this.master.setEQ(id, band); }
  setMixEffects(effects)      { if (this.ctx) this.master.setEffects(effects); }

  setMasterComp(settings)     { this.master?.setCompressor(settings); }
  getMasterCompReduction()    { return this.master?.compressor.reduction ?? 0; }
  setMasterLimiter(settings)  { this.master?.setLimiter(settings); }
  getMasterLimiterReduction() { return this.master?.limiter.reduction ?? 0; }
  getMasterSettings()         { return this.ctx && this.master.getSettings(); }
  applyMasterSettings(s)      { if (this.ctx) this.master.applySettings(s); }

  // ── Mastering suite (stereo width + multiband) ────────────────────
  setStereoWidth(v)          { this.master?.mastering.setStereoWidth(v); }
  setStereoBypass(bypassed)  { this.master?.mastering.setStereoBypass(bypassed); }
  setBandComp(band, opts)    { this.master?.mastering.setBandComp(band, opts); }
  setBandBypass(bypassed)    { this.master?.mastering.setBandBypass(bypassed); }
  getBandReduction(band)     { return this.master?.mastering.getBandReduction(band) ?? 0; }
  getStereoWidth()           { return this.master?.mastering.getStereoWidth() ?? 1; }
  isStereoBypassed()         { return this.master?.mastering.isStereoBypassed() ?? false; }
  isBandBypassed()           { return this.master?.mastering.isBandBypassed() ?? false; }
  getBandComp(band)          { return this.master?.mastering.getBandComp(band) ?? { threshold: -24, ratio: 3 }; }
  getMasterLimiter()         { return this.master?.getSettings().limiter ?? { threshold: -1, release: 0.05 }; }

  // Integrated LUFS approximation (momentary RMS → LUFS-M ≈ -0.691 + 10*log10(RMS²))
  getLUFS() {
    if (!this.masterAnalyser) return -70;
    const buf = new Float32Array(this.masterAnalyser.fftSize);
    this.masterAnalyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    if (rms < 1e-9) return -70;
    return Math.max(-70, -0.691 + 10 * Math.log10(rms * rms));
  }

  // ── Track buses ─────────────────────────────────────────────────
  createBus(trackId, opts = {}) {
    const existing = this.trackBuses.get(trackId);
    if (existing) existing.disconnect();
    const bus = new TrackBus(this.ctx, this.masterGain, opts);
    this.trackBuses.set(trackId, bus);
    return bus;
  }

  getBus(trackId) { return this.trackBuses.get(trackId); }

  removeBus(trackId) {
    const bus = this.trackBuses.get(trackId);
    if (bus) { bus.disconnect(); this.trackBuses.delete(trackId); }
  }

  // ── Master level ─────────────────────────────────────────────────
  getFFTData() {
    if (!this.masterAnalyser) return null;
    const buf = new Uint8Array(this.masterAnalyser.frequencyBinCount);
    this.masterAnalyser.getByteFrequencyData(buf);
    return buf;
  }

  getMasterLevel() {
    if (!this.masterAnalyser) return 0;
    const buf = new Float32Array(this.masterAnalyser.fftSize);
    this.masterAnalyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  }

  // ── Transport clock ──────────────────────────────────────────────
  startTransport(bpm, startBeat = 0, delaySec = 0) {
    this._bpm = bpm;
    this._startBeat = startBeat;
    this._transportStart = this.ctx.currentTime + delaySec;
  }

  // Carries on from the current beat at the new speed.
  setTempo(bpm) {
    if (this._transportStart !== null && this.ctx.currentTime > this._transportStart) {
      this._startBeat = this.getCurrentBeat();
      this._transportStart = this.ctx.currentTime;
    }
    this._bpm = bpm;
  }

  getCurrentBeat() {
    if (this._transportStart === null) return 0;
    const elapsed = Math.max(0, this.ctx.currentTime - this._transportStart);
    return this._startBeat + (elapsed * this._bpm) / 60;
  }

  beatToTime(beat) {
    if (this._transportStart === null) return this.ctx.currentTime;
    return (beat - this._startBeat) * (60 / this._bpm) + this._transportStart;
  }

  get baseLatencyMs() {
    try {
      const c = this.ctx;
      return Math.round(((c.baseLatency || 0) + (c.outputLatency || 0)) * 1000);
    } catch { return 0; }
  }

  destroy() {
    this.trackBuses.forEach(b => b.disconnect());
    this.trackBuses.clear();
    this.master?.disconnect();
    this._ctx?.close();
    this._ctx = null;
  }
}

export const engine = new AudioEngine();
