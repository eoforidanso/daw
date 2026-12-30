import { useReducer, useRef, useCallback, useMemo, useState, useEffect } from 'react';
import { engine }                       from '../audio/engine.js';
import { createReverb, createDelay, createDistortion, createChorus,
         createPhaser, createFlanger, createBitcrusher, createTapeSaturation } from '../audio/effects.js';
import { Recorder }                     from '../audio/Recorder.js';
import { midiEngine }                   from '../audio/MIDIEngine.js';
import { applyAutomation, applyClipAutomation, mkPtId } from '../audio/AutomationEngine.js';
import { withLatencyComp }              from '../audio/timing.js';
import { Freezer }                      from '../audio/Freezer.js';
import { ProjectIO }                    from '../audio/ProjectIO.js';
import { pluginRegistry }               from '../audio/PluginAPI.js';
import { WarpEngine }                   from '../audio/WarpEngine.js';
import { drumVoice, noteDuration, noteGain, notePitch, occurrences, songBeats } from '../audio/notes.js';
import '../plugins/index.js'; // self-registers built-ins

// ── Arp sequence builder ──────────────────────────────────────────
function buildArpSequence(chord, pattern, octaves) {
  if (!chord?.length) return [];
  const sorted = [...chord].sort((a, b) => a - b);
  let notes = [];
  for (let o = 0; o < octaves; o++) notes = [...notes, ...sorted.map(p => p + o * 12)];
  switch (pattern) {
    case 'down':   return [...notes].reverse();
    case 'bounce': return notes.length < 2 ? notes : [...notes, ...[...notes].reverse().slice(1, -1)];
    case 'random': {
      const s = [...notes];
      for (let i = s.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [s[i], s[j]] = [s[j], s[i]];
      }
      return s;
    }
    default: return notes;
  }
}

// Chord semitone intervals above root
const CHORD_INTERVALS = {
  maj:  [0, 4, 7],
  min:  [0, 3, 7],
  dom7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  sus4: [0, 5, 7],
  dim:  [0, 3, 6],
  aug:  [0, 4, 8],
};

// ── Real-time synth voice for MIDI clip playback ──────────────────
const liveVoices = new Set(); // { osc, amp } of notes still sounding or about to
function keepVoice(osc, amp) {
  const voice = { osc, amp };
  liveVoices.add(voice);
  osc.onended = () => liveVoices.delete(voice);
}
function silenceVoices(ctx) {
  const now = ctx.currentTime;
  liveVoices.forEach(({ osc, amp }) => {
    try {
      amp.gain.cancelScheduledValues(now);
      amp.gain.setTargetAtTime(0, now, 0.01);
      osc.stop(now + 0.08);
    } catch { /* already ended */ }
  });
  liveVoices.clear();
}

function scheduleClipNote(ctx, pitch, time, durSec, trackId, params, chordIntervals = null, level = 1) {
  const freq = 440 * Math.pow(2, (pitch - 69) / 12);
  if (freq > ctx.sampleRate / 2 - 100 || freq < 20) return;
  const bus  = engine.getBus(trackId);
  const dest = bus?.input ?? engine.masterGain;
  const { osc1Type = 'sawtooth', filterCutoff = 2000, filterRes = 20,
          attack = 10, decay = 20, sustain = 70, release = 30 } = params ?? {};
  const osc = ctx.createOscillator();
  osc.type  = ['sawtooth','sine','square','triangle'].includes(osc1Type) ? osc1Type : 'sawtooth';
  osc.frequency.value = freq;
  const flt = ctx.createBiquadFilter();
  flt.type = 'lowpass';
  flt.frequency.value = Math.min(Math.max(80, filterCutoff), 18000);
  flt.Q.value = Math.max(0.01, filterRes / 10);
  const amp = ctx.createGain();
  const atk = Math.max(0.003, attack  / 5000);
  const dec = Math.max(0.003, decay   / 5000);
  const sus = Math.max(0.001, sustain / 250) * level;
  const rel = Math.max(0.02,  release / 2000);
  amp.gain.setValueAtTime(0, time);
  amp.gain.linearRampToValueAtTime(sus, time + atk);
  amp.gain.linearRampToValueAtTime(sus * 0.7, time + atk + dec);
  amp.gain.setValueAtTime(sus * 0.7, time + durSec);
  amp.gain.linearRampToValueAtTime(0, time + durSec + rel);
  osc.connect(flt); flt.connect(amp); amp.connect(dest);
  osc.start(time); osc.stop(time + durSec + rel + 0.05);
  keepVoice(osc, amp);
  // Chord mode: schedule additional voices for chord tones above root
  if (chordIntervals && chordIntervals.length > 1) {
    for (const semis of chordIntervals.slice(1)) {
      const chordFreq = 440 * Math.pow(2, (pitch + semis - 69) / 12);
      if (chordFreq >= ctx.sampleRate / 2 - 100) continue;
      const co = ctx.createOscillator();
      co.type = ['sawtooth','sine','square','triangle'].includes(osc1Type) ? osc1Type : 'sawtooth';
      co.frequency.value = chordFreq;
      const ca = ctx.createGain();
      ca.gain.setValueAtTime(0, time);
      ca.gain.linearRampToValueAtTime(sus * 0.6, time + atk);
      ca.gain.linearRampToValueAtTime(sus * 0.4, time + atk + dec);
      ca.gain.setValueAtTime(sus * 0.4, time + durSec);
      ca.gain.linearRampToValueAtTime(0, time + durSec + rel);
      co.connect(ca); ca.connect(dest);
      co.start(time); co.stop(time + durSec + rel + 0.05);
      keepVoice(co, ca);
    }
  }
}

// ── ID helpers ────────────────────────────────────────────────────
// The counters restart with the page but saved projects keep their ids, so each
// session adds its own prefix; otherwise editing one note could change another.
const SESSION = Date.now().toString(36);
let _cid = 1, _nid = 1, _lid = 1;
const cuid = () => `c${SESSION}_${_cid++}`;
const nuid = () => `n${SESSION}_${_nid++}`;
const luid = () => `l${SESSION}_${_lid++}`;

// ── Clip & note defaults ──────────────────────────────────────────
function mkNote(pitch, startBeat, durationBeats = 0.5, velocity = 100) {
  return { id: nuid(), pitch, startBeat, durationBeats, velocity };
}

