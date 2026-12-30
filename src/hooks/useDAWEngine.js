import { useReducer, useRef, useCallback, useMemo, useState, useEffect } from 'react';
import { engine }                       from '../audio/engine.js';
import { Recorder }                     from '../audio/Recorder.js';
import { midiEngine }                   from '../audio/MIDIEngine.js';
import { applyAutomation, applyClipAutomation, applyModSlots, mkPtId } from '../audio/AutomationEngine.js';
import { withLatencyComp }              from '../audio/timing.js';
import { Freezer }                      from '../audio/Freezer.js';
import { ProjectIO }                    from '../audio/ProjectIO.js';
import { pluginRegistry }               from '../audio/PluginAPI.js';
import { WarpEngine }                   from '../audio/WarpEngine.js';
import { createEffect, mixEffects }     from '../audio/effects.js';
import { createInputChain, processTake } from '../audio/InputChain.js';
import { SampleStore }                  from '../audio/SampleStore.js';
import { drumSound, playDrum, playVoice, trackInstrument } from '../audio/instruments.js';
import { playClicks, playRange, playSteps } from '../audio/sequence.js';
import { isAudible, meterOf, songBeats, velocityAt } from '../audio/notes.js';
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

// ── Notes still sounding or about to, so Stop can end them ─────────
const liveVoices = new Set(); // { amp, sources }
function keepVoice(voice) {
  liveVoices.add(voice);
  let left = voice.sources.length;
  voice.sources.forEach(src => { src.onended = () => { if (--left === 0) { liveVoices.delete(voice); voice.amp.disconnect(); } }; });
}
function silenceVoices(ctx) {
  const now = ctx.currentTime;
  liveVoices.forEach(({ amp, sources }) => {
    amp.gain.cancelScheduledValues(now);
    amp.gain.setTargetAtTime(0, now, 0.01);
    sources.forEach(src => { try { src.stop(now + 0.08); } catch { /* already ended */ } });
  });
  liveVoices.clear();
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

// ── Main hook ─────────────────────────────────────────────────────
export function useDAWEngine(tracks, bpm, synthParams = {}) {
  const [clips, dispatchClips]     = useReducer(clipsReducer, null, makeInitialClips);
  const [autoLanes, dispatchAuto]  = useReducer(autoReducer, []);
  const [timeSig, setTimeSig] = useState('4/4');
  const loopBeats = useMemo(() => songBeats(clips, timeSig), [clips, timeSig]);
  const [isLooping, setIsLooping]     = useState(true);
  const [isMetronome, setIsMetronome] = useState(false);
  const [masterVolume, setMasterVolumeState] = useState(100);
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
  const pluginsRef = useRef(pluginInstances);
  pluginsRef.current = pluginInstances;

  // Frozen tracks: Set<trackId>
  const [frozenTracks, setFrozenTracks] = useState(new Set());

  // Warp markers: { [clipId]: [{ id, audioTime, beatTime }] }
  const [warpMarkers, setWarpMarkers] = useState({});

  // Input state
  const [inputDevices, setInputDevices]   = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('default');
  const [isMonitoring, setIsMonitoringState]    = useState(false);
  const [inputGain, setInputGainState]          = useState(75);
  const [inputOptions, setInputOptions]         = useState({ stereo: false, invert: false, hpf: false, pad: false });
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
  const lastPassRef     = useRef(null); // with Loop off, the time through the song to stop after
  const stopRef         = useRef(null);
  const isPlayingRef    = useRef(false);
  const bpmRef          = useRef(bpm);
  const tracksRef       = useRef(tracks);
  const stepsRef        = useRef(sequencerSteps);
  const autoRef         = useRef(autoLanes);
  const clipsRef        = useRef(clips);
  const synthParamsRef  = useRef(synthParams);
  const clipBeatRef     = useRef(0); // clips are scheduled up to this transport beat
  const loopBeatsRef    = useRef(32);
  const probsRef        = useRef(DEFAULT_PROBS);
  const velsRef         = useRef(DEFAULT_VELS);
  const swingRef        = useRef(0);
  const trackSwingsRef  = useRef({});
  const morphDataRef    = useRef({ amount: 0, targetSteps: null, targetVels: null });
  const autoRecordingRef  = useRef(false);
  const grooveRef         = useRef('straight');
  const chordModeRef      = useRef({ enabled: false, type: 'maj' });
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
  const timeSigRef     = useRef(timeSig);     timeSigRef.current     = timeSig;
  const loopingRef     = useRef(isLooping);   loopingRef.current     = isLooping;
  const metronomeRef   = useRef(isMetronome); metronomeRef.current   = isMetronome;
  const sidechainRef   = useRef(sidechainMap); sidechainRef.current  = sidechainMap;
  const warpRef        = useRef(warpMarkers); warpRef.current        = warpMarkers;
  const inputRef       = useRef(null);        inputRef.current       = { gain: inputGain, ...inputOptions };
  const latencyRef     = useRef(0);           latencyRef.current     = latencyCompensation;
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
  const inputChainRef    = useRef(null);
  const inputSourceRef   = useRef(null);
  const inputAnalyserRef = useRef(null);
  const levelRafRef      = useRef(null);
  const isMonRef         = useRef(false);
  const armedRef         = useRef(armedTracks);
  const devIdRef         = useRef(selectedDeviceId);

  useEffect(() => { bpmRef.current    = bpm; if (isPlayingRef.current) engine.setTempo(bpm); }, [bpm]);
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
      bus.setMute(!isAudible(t, tracks));
    });
  }, [tracks, modSlots]); // a mod slot that is switched off must let go of the fader

  useEffect(() => { engine.setMixEffects(mixEffects(synthParams)); }, [synthParams]);

  useEffect(() => {
    engine.trackBuses.forEach((bus, id) => bus.setSidechain(engine.getBus(sidechainMap[id])));
  }, [sidechainMap, templateVersion]);

  // ── Scheduler ─────────────────────────────────────────────────────
  // Runs every 25 ms and picks up exactly where the last run stopped, so nothing
  // between two runs is skipped, whatever the tempo.
  const scheduler = useCallback(() => {
    const ctx     = engine.ctx;
    const loop    = loopBeatsRef.current;
    const beatNow = engine.getCurrentBeat();
    const spb     = 60 / bpmRef.current;

    // With Loop off, stop at the end of this time through the song. A recording is never cut off.
    if (loopingRef.current || recorderRef.current.isRecording) lastPassRef.current = null;
    else lastPassRef.current ??= Math.floor(beatNow / loop);
    const end = lastPassRef.current === null ? Infinity : (lastPassRef.current + 1) * loop;
    if (beatNow >= end) { stopRef.current(); return; }
    timerRef.current = setTimeout(scheduler, 25);

    // After a stall (a background tab), skip what is long past instead of playing it all at once.
    const from = Math.max(clipBeatRef.current, beatNow - 0.1 / spb);
    const to   = Math.min(end, beatNow + 0.13 / spb);
    if (to <= from) return;
    clipBeatRef.current = to;

    // Clip automation takes precedence over track automation while its clip is playing.
    applyAutomation(autoRef.current, beatNow % loop, engine);
    applyClipAutomation(clipsRef.current, beatNow % loop, engine);

    const out = {
      ctx, loop,
      timeOf:  (beat, track) => withLatencyComp(engine.beatToTime(beat), track?.latencyComp, ctx.currentTime),
      destFor: (trackId) => engine.getBus(trackId)?.input ?? engine.masterGain,
      onVoice: keepVoice,
    };
    playRange({
      clips: clipsRef.current, tracks: tracksRef.current, bpm: bpmRef.current, warpMarkers: warpRef.current,
      synthParams: synthParamsRef.current, chordMode: chordModeRef.current,
      arp: { enabled: arpEnabledRef.current, notes: arpSeqRef.current, rate: arpRateRef.current, gate: arpGateRef.current, trackId: arpTrackIdRef.current },
    }, from, to, out);
    playSteps({
      tracks: tracksRef.current, steps: stepsRef.current, stepProbs: probsRef.current, stepVels: velsRef.current,
      morph: morphDataRef.current, autoLanes: autoRef.current,
      feel: { swing: swingRef.current, trackSwings: trackSwingsRef.current, groove: grooveRef.current, timeSig: timeSigRef.current },
    }, from, to, {
      ...out,
      onStep: (idx, time) => setTimeout(() => { if (isPlayingRef.current) setCurrentBeat(idx); }, (time - ctx.currentTime) * 1000),
    });
    // Straight to the speakers: a click is not part of the mix.
    if (metronomeRef.current) playClicks(from, to, { ...out, dest: ctx.destination, timeSig: timeSigRef.current });
  }, []);

  // Where the song is, in beats from its start; 0 when stopped.
  const getBeat = useCallback(() => (isPlayingRef.current ? engine.getCurrentBeat() % loopBeatsRef.current : 0), []);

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
      lastPassRef.current = null;
      scheduler();
      if (armedRef.current.size > 0) {
        try {
          setIsRecordingState(true);
          await recorderRef.current.start(devIdRef.current, inputRef.current.stereo);
          recStartRef.current = engine.getCurrentBeat(); // opening the microphone takes a moment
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
          const raw = await recorderRef.current.stop(engine.ctx);
          // The offset moves the take; what would land before the song starts is trimmed off.
          const beatsPerSec   = bpmRef.current / 60;
          const at            = recStartRef.current + (latencyRef.current / 1000) * beatsPerSec;
          const audioBuffer   = await processTake(raw, inputRef.current, Math.max(0, -at) / beatsPerSec);
          const waveformData  = Recorder.peaks(audioBuffer);
          const durationBeats = Math.max(0.25, (audioBuffer.duration * bpmRef.current) / 60);
          armedRef.current.forEach(trackId => {
            const track = tracksRef.current.find(t => t.id === trackId);
            dispatchClips({
              type: 'ADD_CLIP',
              clip: {
                id: cuid(), trackId, startBeat: Math.max(0, at), durationBeats,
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
  stopRef.current = () => setIsPlaying(false);

  // ── Piano / MIDI note playback ───────────────────────────────────
  const playNote = useCallback((freq, duration = 0.4, trackId = 6) => {
    engine.resume();
    const ctx   = engine.ctx;
    const track = tracksRef.current.find(t => t.id === trackId);
    const clip  = clipsRef.current.find(c => c.trackId === trackId && c.type === 'midi');
    const dest  = engine.getBus(trackId)?.input ?? engine.masterGain;
    const pitch = Math.round(69 + 12 * Math.log2(freq / 440));
    if (clip?.isDrums) {
      const [sound, size] = drumSound(pitch);
      playDrum(ctx, dest, sound, ctx.currentTime, 1, size);
    } else {
      playVoice(ctx, dest, {
        instrument: trackInstrument(track, clip), pitch, time: ctx.currentTime, duration,
        synthParams: track?.synthParams ?? synthParamsRef.current,
      });
    }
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
    [inputSourceRef, inputChainRef, inputAnalyserRef].forEach(r => {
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
          channelCount: inputRef.current.stereo ? 2 : 1,
        },
      });
      inputStreamRef.current = stream;
      const source   = ctx.createMediaStreamSource(stream);
      inputSourceRef.current = source;
      const chain = createInputChain(ctx, { ...inputRef.current, gain });
      inputChainRef.current = chain;
      source.connect(chain.input);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512; analyser.smoothingTimeConstant = 0.6;
      inputAnalyserRef.current = analyser;
      chain.output.connect(analyser);
      if (monitor) chain.output.connect(engine.masterGain);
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
    inputChainRef.current?.update({ ...inputRef.current, gain: v });
  }, []);

  const setIsMonitoring = useCallback((mon) => {
    setIsMonitoringState(mon); isMonRef.current = mon;
    const out = inputChainRef.current?.output;
    if (!out) return;
    if (mon) { try { out.connect(engine.masterGain); } catch {} }
    else      { try { out.disconnect(engine.masterGain); } catch {} }
  }, []);

  const setSelectedDevice = useCallback(async (id) => {
    setSelectedDeviceId(id);
    if (inputActive) await startInput(id, inputGain, isMonRef.current);
  }, [inputActive, inputGain, startInput]);

  const setInputOption = useCallback((key, value) => {
    const next = { ...inputRef.current, [key]: value };
    setInputOptions(prev => ({ ...prev, [key]: value }));
    inputRef.current = next;
    inputChainRef.current?.update(next);
    if (key === 'stereo' && inputActive) startInput(devIdRef.current, next.gain, isMonRef.current); // needs the device reopened
  }, [inputActive, startInput]);

  // ── Samples ──────────────────────────────────────────────────────
  // While playing, a sample lands on the current bar; otherwise after the last audio on its track.
  const addSample = useCallback(async (sample, track, rate = 1) => {
    const beat   = getBeat();
    const stored = await SampleStore.getBuffer(sample.id);
    if (!stored?.data) return;
    const audioBuffer = await engine.ctx.decodeAudioData(stored.data.slice(0));
    const bar  = meterOf(timeSigRef.current).beats;
    const last = clipsRef.current.filter(c => c.trackId === track.id && c.type === 'audio')
      .reduce((end, c) => Math.max(end, c.startBeat + c.durationBeats), 0);
    dispatchClips({
      type: 'ADD_CLIP',
      clip: {
        id: cuid(), trackId: track.id, type: 'audio', name: sample.name, color: track.color, rate,
        startBeat: isPlayingRef.current ? Math.floor(beat / bar) * bar : Math.ceil((last - 1e-6) / bar) * bar,
        durationBeats: (audioBuffer.duration / rate) * (bpmRef.current / 60),
        audioBuffer, waveformData: Recorder.peaks(audioBuffer),
      },
    });
  }, [getBeat]);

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

  const setTrackInsert = useCallback((trackId, slot, effectType) => {
    engine.getBus(trackId)?.setInsert(slot, effectType ? createEffect(engine.ctx, effectType) : null);
  }, []);

  const getTrackSettings  = useCallback((trackId) => engine.getBus(trackId)?.getSettings() ?? { eq: { low: 0, mid: 0, high: 0 }, inserts: [] }, []);
  const getMasterSettings = useCallback(() => engine.getMasterSettings(), []);
  const setMasterVolume   = useCallback((v) => { setMasterVolumeState(v); engine.setMasterVolume(v); }, []);

  // Everything that shapes the sound outside the tracks and clips: effects, EQ, plugins,
  // mastering and the feel of the beat. Saved with the project and given to the WAV export.
  const captureMix = useCallback(() => ({
    tracks: Object.fromEntries(tracksRef.current.map(t => [t.id, {
      ...getTrackSettings(t.id),
      plugins: (pluginsRef.current[t.id] ?? []).map(({ pluginId, params }) => ({ pluginId, params })),
    }])),
    master: getMasterSettings(),
    feel: { swing: swingRef.current, trackSwings: trackSwingsRef.current, groove: grooveRef.current, timeSig: timeSigRef.current },
    sidechain: sidechainRef.current,
    modSlots:  modSlotsRef.current,
  }), [getTrackSettings, getMasterSettings]);

  // What is switched on right now and heard, but is not part of a saved project.
  const captureLive = useCallback(() => ({
    chordMode: chordModeRef.current, morph: morphDataRef.current, modSlots: modSlotsRef.current,
    arp: { enabled: arpEnabledRef.current, notes: arpSeqRef.current, rate: arpRateRef.current, gate: arpGateRef.current, trackId: arpTrackIdRef.current },
  }), []);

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
      mix: captureMix(), warpMarkers,
    });
  }, [projectName, bpm, tracks, clips, autoLanes, synthParams, sequencerSteps, stepProbs, stepVels, captureMix, warpMarkers]);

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
      applyModSlots(modSlotsRef.current, engine._ctx?.currentTime ?? 0, engine,
        id => (isPlayingRef.current ? velocityAt(clipsRef.current, id, engine.getCurrentBeat() % loopBeatsRef.current) : 0));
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
    // Start from clean buses, or the last project's effects would colour this one.
    const mix = template.mix ?? {};
    [...engine.trackBuses.keys()].forEach(id => engine.removeBus(id));
    const plugins = {};
    (template.tracks ?? []).forEach(t => {
      const saved = mix.tracks?.[t.id] ?? {};
      const bus = engine.createBus(t.id, { volume: t.volume, pan: t.pan, mute: t.mute, eq: saved.eq, inserts: saved.inserts });
      for (const { pluginId, params } of saved.plugins ?? []) {
        if (!pluginRegistry.get(pluginId)) continue;
        const instance = pluginRegistry.instantiate(pluginId, engine.ctx, params);
        bus.addPlugin(instance);
        (plugins[t.id] ??= []).push(instance);
      }
    });
    setPluginInstances(plugins);
    engine.applyMasterSettings(mix.master);
    setMasterVolumeState(mix.master?.volume ?? 100);
    setTimeSig(mix.feel?.timeSig ?? '4/4');
    setSidechainMap(mix.sidechain ?? {});
    setModSlotsState(mix.modSlots ?? []);
    setSwing(mix.feel?.swing ?? 0);
    setTrackSwings(mix.feel?.trackSwings ?? {});
    setGrooveTemplate(mix.feel?.groove ?? 'straight');
    dispatchClips({ type: 'SET_ALL', clips: template.clips ?? [] });
    dispatchAuto({ type: 'SET_ALL', lanes: template.autoLanes ?? [] });
    setWarpMarkers(template.warpMarkers ?? {});
    setFrozenTracks(new Set());
    setProjectName(template.projectName ?? 'Untitled');
    setSequencerSteps(template.steps ?? {});
    setStepProbs(template.stepProbs ?? DEFAULT_PROBS);
    setStepVels(template.stepVels  ?? DEFAULT_VELS);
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
    isPlaying, setIsPlaying, isRecording, currentBeat, getBeat,
    isLooping, setIsLooping, isMetronome, setIsMetronome, timeSig, setTimeSig,
    masterVolume, setMasterVolume,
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
    inputGain, setInputGain, inputOptions, setInputOption, addSample,
    latencyCompensation, setLatencyCompensation,
    inputLevel, inputActive,
    loadInputDevices, startInput, stopInput,
    getSystemLatency,
    // Mixer
    setTrackEQ, getTrackLevel, getMasterLevel, setTrackInsert,
    getTrackSettings, getMasterSettings, captureMix, captureLive,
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
