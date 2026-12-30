import { createEffect } from './effects.js';

export class TrackBus {
  constructor(ctx, masterInput, { volume = 80, pan = 0, mute = false, eq = {}, inserts = [] } = {}) {
    this.ctx = ctx;
    this._volume = volume;
    this._muted = mute;
    this._eq = { low: 0, mid: 0, high: 0, ...eq };

    // ── 3-band EQ ──────────────────────────────────────
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqLow.frequency.value = 120;
    this.eqLow.gain.value = this._eq.low;

    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = 'peaking';
    this.eqMid.frequency.value = 1500;
    this.eqMid.Q.value = 0.9;
    this.eqMid.gain.value = this._eq.mid;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';
    this.eqHigh.frequency.value = 8000;
    this.eqHigh.gain.value = this._eq.high;

    // ── Fader ───────────────────────────────────────────
    this.fader = ctx.createGain();
    this.fader.gain.value = mute ? 0 : volume / 100;

    // ── Pan ─────────────────────────────────────────────
    this.panner = ctx.createStereoPanner();
    this.panner.pan.value = pan / 100;

    // ── Ducking (see setSidechain) ──────────────────────
    this.duck = ctx.createGain();

    // ── Post-fader analyser (reads signal after fader) ──
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;

    // ── Chain ───────────────────────────────────────────
    // input → eqLow → eqMid → eqHigh → [inserts] → fader → panner → duck → analyser → master
    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.fader.connect(this.panner);
    this.panner.connect(this.duck);
    this.duck.connect(this.analyser);
    this.analyser.connect(masterInput);

    // Insert effect slots (null = bypassed) — 8 slots: REV DLY DIST CHO PHA FLG BIT TAPE
    this._inserts = Array(8).fill(null).map((_, i) => (inserts[i] ? createEffect(ctx, inserts[i].type, inserts[i].params) : null));
    // Plugin rack instances (ordered, unlimited) — chained after inserts, before the fader
    this._plugins = [];
    // External chain edges we created ourselves, so rebuilds only tear those down
    // instead of blanket-disconnecting nodes (which would also sever an effect's
    // own internal dry/wet routing).
    this._chainLinks = [];
    this._rebuildChain();

    // Sources connect to this entry point
    this.input = this.eqLow;

    this._analyserBuf = new Float32Array(this.analyser.fftSize);
  }

  // ── Mutations ────────────────────────────────────────
  setVolume(v) {
    this._volume = v;
    if (!this._muted) this.fader.gain.linearRampToValueAtTime(v / 100, this.ctx.currentTime + 0.01);
  }

  setMute(muted) {
    this._muted = muted;
    this.fader.gain.linearRampToValueAtTime(
      muted ? 0 : this._volume / 100,
      this.ctx.currentTime + 0.01,
    );
  }

  setPan(p) { this.panner.pan.value = p / 100; }

  setEQ(band, gainDb) {
    const node = { low: this.eqLow, mid: this.eqMid, high: this.eqHigh }[band];
    if (!node) return;
    this._eq[band] = gainDb;
    node.gain.linearRampToValueAtTime(gainDb, this.ctx.currentTime + 0.02);
  }

  // Turns this track down whenever `source`, another track's bus, makes a sound. It listens
  // before the source's own ducking, so two tracks may duck each other.
  setSidechain(source) {
    if (this._key) {
      try { this._key.from.disconnect(this._key.level); } catch { /* the source is gone */ }
      this._key.level.disconnect(); this._key.smooth.disconnect();
      this._key = null;
    }
    if (!source || source === this) return;
    const level = this.ctx.createWaveShaper(); // loudness → how far to turn down
    level.curve = Float32Array.from({ length: 1025 }, (_, i) => -Math.min(0.85, Math.abs(i / 512 - 1) * 4));
    const smooth = this.ctx.createBiquadFilter();
    smooth.type = 'lowpass'; smooth.frequency.value = 10; smooth.Q.value = -6; // Q this low never overshoots
    source.panner.connect(level);
    level.connect(smooth);
    smooth.connect(this.duck.gain);
    this._key = { from: source.panner, level, smooth };
  }

  // ── Insert effects + plugin rack chain ─────────────────
  // Chain order: eqHigh → insert slots 0-7 → plugin rack instances → fader.
  // Only ever disconnects the external links this method itself created, so
  // an effect/plugin's own internal routing (e.g. dry/wet fan-out) survives
  // repeated rebuilds when other slots/plugins are added or removed.
  _rebuildChain() {
    this._chainLinks.forEach(([from, to]) => { try { from.disconnect(to); } catch {} });
    this._chainLinks = [];
    let node = this.eqHigh;
    const link = (to) => { node.connect(to); this._chainLinks.push([node, to]); };
    for (const ins of this._inserts) {
      if (!ins) continue;
      link(ins.inputNode);
      node = ins.outputNode;
    }
    for (const p of this._plugins) {
      link(p.node.inputNode);
      node = p.node.outputNode;
    }
    link(this.fader);
  }

  setInsert(slot, effect) {
    const old = this._inserts[slot];
    if (old?.destroy) old.destroy();
    this._inserts[slot] = effect ?? null;
    this._rebuildChain();
  }

  getInsert(slot) { return this._inserts[slot] ?? null; }

  // EQ and insert effects, in the form the constructor takes. Volume, pan and mute live on the track.
  getSettings() {
    return { eq: { ...this._eq }, inserts: this._inserts.map(i => (i ? { type: i.type, params: { ...i.params } } : null)) };
  }

  // ── Plugin rack (unlimited, ordered) ──────────────────
  addPlugin(instance) {
    this._plugins.push(instance);
    this._rebuildChain();
  }

  removePlugin(instanceId) {
    const inst = this._plugins.find(p => p.instanceId === instanceId);
    if (!inst) return;
    this._plugins = this._plugins.filter(p => p.instanceId !== instanceId);
    this._rebuildChain();
    try { inst.node.destroy?.(); } catch {}
  }

  getPlugins() { return this._plugins; }

  setEQFreq(band, hz) {
    const node = { low: this.eqLow, mid: this.eqMid, high: this.eqHigh }[band];
    if (node) node.frequency.value = hz;
  }

  // ── Metering ─────────────────────────────────────────
  getLevel() {
    this.analyser.getFloatTimeDomainData(this._analyserBuf);
    let sum = 0;
    for (let i = 0; i < this._analyserBuf.length; i++) {
      sum += this._analyserBuf[i] * this._analyserBuf[i];
    }
    return Math.min(1, Math.sqrt(sum / this._analyserBuf.length) * 5);
  }

  // ── Teardown ─────────────────────────────────────────
  disconnect() {
    this.setSidechain(null);
    this._inserts.forEach(ins => { if (ins?.destroy) ins.destroy(); });
    this._plugins.forEach(p => { try { p.node.destroy?.(); } catch {} });
    [this.eqLow, this.eqMid, this.eqHigh, this.fader, this.panner, this.duck, this.analyser]
      .forEach(n => { try { n.disconnect(); } catch {} });
  }
}