function makeInitialClips() {
  const bass = [
    mkNote(36, 0, 0.5, 110), mkNote(36, 0.5, 0.25, 80),
    mkNote(43, 1, 0.75, 100), mkNote(41, 2, 0.5, 90),
    mkNote(38, 2.5, 0.5, 85), mkNote(36, 3, 1, 110),
    mkNote(36, 4, 0.5, 100), mkNote(43, 5, 1, 90),
    mkNote(38, 6.5, 0.5, 95), mkNote(36, 7, 1, 110),
  ];
  const lead = [
    mkNote(60, 0, 0.5, 100), mkNote(64, 0.5, 0.5, 90),
    mkNote(67, 1, 0.5, 85),  mkNote(69, 1.5, 0.5, 80),
    mkNote(67, 2, 1, 95),    mkNote(65, 3, 0.5, 90),
    mkNote(64, 3.5, 0.5, 85),mkNote(62, 4, 0.5, 100),
  ];
  return [
    { id: cuid(), trackId: 1, startBeat: 0,  durationBeats: 16, type: 'midi', name: 'KICK A',  color: '#ff6b35', notes: [] },
    { id: cuid(), trackId: 1, startBeat: 16, durationBeats: 16, type: 'midi', name: 'KICK B',  color: '#ff6b35', notes: [] },
    { id: cuid(), trackId: 2, startBeat: 0,  durationBeats: 32, type: 'midi', name: 'SNR A',   color: '#4a9eff', notes: [] },
    { id: cuid(), trackId: 3, startBeat: 0,  durationBeats: 32, type: 'midi', name: 'HH A',    color: '#00d4b4', notes: [] },
    { id: cuid(), trackId: 4, startBeat: 4,  durationBeats: 12, type: 'midi', name: 'CLP A',   color: '#ff4466', notes: [] },
    { id: cuid(), trackId: 5, startBeat: 0,  durationBeats: 16, type: 'midi', name: 'BASS A',  color: '#9b72ff', notes: bass },
    { id: cuid(), trackId: 5, startBeat: 16, durationBeats: 16, type: 'midi', name: 'BASS B',  color: '#9b72ff', notes: [] },
    { id: cuid(), trackId: 6, startBeat: 0,  durationBeats: 8,  type: 'midi', name: 'LEAD A',  color: '#ffbe45', notes: lead },
    { id: cuid(), trackId: 6, startBeat: 16, durationBeats: 8,  type: 'midi', name: 'LEAD B',  color: '#ffbe45', notes: [] },
    { id: cuid(), trackId: 7, startBeat: 0,  durationBeats: 32, type: 'midi', name: 'PAD A',   color: '#00d4b4', notes: [] },
  ];
}

// ── Clips reducer ─────────────────────────────────────────────────
function clipsReducer(state, action) {
  switch (action.type) {
    case 'SET_ALL':      return action.clips;
    case 'ADD':
    case 'ADD_CLIP':     return [...state, action.clip];
    case 'REMOVE_CLIP':  return state.filter(c => c.id !== action.id);
    case 'UPDATE_CLIP':  return state.map(c => c.id === action.id ? { ...c, ...action.updates } : c);
    case 'ADD_NOTE':     return state.map(c => c.id === action.clipId
      ? { ...c, notes: [...(c.notes || []), { id: nuid(), ...action.note }] } : c);
    // Copied clips can share note ids, so an edit names its clip.
    case 'REMOVE_NOTE':  return state.map(c => c.id !== action.clipId ? c :
      ({ ...c, notes: (c.notes || []).filter(n => n.id !== action.noteId) }));
    case 'UPDATE_NOTE':  return state.map(c => c.id !== action.clipId ? c :
      ({ ...c, notes: (c.notes || []).map(n => n.id === action.noteId ? { ...n, ...action.updates } : n) }));
    // ── Clip-level automation (points are clip-local: 0..clip.durationBeats) ──
    case 'ADD_CLIP_AUTO_LANE': return state.map(c => c.id !== action.clipId ? c :
      { ...c, automation: [...(c.automation ?? []), action.lane] });
    case 'REMOVE_CLIP_AUTO_LANE': return state.map(c => c.id !== action.clipId ? c :
      { ...c, automation: (c.automation ?? []).filter(l => l.id !== action.laneId) });
    case 'ADD_CLIP_AUTO_POINT': return state.map(c => c.id !== action.clipId ? c :
      { ...c, automation: (c.automation ?? []).map(l => l.id !== action.laneId ? l :
        { ...l, points: [...l.points, action.point] }) });
    case 'UPDATE_CLIP_AUTO_POINT': return state.map(c => c.id !== action.clipId ? c :
      { ...c, automation: (c.automation ?? []).map(l => l.id !== action.laneId ? l :
        { ...l, points: l.points.map(p => p.id !== action.pointId ? p : { ...p, ...action.updates }) }) });
    case 'REMOVE_CLIP_AUTO_POINT': return state.map(c => c.id !== action.clipId ? c :
      { ...c, automation: (c.automation ?? []).map(l => l.id !== action.laneId ? l :
        { ...l, points: l.points.filter(p => p.id !== action.pointId) }) });
    default: return state;
  }
}

// ── Automation reducer ────────────────────────────────────────────
function autoReducer(state, action) {
  switch (action.type) {
    case 'SET_ALL':        return action.lanes;
    case 'ADD_LANE':       return [...state, action.lane];
    case 'REMOVE_LANE':    return state.filter(l => l.id !== action.id);
    case 'ADD_POINT':      return state.map(l => l.id !== action.laneId ? l :
      { ...l, points: [...l.points, action.point] });
    case 'UPDATE_POINT':   return state.map(l =>
      ({ ...l, points: l.points.map(p => p.id !== action.pointId ? p : { ...p, ...action.updates }) }));
    case 'REMOVE_POINT':   return state.map(l =>
      ({ ...l, points: l.points.filter(p => p.id !== action.pointId) }));
    default: return state;
  }
}

// ── Default step velocity (100 = full) ───────────────────────────
const DEFAULT_VELS = {
  KICK:     Array(16).fill(100),
  SNARE:    Array(16).fill(100),
  'HI-HAT': Array(16).fill(100),
  CLAP:     Array(16).fill(100),
};

// ── Default step probability (all steps fire 100% of the time) ───
const DEFAULT_PROBS = {
  KICK:     Array(16).fill(100),
  SNARE:    Array(16).fill(100),
  'HI-HAT': Array(16).fill(100),
  CLAP:     Array(16).fill(100),
};

// ── Default step sequencer ────────────────────────────────────────
const DEFAULT_STEPS = {
  KICK:    [1,0,0,0, 1,0,0,0, 1,0,0,0, 1,0,0,0].map(Boolean),
  SNARE:   [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0].map(Boolean),
  'HI-HAT':[1,0,1,0, 1,0,1,0, 1,0,1,0, 1,0,1,0].map(Boolean),
  CLAP:    [0,0,0,0, 0,0,0,1, 0,0,0,0, 0,0,1,0].map(Boolean),
};

// ── Drum sound generator ──────────────────────────────────────────
function synthDrum(ctx, masterGain, type, time, trackBus, velocity = 100) {
  const dest   = trackBus?.input ?? masterGain;
  const vScale = Math.max(0.01, Math.min(2, velocity / 100));
  const noise  = (dur) => {
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d   = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf; return src;
  };
  if (type === 'KICK') {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(dest);
    o.frequency.setValueAtTime(160, time);
    o.frequency.exponentialRampToValueAtTime(0.001, time + 0.44);
    g.gain.setValueAtTime(vScale, time); g.gain.exponentialRampToValueAtTime(0.001, time + 0.44);
    o.start(time); o.stop(time + 0.5);
  } else if (type === 'SNARE') {
    const n = noise(0.18), g = ctx.createGain(), f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 2800; f.Q.value = 0.9;
    n.connect(f); f.connect(g); g.connect(dest);
    g.gain.setValueAtTime(0.8 * vScale, time); g.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
    n.start(time); n.stop(time + 0.2);
    const o2 = ctx.createOscillator(), g2 = ctx.createGain();
    o2.connect(g2); g2.connect(dest); o2.frequency.value = 185;
    g2.gain.setValueAtTime(0.3 * vScale, time); g2.gain.exponentialRampToValueAtTime(0.001, time + 0.07);
    o2.start(time); o2.stop(time + 0.1);
  } else if (type === 'HI-HAT') {
    const n = noise(0.07), g = ctx.createGain(), f = ctx.createBiquadFilter();
    f.type = 'highpass'; f.frequency.value = 9000;
    n.connect(f); f.connect(g); g.connect(dest);
    g.gain.setValueAtTime(0.35 * vScale, time); g.gain.exponentialRampToValueAtTime(0.001, time + 0.07);
    n.start(time); n.stop(time + 0.09);
  } else if (type === 'CLAP') {
    [0, 0.008, 0.018].forEach(d => {
      const n = noise(0.1), g = ctx.createGain(), f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 1200; f.Q.value = 0.6;
      n.connect(f); f.connect(g); g.connect(dest);
      g.gain.setValueAtTime(0.5 * vScale, time + d); g.gain.exponentialRampToValueAtTime(0.001, time + d + 0.1);
      n.start(time + d); n.stop(time + d + 0.12);
    });
  }
}

// ── Main hook ─────────────────────────────────────────────────────
export function useDAWEngine(tracks, bpm, synthParams = {}) {
  const [clips, dispatchClips]     = useReducer(clipsReducer, null, makeInitialClips);
  const [autoLanes, dispatchAuto]  = useReducer(autoReducer, []);
  const loopBeats = useMemo(() => songBeats(clips), [clips]);
  const [isPlaying, setIsPlayingState]       = useState(false);
  const [isRecording, setIsRecordingState]   = useState(false);
  const [currentBeat, setCurrentBeat]        = useState(-1);
  const [sequencerSteps, setSequencerSteps]  = useState(DEFAULT_STEPS);
  const [stepProbs, setStepProbs]            = useState(DEFAULT_PROBS);
  const [stepVels,  setStepVels]             = useState(DEFAULT_VELS);
  const [swing, setSwing] = useState(0);
  const [trackSwings, setTrackSwings] = useState({});  // per-drum override; {} = all follow global
  const [morphData, setMorphData] = useState({ amount: 0, targetSteps: null, targetVels: null });
  const [autoRecording, setAutoRecording] = useState(false);
  const [grooveTemplate, setGrooveTemplate] = useState('straight');
  const [chordMode, setChordMode] = useState({ enabled: false, type: 'maj' });
  const [sidechainMap, setSidechainMap] = useState({}); // targetTrackId → sourceTrackId
  // Arpeggiator
  const [arpEnabled,  setArpEnabled]  = useState(false);
  const [arpChord,    setArpChord]    = useState([]);
  const [arpRate,     setArpRate]     = useState('1/8');
  const [arpPattern,  setArpPattern]  = useState('up');
  const [arpOctaves,  setArpOctaves]  = useState(1);
  const [arpGate,     setArpGate]     = useState(0.7);
  const [arpTrackId,  setArpTrackId]  = useState(6);
  const [armedTracks, setArmedTracks]        = useState(new Set());
  const [selectedClipId, setSelectedClipId] = useState(null);
  const [projectName, setProjectName]        = useState('Untitled');
  const [templateVersion, setTemplateVersion] = useState(0);

  // Plugin instances: { [trackId]: [{ pluginId, instanceId, def, node, params }] }
  const [pluginInstances, setPluginInstances] = useState({});

  // Frozen tracks: Set<trackId>
  const [frozenTracks, setFrozenTracks] = useState(new Set());

  // Warp markers: { [clipId]: [{ id, audioTime, beatTime }] }
  const [warpMarkers, setWarpMarkers] = useState({});

  // Input state
  const [inputDevices, setInputDevices]   = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('default');
  const [isMonitoring, setIsMonitoringState]    = useState(false);
  const [inputGain, setInputGainState]          = useState(75);
  const [latencyCompensation, setLatencyCompensation] = useState(0);
  const [inputLevel, setInputLevel]     = useState(0);
  const [inputActive, setInputActive]   = useState(false);

  // MIDI state
  const [midiInputs, setMidiInputs]   = useState([]);
  const [selectedMidiId, setSelectedMidiId] = useState(null);

  // Undo / redo
  const undoStackRef    = useRef([]);
  const redoStackRef    = useRef([]);
  const [undoTick, setUndoTick] = useState(0); // triggers canUndo/canRedo re-reads

  // Mod matrix slots (live ref read by rAF loop)
  const [modSlots, setModSlotsState] = useState([]);
  const modSlotsRef = useRef([]);
  modSlotsRef.current = modSlots;

  const timerRef        = useRef(null);
  const stepRef         = useRef(0);
  const nextTimeRef     = useRef(0);
  const isPlayingRef    = useRef(false);
  const bpmRef          = useRef(bpm);
  const tracksRef       = useRef(tracks);
  const stepsRef        = useRef(sequencerSteps);
  const autoRef         = useRef(autoLanes);
  const clipsRef        = useRef(clips);
  const synthParamsRef  = useRef(synthParams);
  const clipBeatRef     = useRef(0); // clips are scheduled up to this transport beat
  const loopBeatsRef    = useRef(32);
  const audioCacheRef   = useRef(new Map()); // clipId → decoded AudioBuffer (for non-inline buffers)
  const probsRef        = useRef(DEFAULT_PROBS);
  const velsRef         = useRef(DEFAULT_VELS);
  const swingRef        = useRef(0);
  const trackSwingsRef  = useRef({});
  const morphDataRef    = useRef({ amount: 0, targetSteps: null, targetVels: null });
  const morphAutoAmtRef   = useRef(null);
  const autoRecordingRef  = useRef(false);
  const grooveRef         = useRef('straight');
  const chordModeRef      = useRef({ enabled: false, type: 'maj' });
  const trackInsertsRef = useRef(new Map());   // key: `${trackId}:${slot}` → effect instance
  const arpEnabledRef   = useRef(false);
  const arpRateRef      = useRef('1/8');
  const arpGateRef      = useRef(0.7);
  const arpTrackIdRef   = useRef(6);
  const arpSeqRef       = useRef([]);
  // Always keep live: updated each render (safe — scheduler reads asynchronously)
  clipsRef.current       = clips;
  loopBeatsRef.current   = loopBeats;
  synthParamsRef.current = synthParams;
  probsRef.current       = stepProbs;
  velsRef.current        = stepVels;
  swingRef.current       = swing;
  trackSwingsRef.current = trackSwings;
  morphDataRef.current   = morphData;
  autoRecordingRef.current  = autoRecording;
  grooveRef.current         = grooveTemplate;
  chordModeRef.current      = chordMode;
  const recorderRef  = useRef(new Recorder());
  const recStartRef  = useRef(0);
  // Real-time waveform preview while recording: a self-contained analysis
  // tap on the recording stream (not connected to masterGain — no monitoring
  // feedback), sampled on a rAF loop into a rolling peak buffer.
  const recordAnalyserRef  = useRef(null);
  const recordSourceRef    = useRef(null);
  const recordWaveRafRef   = useRef(null);
  const liveWaveformRef    = useRef([]);
  const LIVE_WAVEFORM_LEN  = 300;
  const inputStreamRef   = useRef(null);
  const inputGainRef     = useRef(null);
  const inputSourceRef   = useRef(null);
  const inputAnalyserRef = useRef(null);
  const levelRafRef      = useRef(null);
  const isMonRef         = useRef(false);
  const armedRef         = useRef(armedTracks);
  const devIdRef         = useRef(selectedDeviceId);

  useEffect(() => { bpmRef.current    = bpm; },            [bpm]);
  useEffect(() => { tracksRef.current = tracks; },         [tracks]);
  useEffect(() => { stepsRef.current  = sequencerSteps; }, [sequencerSteps]);
  useEffect(() => { armedRef.current  = armedTracks; },    [armedTracks]);
  useEffect(() => { devIdRef.current  = selectedDeviceId; },[selectedDeviceId]);
  useEffect(() => { autoRef.current   = autoLanes; },      [autoLanes]);
  useEffect(() => { arpEnabledRef.current  = arpEnabled; },  [arpEnabled]);
  useEffect(() => { arpRateRef.current     = arpRate; },     [arpRate]);
  useEffect(() => { arpGateRef.current     = arpGate; },     [arpGate]);
  useEffect(() => { arpTrackIdRef.current  = arpTrackId; },  [arpTrackId]);
  useEffect(() => { arpSeqRef.current = buildArpSequence(arpChord, arpPattern, arpOctaves); },
    [arpChord, arpPattern, arpOctaves]);

  // ── Boot track buses once on mount ──────────────────────────────
  useEffect(() => {
    tracks.forEach(t => {
      if (!engine.getBus(t.id)) engine.createBus(t.id, { volume: t.volume, pan: t.pan, mute: t.mute });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sync track → bus on every track update ───────────────────────
  useEffect(() => {
    tracks.forEach(t => {
      const bus = engine.getBus(t.id);
      if (!bus) return;
      bus.setVolume(t.volume);
      bus.setPan(t.pan);
      bus.setMute(t.mute);
    });
  }, [tracks]);

  // ── Clip, audio and arpeggiator scheduler ────────────────────────
  // Runs on every tick and picks up exactly where the last one stopped, so a
  // note between two 16th steps is never skipped, whatever the tempo.
  const scheduleClips = useCallback(() => {
    const ctx     = engine.ctx;
    const loop    = loopBeatsRef.current;
    const beatNow = engine.getCurrentBeat();
    const spb     = 60 / bpmRef.current;
    // After a stall (a background tab), skip what is long past instead of playing it all at once.
    const from    = Math.max(clipBeatRef.current, beatNow - 0.1 / spb);
    const to      = beatNow + 0.13 / spb;
    if (to <= from) return;
    clipBeatRef.current = to;

    // Clip automation takes precedence over track automation while its clip is playing.
    applyClipAutomation(clipsRef.current, beatNow % loop, engine);

    clipsRef.current.forEach(clip => {
      const tr = tracksRef.current.find(t => t.id === clip.trackId);
      if (!tr || tr.mute) return;
      const clipStart = clip.startBeat ?? 0;
      if (clip.type === 'midi') {
        const cm = chordModeRef.current;
        const intervals = cm.enabled ? (CHORD_INTERVALS[cm.type] ?? null) : null;
        (clip.notes ?? []).forEach(note => {
          occurrences(clipStart + (note.startBeat ?? 0), from, to, loop).forEach(beat => {
            const startT = withLatencyComp(engine.beatToTime(beat), tr.latencyComp, ctx.currentTime);
            if (clip.isDrums) {
              synthDrum(ctx, engine.masterGain, drumVoice(notePitch(note)), startT, engine.getBus(clip.trackId), noteGain(note) * 100);
              return;
            }
            const durSec = Math.max(0.05, noteDuration(note) * spb);
            scheduleClipNote(ctx, notePitch(note), startT, durSec, clip.trackId, synthParamsRef.current, intervals, noteGain(note));
          });
        });
      } else if (clip.type === 'audio') {
        const buf = clip.audioBuffer ?? audioCacheRef.current.get(clip.id);
        if (!buf) return;
        occurrences(clipStart, from, to, loop).forEach(beat => {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(engine.getBus(clip.trackId)?.input ?? engine.masterGain);
          src.start(withLatencyComp(engine.beatToTime(beat), tr.latencyComp, ctx.currentTime));
        });
      }
    });

    if (arpEnabledRef.current && arpSeqRef.current.length > 0) {
      const rateMap      = { '1/4': 1, '1/8': 2, '1/16': 4, '1/32': 8 };
      const stepsPerBeat = rateMap[arpRateRef.current] ?? 2;
      const seq          = arpSeqRef.current;
      const arpTrack     = tracksRef.current.find(t => t.id === arpTrackIdRef.current);
      for (let s = Math.ceil(from * stepsPerBeat); s / stepsPerBeat < to; s++) {
        const when   = withLatencyComp(engine.beatToTime(s / stepsPerBeat), arpTrack?.latencyComp, ctx.currentTime);
        const durSec = Math.max(0.05, (arpGateRef.current / stepsPerBeat) * spb);
        scheduleClipNote(ctx, seq[((s % seq.length) + seq.length) % seq.length], when, durSec, arpTrackIdRef.current, synthParamsRef.current);
      }
    }
  }, []);

  // ── Sequencer scheduler ──────────────────────────────────────────
  const scheduler = useCallback(() => {
    scheduleClips();
    const ctx = engine.ctx;
    const comp = latencyCompensation / 1000;
    const secsPerStep = (60 / bpmRef.current) / 4;
    while (nextTimeRef.current < ctx.currentTime + 0.12) {
      const idx  = stepRef.current;
      const when = Math.max(ctx.currentTime, nextTimeRef.current - comp);
      const steps = stepsRef.current;
      const tr    = tracksRef.current;
      // Morph: use automation override if present, else React state
      const { amount: morphAmtBase, targetSteps: mts, targetVels: mtv } = morphDataRef.current;
      const morphAmt = morphAutoAmtRef.current ?? morphAmtBase;
      const pairs = [['KICK',1],['SNARE',2],['HI-HAT',3],['CLAP',4]];
      pairs.forEach(([name, tid]) => {
        const trackObj = tr.find(x => x.name === name);
        if (trackObj?.mute) return;
        // Per-track swing: use individual override if set, else global swing
        const sw = trackSwingsRef.current[name] !== undefined
          ? trackSwingsRef.current[name]
          : swingRef.current;
        const swingOff = idx % 2 === 1 ? (sw / 100) * secsPerStep * 0.5 : 0;
        // Groove template adds an additional per-step timing offset
        const groovePct = (GROOVES[grooveRef.current] ?? GROOVES.straight)[idx] ?? 0;
        const grooveOff = (groovePct / 100) * secsPerStep;
        const swungWhen = withLatencyComp(when + swingOff + grooveOff, trackObj?.latencyComp, ctx.currentTime);
        const onA = steps[name]?.[idx] ?? false;
        const onB = morphAmt > 0 && mts ? (mts[name]?.[idx] ?? false) : false;
        let effectiveOn   = onA;
        let effectiveProb = probsRef.current[name]?.[idx] ?? 100;
        if (morphAmt > 0 && mts) {
          if (onA && !onB)       effectiveProb = Math.min(effectiveProb, 100 - morphAmt);
          else if (!onA && onB) { effectiveOn = true; effectiveProb = morphAmt; }
          // both on → full prob; both off → effectiveOn stays false
        }
        if (!effectiveOn) return;
        if (effectiveProb < 100 && Math.random() * 100 >= effectiveProb) return;
        const velA = velsRef.current[name]?.[idx] ?? 100;
        const velB = mtv?.[name]?.[idx] ?? 100;
        const vel  = morphAmt === 0 ? velA : Math.round(velA + (velB - velA) * morphAmt / 100);
        synthDrum(ctx, engine.masterGain, name, swungWhen, engine.getBus(tid), vel);
      });
      // Apply automation; capture global extras (morph)
      const beat = idx;
      const autoExtras = applyAutomation(autoRef.current, beat, engine);
      morphAutoAmtRef.current = autoExtras.morph ?? null;

      const delay = Math.max(0, (when - ctx.currentTime) * 1000);
      setTimeout(() => { if (isPlayingRef.current) setCurrentBeat(idx); }, delay);
      nextTimeRef.current += secsPerStep;
      stepRef.current = (stepRef.current + 1) % 16;
    }
    timerRef.current = setTimeout(scheduler, 25);
  }, [latencyCompensation, scheduleClips]);

  const startLiveWaveformTap = useCallback(() => {
    const stream = recorderRef.current.stream;
    if (!stream) return;
    const ctx = engine.ctx;
    const source   = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser); // analysis only — never connected onward, no monitoring feedback
    recordSourceRef.current   = source;
    recordAnalyserRef.current = analyser;
    liveWaveformRef.current   = [];
    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      const arr = liveWaveformRef.current;
      arr.push(peak);
      if (arr.length > LIVE_WAVEFORM_LEN) arr.shift();
      recordWaveRafRef.current = requestAnimationFrame(tick);
    };
    recordWaveRafRef.current = requestAnimationFrame(tick);
  }, []);

  const stopLiveWaveformTap = useCallback(() => {
    cancelAnimationFrame(recordWaveRafRef.current);
    try { recordSourceRef.current?.disconnect(); } catch {}
    try { recordAnalyserRef.current?.disconnect(); } catch {}
    recordSourceRef.current   = null;
    recordAnalyserRef.current = null;
    liveWaveformRef.current   = [];
  }, []);

  const getLiveWaveform = useCallback(() => liveWaveformRef.current, []);

  const setIsPlaying = useCallback(async (playing) => {
    setIsPlayingState(playing);
    isPlayingRef.current = playing;
    if (playing) {
      engine.resume();
      // Drums and clips count from the same moment.
      engine.startTransport(bpmRef.current, 0, 0.05);
      clipBeatRef.current = 0;
      stepRef.current = 0;
      nextTimeRef.current = engine.ctx.currentTime + 0.05;
      scheduler();
      if (armedRef.current.size > 0) {
        try {
          setIsRecordingState(true);
          recStartRef.current = 0;
          await recorderRef.current.start(devIdRef.current);
          startLiveWaveformTap();
        } catch (e) { console.warn('Record start failed:', e.message); setIsRecordingState(false); }
      }
    } else {
      clearTimeout(timerRef.current);
      silenceVoices(engine.ctx); // long notes would ring on after Stop
      setCurrentBeat(-1);
      if (recorderRef.current.isRecording) {
        stopLiveWaveformTap();
        try {
          const audioBuffer   = await recorderRef.current.stop(engine.ctx);
          const waveformData  = Recorder.peaks(audioBuffer);
          const durationBeats = Math.max(0.25, (audioBuffer.duration * bpmRef.current) / 60);
          armedRef.current.forEach(trackId => {
            const track = tracksRef.current.find(t => t.id === trackId);
            dispatchClips({
              type: 'ADD_CLIP',
              clip: {
                id: cuid(), trackId, startBeat: recStartRef.current, durationBeats,
                type: 'audio', name: 'REC', color: track?.color ?? '#ff4466',
                audioBuffer, waveformData,
              },
            });
          });
        } catch (e) { console.warn('Record stop failed:', e.message); }
        setIsRecordingState(false);
      }
    }
  }, [scheduler, startLiveWaveformTap, stopLiveWaveformTap]);

  // ── Piano / MIDI note playback ───────────────────────────────────
  const playNote = useCallback((freq, duration = 0.4, trackId = 6) => {
    engine.resume();
    const ctx = engine.ctx;
    const bus = engine.getBus(trackId);
    const osc = ctx.createOscillator();
    const g   = ctx.createGain();
    osc.type = 'sawtooth'; osc.frequency.value = freq;
    osc.connect(g);
    g.connect(bus?.input ?? engine.masterGain);
    g.gain.setValueAtTime(0.35, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.start(ctx.currentTime); osc.stop(ctx.currentTime + duration + 0.05);
  }, []);

  // ── MIDI init ────────────────────────────────────────────────────
  const initMIDI = useCallback(async () => {
    midiEngine.onNoteOn = (pitch) => {
      playNote(440 * Math.pow(2, (pitch - 69) / 12), 0.5, 6);
    };
    const inputs = await midiEngine.init();
    setMidiInputs([...inputs]);
    setSelectedMidiId(midiEngine.selectedId);
    return inputs;
  }, [playNote]);

  const selectMidiInput = useCallback((id) => {
    midiEngine.select(id); setSelectedMidiId(id);
  }, []);

  // ── Input device ─────────────────────────────────────────────────
  const loadInputDevices = useCallback(async () => {
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
      const all = await navigator.mediaDevices.enumerateDevices();
      const inp = all.filter(d => d.kind === 'audioinput');
      setInputDevices(inp);
      if (inp.length > 0) setSelectedDeviceId(inp[0].deviceId);
      return inp;
    } catch (e) { console.warn('Audio permission:', e.message); return []; }
  }, []);

  const stopInput = useCallback(() => {
    cancelAnimationFrame(levelRafRef.current);
    [inputSourceRef, inputGainRef, inputAnalyserRef].forEach(r => {
      try { r.current?.disconnect(); } catch {}
      r.current = null;
    });
    inputStreamRef.current?.getTracks().forEach(t => t.stop());
    inputStreamRef.current = null;
    setInputLevel(0); setInputActive(false);
  }, []);

  const startInput = useCallback(async (deviceId, gain, monitor) => {
    stopInput();
    engine.resume();
    const ctx = engine.ctx;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
          echoCancellation: false, noiseSuppression: false, autoGainControl: false, latency: 0,
        },
      });
      inputStreamRef.current = stream;
      const source   = ctx.createMediaStreamSource(stream);
      inputSourceRef.current = source;
      const gainNode = ctx.createGain();
      gainNode.gain.value = gain / 100;
      inputGainRef.current = gainNode;
      source.connect(gainNode);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512; analyser.smoothingTimeConstant = 0.6;
      inputAnalyserRef.current = analyser;
      gainNode.connect(analyser);
      if (monitor) gainNode.connect(engine.masterGain);
      const buf = new Float32Array(analyser.fftSize);
      const tick = () => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        setInputLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
        levelRafRef.current = requestAnimationFrame(tick);
      };
      levelRafRef.current = requestAnimationFrame(tick);
      setInputActive(true);
    } catch (e) { console.warn('Input open failed:', e.message); setInputActive(false); }
  }, [stopInput]);

  const setInputGain = useCallback((v) => {
    setInputGainState(v);
    if (inputGainRef.current) inputGainRef.current.gain.value = v / 100;
  }, []);

  const setIsMonitoring = useCallback((mon) => {
    setIsMonitoringState(mon); isMonRef.current = mon;
    if (!inputGainRef.current) return;
    if (mon) { try { inputGainRef.current.connect(engine.masterGain); } catch {} }
    else      { try { inputGainRef.current.disconnect(engine.masterGain); } catch {} }
  }, []);

  const setSelectedDevice = useCallback(async (id) => {
    setSelectedDeviceId(id);
    if (inputActive) await startInput(id, inputGain, isMonRef.current);
  }, [inputActive, inputGain, startInput]);

  const getSystemLatency = useCallback(() => engine.baseLatencyMs, []);

  // ── Clip / note mutations ────────────────────────────────────────
  const addClip    = useCallback((clip)            => dispatchClips({ type: 'ADD_CLIP', clip: { id: cuid(), ...clip } }), []);
  const removeClip = useCallback((id)              => dispatchClips({ type: 'REMOVE_CLIP', id }), []);
  const updateClip = useCallback((id, updates)     => dispatchClips({ type: 'UPDATE_CLIP', id, updates }), []);
  const addNote    = useCallback((clipId, note)    => dispatchClips({ type: 'ADD_NOTE', clipId, note }), []);
  const removeNote = useCallback((clipId, noteId)  => dispatchClips({ type: 'REMOVE_NOTE', clipId, noteId }), []);
  const updateNote = useCallback((clipId, noteId, updates) => dispatchClips({ type: 'UPDATE_NOTE', clipId, noteId, updates }), []);

  const armTrack = useCallback((trackId, armed) => {
    setArmedTracks(prev => { const n = new Set(prev); armed ? n.add(trackId) : n.delete(trackId); return n; });
  }, []);

  // ── Automation ────────────────────────────────────────────────────
  const addAutoLane = useCallback((trackId, param) => {
    const lane = { id: luid(), trackId, param, points: [] };
    dispatchAuto({ type: 'ADD_LANE', lane });
    return lane.id;
  }, []);

  const removeAutoLane = useCallback((id) => dispatchAuto({ type: 'REMOVE_LANE', id }), []);

  const addAutoPoint = useCallback((laneId, point) => {
    dispatchAuto({ type: 'ADD_POINT', laneId, point });
  }, []);

  const updateAutoPoint = useCallback((laneId, pointId, updates) => {
    dispatchAuto({ type: 'UPDATE_POINT', laneId, pointId, updates });
  }, []);

  const removeAutoPoint = useCallback((laneId, pointId) => {
    dispatchAuto({ type: 'REMOVE_POINT', laneId, pointId });
  }, []);

  // ── Clip-level automation (points are clip-local: 0..clip.durationBeats) ──
  const addClipAutoLane = useCallback((clipId, param) => {
    const lane = { id: luid(), param, points: [] };
    dispatchClipsTracked({ type: 'ADD_CLIP_AUTO_LANE', clipId, lane });
    return lane.id;
  }, []);

  const removeClipAutoLane = useCallback((clipId, laneId) => {
    dispatchClipsTracked({ type: 'REMOVE_CLIP_AUTO_LANE', clipId, laneId });
  }, []);

  const addClipAutoPoint = useCallback((clipId, laneId, point) => {
    dispatchClipsTracked({ type: 'ADD_CLIP_AUTO_POINT', clipId, laneId, point });
  }, []);

  const updateClipAutoPoint = useCallback((clipId, laneId, pointId, updates) => {
    dispatchClipsTracked({ type: 'UPDATE_CLIP_AUTO_POINT', clipId, laneId, pointId, updates });
  }, []);

  const removeClipAutoPoint = useCallback((clipId, laneId, pointId) => {
    dispatchClipsTracked({ type: 'REMOVE_CLIP_AUTO_POINT', clipId, laneId, pointId });
  }, []);

  // ── Plugin instances ──────────────────────────────────────────────
  const addPlugin = useCallback((trackId, pluginId) => {
    engine.resume();
    const ctx = engine.ctx;
    try {
      const instance = pluginRegistry.instantiate(pluginId, ctx);
      // Wire the plugin into the track's real signal chain (eqHigh → inserts → plugins → fader)
      engine.getBus(trackId)?.addPlugin(instance);
      setPluginInstances(prev => ({
        ...prev,
        [trackId]: [...(prev[trackId] ?? []), instance],
      }));
    } catch (e) { console.warn('Plugin instantiate failed:', e.message); }
  }, []);

  const removePlugin = useCallback((trackId, instanceId) => {
    engine.getBus(trackId)?.removePlugin(instanceId);
    setPluginInstances(prev => {
      const list = (prev[trackId] ?? []);
      return { ...prev, [trackId]: list.filter(i => i.instanceId !== instanceId) };
    });
  }, []);

  const setPluginParam = useCallback((instanceId, key, value) => {
    setPluginInstances(prev => {
      const next = { ...prev };
      for (const trackId of Object.keys(next)) {
        next[trackId] = next[trackId].map(inst => {
          if (inst.instanceId !== instanceId) return inst;
          try { inst.node.setParam(key, value); } catch (e) { console.warn('Plugin setParam failed:', e.message); }
          return { ...inst, params: { ...inst.params, [key]: value } };
        });
      }
      return next;
    });
  }, []);

  // Applies every param in a saved preset to a live plugin instance in one batch.
  const loadPluginPreset = useCallback((instanceId, params) => {
    setPluginInstances(prev => {
      const next = { ...prev };
      for (const trackId of Object.keys(next)) {
        next[trackId] = next[trackId].map(inst => {
          if (inst.instanceId !== instanceId) return inst;
          for (const [key, value] of Object.entries(params)) {
            try { inst.node.setParam(key, value); } catch (e) { console.warn('Plugin setParam failed:', e.message); }
          }
          return { ...inst, params: { ...inst.params, ...params } };
        });
      }
      return next;
    });
  }, []);

  // ── Freeze / flatten ──────────────────────────────────────────────
  const freezeTrack = useCallback(async (trackId) => {
    const clipsSnap = clips; // closure captures current
    try {
      const { frozen, peaks } = await Freezer.freeze(trackId, loopBeatsRef.current, bpmRef.current, clipsSnap);
      // Replace audio clips with frozen version
      const audioClips = clipsSnap.filter(c => c.trackId === trackId && c.audioBuffer);
      audioClips.forEach(c => dispatchClips({ type: 'REMOVE_CLIP', id: c.id }));
      dispatchClips({
        type: 'ADD_CLIP',
        clip: {
          id: cuid(), trackId, startBeat: 0, durationBeats: loopBeatsRef.current,
          type: 'audio', name: 'FROZEN', color: '#888888',
          audioBuffer: frozen, waveformData: peaks, frozen: true,
        },
      });
      setFrozenTracks(prev => new Set([...prev, trackId]));
    } catch (e) { console.warn('Freeze failed:', e.message); }
  }, [clips]);

  const unfreezeTrack = useCallback((trackId) => {
    setFrozenTracks(prev => { const n = new Set(prev); n.delete(trackId); return n; });
  }, []);

  // ── Project save / load ───────────────────────────────────────────
  const saveProject = useCallback(async () => {
    return ProjectIO.save({
      name: projectName,
      bpm,
      tracks,
      clips,
      automationLanes: autoLanes,
      synthParams,
      steps: sequencerSteps, stepProbs, stepVels,
    });
  }, [projectName, bpm, tracks, clips, autoLanes, synthParams, sequencerSteps, stepProbs, stepVels]);

  // Reads the file only. App puts it on screen, because it holds the tracks and tempo.
  const readProject = useCallback((file) => ProjectIO.load(file, engine.ctx), []);

  // ── Per-track swing ───────────────────────────────────────────────
  const updateTrackSwing = useCallback((name, val) => {
    setTrackSwings(prev => {
      if (val === undefined || val === null) {
        const next = { ...prev };
        delete next[name];
        return next;
      }
      return { ...prev, [name]: val };
    });
  }, []);

  // ── Automation recording ──────────────────────────────────────────
  const recordAutomation = useCallback((trackId, param, value) => {
    if (!isPlayingRef.current || !autoRecordingRef.current) return;
    const beat = Math.round((engine.getCurrentBeat() % loopBeatsRef.current) * 8) / 8; // 1/8-beat grid
    const lane = autoRef.current.find(l => l.trackId === trackId && l.param === param);
    const pt = { id: mkPtId(), beat, value };
    if (lane) {
      dispatchAuto({ type: 'ADD_POINT', laneId: lane.id, point: pt });
    } else {
      dispatchAuto({ type: 'ADD_LANE', lane: { id: luid(), trackId, param, points: [pt] } });
    }
  }, []);

  // ── Mixer helpers ────────────────────────────────────────────────
  const setTrackEQ    = useCallback((trackId, band, db) => engine.getBus(trackId)?.setEQ(band, db), []);
  const getTrackLevel = useCallback((trackId) => engine.getBus(trackId)?.getLevel() ?? 0, []);
  const getMasterLevel= useCallback(() => engine.getMasterLevel(), []);

  // ── Groove templates ──────────────────────────────────────────────
  // Each entry is 16 step offsets (in % of a 16th-note, added to timing).
  // Negative = early, positive = late. Applied multiplicatively with secsPerStep.
  const GROOVES = {
    straight:  Array(16).fill(0),
    swing50:   [0,12,0,12, 0,12,0,12, 0,12,0,12, 0,12,0,12],
    swing66:   [0,22,0,22, 0,22,0,22, 0,22,0,22, 0,22,0,22],
    mpc70:     [0,18, 0,16, 0,18, 0,16, 0,18, 0,16, 0,18, 0,16],
    drunk:     [0,-4, 6,-2, 0,8, -6,2, 0,-4, 6,-2, 0,8, -6,2],
    shuffle75: [0,20,0,20, 0,20,0,20, 0,20,0,20, 0,20,0,20],
  };

  const FX_FACTORIES = {
    REV:  (ctx) => createReverb(ctx),
    DLY:  (ctx) => createDelay(ctx),
    DIST: (ctx) => createDistortion(ctx, { drive: 0.5 }),
    CHO:  (ctx) => createChorus(ctx),
    PHA:  (ctx) => createPhaser(ctx),
    FLG:  (ctx) => createFlanger(ctx),
    BIT:  (ctx) => createBitcrusher(ctx),
    TAPE: (ctx) => createTapeSaturation(ctx),
  };

  const setTrackInsert = useCallback((trackId, slot, effectType) => {
    const bus = engine.getBus(trackId);
    if (!bus) return;
    const key = `${trackId}:${slot}`;
    const old = trackInsertsRef.current.get(key);
    if (old?.destroy) old.destroy();
    trackInsertsRef.current.delete(key);
    if (!effectType) {
      bus.setInsert(slot, null);
      return;
    }
    const factory = FX_FACTORIES[effectType];
    if (!factory) return;
    const effect = factory(engine.ctx);
    trackInsertsRef.current.set(key, effect);
    bus.setInsert(slot, effect);
  }, []);

  // ── Warp markers ─────────────────────────────────────────────────
  const addWarpMarker = useCallback((clipId, marker) => {
    setWarpMarkers(prev => ({ ...prev, [clipId]: [...(prev[clipId] ?? []), marker] }));
  }, []);

  const updateWarpMarker = useCallback((clipId, markerId, updates) => {
    setWarpMarkers(prev => ({
      ...prev,
      [clipId]: (prev[clipId] ?? []).map(m => m.id === markerId ? { ...m, ...updates } : m),
    }));
  }, []);

  const deleteWarpMarker = useCallback((clipId, markerId) => {
    setWarpMarkers(prev => ({
      ...prev,
      [clipId]: (prev[clipId] ?? []).filter(m => m.id !== markerId),
    }));
  }, []);

  const autoDetectWarp = useCallback(async (clipId, currentBpm) => {
    const clip = clips.find(c => c.id === clipId);
    if (!clip?.audioBuffer) return;
    const markers = await WarpEngine.detectTransients(clip.audioBuffer, currentBpm, clip.startBeat, 0.5);
    setWarpMarkers(prev => ({ ...prev, [clipId]: markers }));
  }, [clips]);

  // ── Melody insert ─────────────────────────────────────────────────
  // Insert generated notes into the first MIDI clip on the target track.
  // Creates a new clip if none exists.
  const insertMelody = useCallback(({ notes, trackId, bars }) => {
    const target = tracks.find(t => t.id === trackId);
    const existingClip = clips.find(c => c.trackId === trackId && c.type === 'midi');
    if (existingClip) {
      // Replace notes in existing clip
      notes.forEach(n => dispatchClips({ type: 'ADD_NOTE', clipId: existingClip.id, note: n }));
    } else {
      // Create new clip
      dispatchClips({
        type: 'ADD_CLIP',
        clip: {
          id: cuid(), trackId, startBeat: 0, durationBeats: bars * 4,
          type: 'midi', name: 'AI MELODY', color: target?.color ?? '#00d4b4',
          notes,
        },
      });
    }
  }, [clips, tracks]);

  // ── Quantize clip notes ───────────────────────────────────────────
  const setClipNotes = useCallback((clipId, newNotes) => {
    dispatchClips({ type: 'UPDATE_CLIP', id: clipId, updates: { notes: newNotes } });
  }, []);

  // ── Undo / Redo ───────────────────────────────────────────────────
  const captureSnapshot = useCallback(() => ({
    clips: clipsRef.current,
    steps: stepsRef.current,
    autoLanes: autoRef.current,
  }), []);

  const pushUndo = useCallback(() => {
    undoStackRef.current = [...undoStackRef.current.slice(-49), captureSnapshot()];
    redoStackRef.current = [];
    setUndoTick(t => t + 1);
  }, [captureSnapshot]);

  const undo = useCallback(() => {
    if (!undoStackRef.current.length) return;
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    redoStackRef.current = [captureSnapshot(), ...redoStackRef.current.slice(0, 49)];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    dispatchClips({ type: 'SET_ALL', clips: prev.clips });
    setSequencerSteps(prev.steps);
    dispatchAuto({ type: 'SET_ALL', lanes: prev.autoLanes });
    setUndoTick(t => t + 1);
  }, [captureSnapshot]);

  const redo = useCallback(() => {
    if (!redoStackRef.current.length) return;
    const next = redoStackRef.current[0];
    undoStackRef.current = [...undoStackRef.current.slice(-49), captureSnapshot()];
    redoStackRef.current = redoStackRef.current.slice(1);
    dispatchClips({ type: 'SET_ALL', clips: next.clips });
    setSequencerSteps(next.steps);
    dispatchAuto({ type: 'SET_ALL', lanes: next.autoLanes });
    setUndoTick(t => t + 1);
  }, [captureSnapshot]);

  // Tracked versions of destructive actions that push to undo stack first
  const dispatchClipsTracked = useCallback((action) => {
    if ([
      'ADD', 'ADD_CLIP', 'REMOVE_CLIP', 'UPDATE_CLIP', 'ADD_NOTE', 'REMOVE_NOTE',
      'ADD_CLIP_AUTO_LANE', 'REMOVE_CLIP_AUTO_LANE', 'ADD_CLIP_AUTO_POINT', 'UPDATE_CLIP_AUTO_POINT', 'REMOVE_CLIP_AUTO_POINT',
    ].includes(action.type)) {
      pushUndo();
    }
    dispatchClips(action);
  }, [pushUndo]);

  const setSequencerStepsTracked = useCallback((steps) => {
    pushUndo();
    setSequencerSteps(steps);
  }, [pushUndo]);

  // ── Mod Matrix rAF loop ───────────────────────────────────────────
  useEffect(() => {
    let rafId;
    const tick = () => {
      const slots = modSlotsRef.current;
      if (slots.some(s => s.enabled)) {
        const t = engine.ctx?.currentTime ?? 0;
        slots.forEach(slot => {
          if (!slot.enabled || !slot.destTrackId || slot.depth === 0) return;
          const bus = engine.getBus(Number(slot.destTrackId));
          if (!bus) return;
          let lfo = 0;
          const rate = slot.sourceRate ?? 1;
          switch (slot.sourceType) {
            case 'LFO_SINE': lfo = Math.sin(2 * Math.PI * rate * t); break;
            case 'LFO_TRI':  lfo = 2 * Math.abs(((rate * t) % 1) - 0.5) - 1; break;
            case 'LFO_SQ':   lfo = Math.sin(2 * Math.PI * rate * t) >= 0 ? 1 : -1; break;
            case 'RANDOM':   lfo = Math.random() * 2 - 1; break;
            default:         lfo = 0;
          }
          const amount = (slot.depth / 100) * lfo;
          switch (slot.destParam) {
            case 'volume': bus.setVolume(Math.max(0, Math.min(2, 0.8 + amount))); break;
            case 'pan':    bus.setPan(Math.max(-1, Math.min(1, amount))); break;
            case 'fx:0:mix':
            case 'fx:1:mix': {
              const slotIdx = parseInt(slot.destParam.split(':')[1]);
              const key = `${slot.destTrackId}:${slotIdx}`;
              const fx = bus._inserts?.[slotIdx];
              if (fx) try { fx.update('mix', Math.max(0, Math.min(1, 0.5 + amount * 0.5))); } catch {}
              break;
            }
            default: break;
          }
        });
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Apply template / restore snapshot ────────────────────────────
  // Templates use template.name for display; snapshots use template.projectName.
  // Mastering suite bridge — stable identities (engine is a module-level
  // singleton) so MasteringSuite's polling effect doesn't tear down/rebuild
  // its interval on every parent re-render.
  const getLUFS                  = useCallback(() => engine.getLUFS?.() ?? -70, []);
  const getMasterCompReduction   = useCallback(() => engine.getMasterCompReduction?.() ?? 0, []);
  const setMasterComp            = useCallback((p) => engine.setMasterComp?.(p), []);
  const setMasterLimiter         = useCallback((p) => engine.setMasterLimiter?.(p), []);
  const getMasterLimiterReduction = useCallback(() => engine.getMasterLimiterReduction?.() ?? 0, []);
  const getMasterLimiter         = useCallback(() => engine.getMasterLimiter?.() ?? { threshold: -1, release: 0.05 }, []);
  const setStereoWidth           = useCallback((v) => engine.setStereoWidth?.(v), []);
  const setStereoBypass          = useCallback((b) => engine.setStereoBypass?.(b), []);
  const setBandComp              = useCallback((band, p) => engine.setBandComp?.(band, p), []);
  const setBandBypass            = useCallback((b) => engine.setBandBypass?.(b), []);
  const getBandReduction         = useCallback((band) => engine.getBandReduction?.(band) ?? 0, []);
  const getStereoWidth           = useCallback(() => engine.getStereoWidth?.() ?? 1, []);
  const isStereoBypassed         = useCallback(() => engine.isStereoBypassed?.() ?? false, []);
  const isBandBypassed           = useCallback(() => engine.isBandBypassed?.() ?? false, []);
  const getBandComp              = useCallback((band) => engine.getBandComp?.(band) ?? { threshold: -24, ratio: 3 }, []);

  const applyTemplate = useCallback((template) => {
    (template.tracks ?? []).forEach(t => {
      if (!engine.getBus(t.id)) engine.createBus(t.id, { volume: t.volume, pan: t.pan, mute: t.mute });
    });
    dispatchClips({ type: 'SET_ALL', clips: template.clips ?? [] });
    dispatchAuto({ type: 'SET_ALL', lanes: template.autoLanes ?? [] });
    setWarpMarkers(template.warpMarkers ?? {});
    setFrozenTracks(new Set());
    setPluginInstances({});
    setProjectName(template.projectName ?? 'Untitled');
    setSequencerSteps(template.steps ?? {});
    setStepProbs(template.stepProbs ?? DEFAULT_PROBS);
    setStepVels(template.stepVels  ?? DEFAULT_VELS);
    engine.resetMastering?.();
    // Undo must not bring back the previous project's clips.
    undoStackRef.current = [];
    redoStackRef.current = [];
    setTemplateVersion(v => v + 1);
  }, []);

  // ── Cleanup ──────────────────────────────────────────────────────
  useEffect(() => () => {
    clearTimeout(timerRef.current);
    stopInput();
    stopLiveWaveformTap();
    midiEngine.destroy();
    // Destroy all plugin instances
    Object.values(pluginInstances).flat().forEach(inst => { try { inst.node.destroy(); } catch {} });
  }, [stopInput]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    // Clips
    clips, loopBeats, selectedClipId, setSelectedClipId,
    addClip, removeClip, updateClip,
    addNote, removeNote, updateNote,
    dispatchClips: dispatchClipsTracked,
    // Undo / Redo
    undo, redo,
    canUndo: undoStackRef.current.length > 0,
    canRedo: redoStackRef.current.length > 0,
    // Mod Matrix
    modSlots, setModSlots: setModSlotsState,
    // Transport
    isPlaying, setIsPlaying, isRecording, currentBeat,
    armedTracks, armTrack, getLiveWaveform,
    // Sequencer
    sequencerSteps, setSequencerSteps: setSequencerStepsTracked,
    stepProbs, setStepProbs,
    stepVels,  setStepVels,
    swing, setSwing,
    trackSwings, updateTrackSwing,
    morphData, setMorphData,
    autoRecording, setAutoRecording,
    recordAutomation,
    grooveTemplate, setGrooveTemplate,
    chordMode, setChordMode,
    sidechainMap, setSidechainMap,
    getLUFS,
    getMasterCompReduction,
    setMasterComp,
    setMasterLimiter,
    getMasterLimiterReduction,
    getMasterLimiter,
    setStereoWidth,
    setStereoBypass,
    setBandComp,
    setBandBypass,
    getBandReduction,
    getStereoWidth,
    isStereoBypassed,
    isBandBypassed,
    getBandComp,
    // Arp
    arpEnabled, setArpEnabled,
    arpChord,   setArpChord,
    arpRate,    setArpRate,
    arpPattern, setArpPattern,
    arpOctaves, setArpOctaves,
    arpGate,    setArpGate,
    arpTrackId, setArpTrackId,
    // Note playback
    playNote,
    // MIDI
    midiInputs, selectedMidiId, initMIDI, selectMidiInput,
    // Input
    inputDevices, selectedDeviceId, setSelectedDevice,
    isMonitoring, setIsMonitoring,
    inputGain, setInputGain,
    latencyCompensation, setLatencyCompensation,
    inputLevel, inputActive,
    loadInputDevices, startInput, stopInput,
    getSystemLatency,
    // Mixer
    setTrackEQ, getTrackLevel, getMasterLevel, setTrackInsert,
    // Automation
    autoLanes, addAutoLane, removeAutoLane,
    addAutoPoint, updateAutoPoint, removeAutoPoint,
    // Clip-level automation
    addClipAutoLane, removeClipAutoLane,
    addClipAutoPoint, updateClipAutoPoint, removeClipAutoPoint,
    // Plugins
    pluginInstances, addPlugin, removePlugin, setPluginParam, loadPluginPreset,
    // Freeze
    frozenTracks, freezeTrack, unfreezeTrack,
    // Warp markers
    warpMarkers, addWarpMarker, updateWarpMarker, deleteWarpMarker, autoDetectWarp,
    // Melody + Quantize
    insertMelody, setClipNotes,
    // Project
    projectName, setProjectName, saveProject, readProject,
    // Template
    applyTemplate, templateVersion,
  };
}
