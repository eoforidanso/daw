import { useState, useCallback, useEffect, useRef } from 'react'
import TransportBar       from './components/TransportBar'
import TrackView          from './components/TrackView'
import PianoRoll          from './components/PianoRoll'
import StepSequencer      from './components/StepSequencer'
import Mixer              from './components/Mixer'
import MasteringSuite     from './components/MasteringSuite'
import SynthPanel         from './components/SynthPanel'
import InputPanel         from './components/InputPanel'
import PluginRack         from './components/PluginRack'
import ProjectModal       from './components/ProjectModal'
import TemplateModal      from './components/TemplateModal'
import RestoreModal       from './components/RestoreModal'
import VersionHistoryModal from './components/VersionHistoryModal'
import AIAssistant        from './components/AIAssistant'
import TutorialOverlay    from './components/TutorialOverlay'
import MicroTour          from './components/MicroTour'
import ExportModal             from './components/ExportModal'
import SampleBrowserPanel      from './components/SampleBrowserPanel'
import PerformanceMode         from './components/PerformanceMode'
import ChordProgressionPanel   from './components/ChordProgressionPanel'
import ArpeggiatorPanel        from './components/ArpeggiatorPanel'
import SongSeedPanel           from './components/SongSeedPanel'
import MelodyGenerator    from './components/MelodyGenerator'
import QuantizerPanel     from './components/QuantizerPanel'
import MixAssistantPanel  from './components/MixAssistantPanel'
import { WarpPanel }      from './components/WarpMarkerEditor'
import LFODesigner        from './components/LFODesigner'
import MelodicSequencer   from './components/MelodicSequencer'
import ModMatrix          from './components/ModMatrix'
import HighlifePanel      from './components/HighlifePanel'
import AmapianoPanel     from './components/AmapianoPanel'
import { useDAWEngine }   from './hooks/useDAWEngine'
import { AutoSave }       from './audio/AutoSave.js'
import { VersionHistory } from './audio/VersionHistory.js'
import { StemExport }     from './audio/StemExport.js'
import { MIDIImport }     from './audio/MIDIImport.js'
import { meterOf, songBars } from './audio/notes.js'
import MidiImportReport   from './components/MidiImportReport'
import InstrumentPicker   from './components/InstrumentPicker'
import { instrumentInfo, trackInstrument } from './audio/instruments.js'
import { mixEffectSwitch } from './audio/effects.js'

const INITIAL_SYNTH = {
  osc1Type: 'sawtooth', osc1Detune: 0,
  osc2Type: 'sine',     osc2Detune: 7,
  filterType: 'lowpass', filterCutoff: 2000, filterRes: 30,
  attack: 10, decay: 20, sustain: 70, release: 30,
  lfoRate: 50, lfoDepth: 30,
  reverbMix: 30, reverbSize: 70,
  delayTime: 25, delayFeedback: 40, delayMix: 20,
  distortion: 0, chorus: 20,
};

export default function App() {
  const [tracks, setTracks]       = useState([]);
  const [bpm, setBpm]             = useState(128);
  const [centerTab, setCenterTab] = useState('arrange');
  const [highVis, setHighVis] = useState(() => localStorage.getItem('void-station-high-vis') === '1');
  useEffect(() => {
    document.body.classList.toggle('high-visibility', highVis);
    localStorage.setItem('void-station-high-vis', highVis ? '1' : '0');
  }, [highVis]);
  const [bottomTab, setBottomTab]       = useState('mixer');
  const [microTourTab, setMicroTourTab] = useState(null);
  const prevBottomTab                   = useRef(null);
  const [selectedClipId, setSelectedClipId] = useState(null);
  const [pianoClipId, setPianoClipId]       = useState(null);
  const [synthParams, setSynthParams] = useState(INITIAL_SYNTH);
  // Check for a recoverable draft once on mount
  const [draft] = useState(() => {
    const d = AutoSave.getDraft();
    return d?.tracks?.length ? d : null;
  });

  const [showRestoreModal, setShowRestoreModal]   = useState(!!draft);
  const [showProject, setShowProject]             = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(!draft);
  const [lastSaved, setLastSaved]                 = useState(null);
  const [recents, setRecents]                     = useState(() => AutoSave.getRecents());
  const [currentVersionId, setCurrentVersionId]   = useState(null);
  const [showTutorial, setShowTutorial]           = useState(false);
  const [showExport, setShowExport]               = useState(false);
  const [soundTrackId, setSoundTrackId]           = useState(null);
  const [midiReport, setMidiReport]               = useState(null);
  const [perfGrid,   setPerfGrid]                 = useState(null);
  const [perfLabels, setPerfLabels]               = useState(null);

  const daw = useDAWEngine(tracks, bpm, synthParams);

  // Undo / Redo keyboard shortcuts
  useEffect(() => {
    const handler = (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); daw.undo(); }
      if ((e.key === 'z' && e.shiftKey) || e.key === 'y') { e.preventDefault(); daw.redo(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [daw.undo, daw.redo]);

  // Space plays and stops, R records, L turns looping on and off
  const overlayOpen = showTemplateModal || showRestoreModal || showProject || showVersionHistory || showExport || showTutorial || midiReport;
  useEffect(() => {
    if (overlayOpen) return;
    const handler = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const { tagName, type, isContentEditable } = e.target;
      if (isContentEditable || /^(TEXTAREA|SELECT)$/.test(tagName) || (tagName === 'INPUT' && type !== 'range')) return;
      const key = e.key.toLowerCase();
      if (key === ' ') { e.preventDefault(); daw.setIsPlaying(!daw.isPlaying); }
      else if (key === 'r' && !daw.isPlaying) daw.setIsPlaying(true);
      else if (key === 'l') daw.setIsLooping(on => !on);
    };
    // A focused button would also react to Space when the key comes up
    const swallow = (e) => { if (e.key === ' ' && e.target.tagName === 'BUTTON') e.preventDefault(); };
    window.addEventListener('keydown', handler);
    window.addEventListener('keyup', swallow);
    return () => { window.removeEventListener('keydown', handler); window.removeEventListener('keyup', swallow); };
  }, [overlayOpen, daw.isPlaying, daw.setIsPlaying, daw.setIsLooping]);

  // Keep a ref to the latest state so the auto-save interval always reads fresh values
  const autoSaveRef = useRef({});
  autoSaveRef.current = {
    name: daw.projectName, bpm, tracks,
    clips: daw.clips, autoLanes: daw.autoLanes,
    steps: daw.sequencerSteps, warpMarkers: daw.warpMarkers,
    synthParams, stepProbs: daw.stepProbs, stepVels: daw.stepVels,
  };
  // Effects and mastering live in the audio engine, so they are read when needed.
  const { captureMix, captureLive } = daw;
  const projectState = useCallback(() => ({ ...autoSaveRef.current, mix: captureMix() }), [captureMix]);
  const audibleState = useCallback(() => ({ ...projectState(), ...captureLive() }), [projectState, captureLive]);

  // Show tutorial on first visit, 800ms after a project loads
  useEffect(() => {
    if (showTemplateModal || showRestoreModal) return;
    if (localStorage.getItem('void_tutorial_seen')) return;
    const t = setTimeout(() => setShowTutorial(true), 800);
    return () => clearTimeout(t);
  }, [showTemplateModal, showRestoreModal]);

  // Auto-save every 30 s (only while a project is active)
  useEffect(() => {
    if (showTemplateModal) return;
    const id = setInterval(() => {
      if (!autoSaveRef.current.tracks?.length) return;
      const state = projectState();
      if (AutoSave.saveDraft(state)) setLastSaved(Date.now());
      AutoSave.addRecent(state);
      setRecents(AutoSave.getRecents());
    }, 30_000);
    return () => clearInterval(id);
  }, [showTemplateModal, projectState]);

  const handleTrackUpdate = useCallback((id, updates) => {
    setTracks(prev => prev.map(t => t.id === id ? { ...t, ...updates } : t));
  }, []);

  const handleStemExport = useCallback(async () => {
    try {
      const state = audibleState();
      await StemExport.export(state, { numBars: songBars(state.clips, state.mix.feel.timeSig) });
    } catch (e) { console.error('Stem export failed:', e); }
  }, [audibleState]);

  // For every track, including those with knob settings of their own.
  const handleSynthUpdate = useCallback((key, value) => {
    const fx = mixEffectSwitch(key); // turning an effect's knob switches it on
    setSynthParams(prev => ({ ...prev, ...(fx ? { [fx]: true } : {}), [key]: value }));
    setTracks(prev => prev.some(t => t.synthParams)
      ? prev.map(t => t.synthParams ? { ...t, synthParams: { ...t.synthParams, [key]: value } } : t) : prev);
  }, []);

  const handleApplyTemplate = useCallback((template) => {
    setTracks(template.tracks ?? []);
    setBpm(template.bpm ?? 128);
    setSynthParams({ ...INITIAL_SYNTH, ...template.synthParams });
    daw.applyTemplate(template);
    setShowTemplateModal(false);
  }, [daw]);

  // A .mid file becomes a new project, the same way a template does.
  const handleImportMidi = useCallback(async (file) => {
    try {
      const song = MIDIImport.parse(await file.arrayBuffer(), file.name);
      if (tracks.length && !window.confirm('Importing replaces the project that is open. Anything you have not saved as a .void file will be lost. Import anyway?')) return;
      daw.setIsPlaying(false);
      handleApplyTemplate(song);
      setSelectedClipId(null);
      setPianoClipId(song.clips[0].id);
      setCenterTab('arrange');
      setShowProject(false);
      setMidiReport({ ...song, trackCount: song.tracks.length, bars: songBars(song.clips, song.mix.feel.timeSig) });
    } catch (e) {
      setMidiReport({ error: e.message });
    }
  }, [tracks.length, daw, handleApplyTemplate]);

  const handleLoadProject = useCallback(async (file) => {
    const project = await daw.readProject(file);
    daw.setIsPlaying(false);
    handleApplyTemplate({
      projectName: project.name,
      bpm:         project.bpm ?? bpm,
      tracks:      project.tracks ?? tracks,
      clips:       project.clips,
      autoLanes:   project.automationLanes,
      synthParams: project.synthParams,
      warpMarkers: project.warpMarkers,
      // Files saved before the drum pattern was kept leave the current one alone.
      steps:       project.steps ?? daw.sequencerSteps,
      stepProbs:   project.stepProbs,
      stepVels:    project.stepVels,
      mix:         project.mix,
    });
  }, [daw, bpm, tracks, handleApplyTemplate]);

  const handleNewProject = useCallback(() => {
    setShowProject(false);
    setShowTemplateModal(true);
  }, []);

  const handleRestore = useCallback((snapshot) => {
    AutoSave.clearDraft();
    handleApplyTemplate(snapshot);
    setShowRestoreModal(false);
  }, [handleApplyTemplate]);

  const handleDiscardDraft = useCallback(() => {
    AutoSave.clearDraft();
    setShowRestoreModal(false);
    setShowTemplateModal(true);
  }, []);

  const handleVersionSnapshot = useCallback((label) => {
    const entry = VersionHistory.snapshot(projectState(), label);
    setCurrentVersionId(entry.id);
  }, [projectState]);

  const handleVersionRestore = useCallback((snapshot) => {
    // Versions saved before effects were kept leave the current ones alone.
    handleApplyTemplate({ ...snapshot, mix: snapshot.mix ?? captureMix() });
    setCurrentVersionId(snapshot.id);
  }, [handleApplyTemplate, captureMix]);

  const handleBottomTab = useCallback((id) => {
    setBottomTab(id);
    if (id !== prevBottomTab.current) {
      prevBottomTab.current = id;
      setMicroTourTab(null); // reset so MicroTour remounts cleanly
      setTimeout(() => setMicroTourTab(id), 50);
    }
  }, []);

  const handleAutomate = useCallback((actions) => {
    actions.forEach(action => {
      if (action.param === 'bpm') setBpm(action.value);
      else if (action.param === 'volume' && action.trackId) handleTrackUpdate(action.trackId, { volume: action.value });
      else if (action.param === 'pan'    && action.trackId) handleTrackUpdate(action.trackId, { pan: action.value });
      else if (['reverbMix','filterCutoff','delayMix'].includes(action.param)) handleSynthUpdate(action.param, action.value);
    });
  }, [handleTrackUpdate, handleSynthUpdate]);

  const handleCaptureArrangement = useCallback((log, grid) => {
    if (!log.length) return;
    log.forEach(({ sceneIdx, beat }) => {
      tracks.forEach((track, ti) => {
        if (grid[sceneIdx]?.[ti] !== false) {
          const existing = daw.clips.find(c => c.trackId === track.id && c.type === 'midi');
          const clip = {
            id: `clip_cap_${Date.now()}_${sceneIdx}_${ti}`,
            trackId: track.id,
            type: existing?.type ?? 'midi',
            startBeat: beat,
            duration: 4,
            notes: existing?.notes ?? [],
            label: `${track.name} · Scene ${sceneIdx + 1}`,
            color: track.color,
          };
          daw.dispatchClips?.({ type: 'ADD', clip });
        }
      });
    });
    setCenterTab('arrange');
  }, [tracks, daw]);

  const handleRecordComplete = useCallback((sample, trackId) => {
    setBottomTab('samples');
  }, []);

  const barBeats  = meterOf(daw.timeSig).beats;
  const midiClips = daw.clips.filter(c => c.type === 'midi');
  const pianoClip = midiClips.find(c => c.id === pianoClipId)
    ?? midiClips.find(c => c.trackId === 6) ?? midiClips.find(c => c.notes?.length) ?? midiClips[0] ?? null;
  const pianoClips = midiClips.map(c => {
    const track = tracks.find(t => t.id === c.trackId)?.name ?? 'No track';
    const name  = c.name ?? c.label ?? 'Clip';
    return { id: c.id, label: `${name === track ? track : `${track} — ${name}`} (${c.notes?.length ?? 0} notes)` };
  });
  // Imported drum parts are played from their notes, so the Beat Grid has nothing for them.
  const drumTracks = tracks.filter(t => t.type === 'drum' && !daw.clips.some(c => c.trackId === t.id && c.isDrums));

  // null for tracks that do not play an instrument
  const instrumentOf = (track) => {
    if (track.type === 'drum' || track.type === 'audio') return null;
    return trackInstrument(track, daw.clips.find(c => c.trackId === track.id && c.type === 'midi'));
  };
  const playable   = tracks.filter(t => t.type !== 'audio');
  const soundTrack = playable.find(t => t.id === soundTrackId) ?? playable.find(t => instrumentOf(t)) ?? playable[0];
  const soundOf    = soundTrack && instrumentOf(soundTrack);

  const handleInstrumentChange = (trackId, voice) => {
    handleTrackUpdate(trackId, { voice });
    // Keep a later .mid export in step with what is heard here.
    daw.clips.filter(c => c.trackId === trackId && c.program !== undefined)
      .forEach(c => daw.updateClip(c.id, { program: instrumentInfo(voice).program }));
  };
  const handlePreview = (track, voice) => {
    const deep = instrumentInfo(voice).group === 'Bass';
    const keys = !voice ? [36, 42, 38, 46] : deep ? [36, 43, 48] : [60, 64, 67, 72];
    keys.forEach((k, i) => setTimeout(() => daw.playNote(440 * 2 ** ((k - 69) / 12), 0.4, track.id), i * 240));
  };

  return (
    <div className="daw-root">
      {showRestoreModal && draft && (
        <RestoreModal
          draft={draft}
          onRestore={handleRestore}
          onDiscard={handleDiscardDraft}
        />
      )}

      {showTemplateModal && !showRestoreModal && (
        <TemplateModal onSelect={handleApplyTemplate} onImportMidi={handleImportMidi} recents={recents} />
      )}

      {showVersionHistory && (
        <VersionHistoryModal
          onClose={() => setShowVersionHistory(false)}
          onRestore={handleVersionRestore}
          onSnapshot={handleVersionSnapshot}
          currentVersionId={currentVersionId}
        />
      )}

      {midiReport && <MidiImportReport report={midiReport} onClose={() => setMidiReport(null)} />}

      {showExport && (
        <ExportModal
          onClose={() => setShowExport(false)}
          currentState={audibleState()}
          projectName={daw.projectName}
          sceneGrid={perfGrid}
          sceneLabels={perfLabels}
          tracks={tracks}
        />
      )}

      {showTutorial && (
        <TutorialOverlay onClose={() => setShowTutorial(false)} />
      )}

      {microTourTab && !showTutorial && (
        <MicroTour key={microTourTab} tabId={microTourTab} />
      )}

      {showProject && !showTemplateModal && !showRestoreModal && (
        <ProjectModal
          projectName={daw.projectName}
          onRename={daw.setProjectName}
          onSave={daw.saveProject}
          onLoad={handleLoadProject}
          onImportMidi={handleImportMidi}
          onClose={() => setShowProject(false)}
          onNewProject={handleNewProject}
        />
      )}

      <TransportBar
        isPlaying={daw.isPlaying}
        onPlayToggle={() => daw.setIsPlaying(!daw.isPlaying)}
        isRecording={daw.isRecording}
        bpm={bpm}
        onBpmChange={setBpm}
        projectName={daw.projectName}
        onProjectOpen={() => setShowProject(true)}
        onVersionOpen={() => setShowVersionHistory(true)}
        onTutorialOpen={() => setShowTutorial(true)}
        onExportOpen={() => setShowExport(true)}
        lastSaved={lastSaved}
        autoRecording={daw.autoRecording}
        onAutoRecordToggle={() => daw.setAutoRecording(v => !v)}
        onStemExport={handleStemExport}
        isLooping={daw.isLooping}
        onLoopToggle={() => daw.setIsLooping(on => !on)}
        isMetronome={daw.isMetronome}
        onMetronomeToggle={() => daw.setIsMetronome(on => !on)}
        timeSig={daw.timeSig}
        onTimeSigChange={daw.setTimeSig}
        masterVolume={daw.masterVolume}
        onMasterVolumeChange={daw.setMasterVolume}
        getBeat={daw.getBeat}
        highVis={highVis}
        onHighVisToggle={() => setHighVis(v => !v)}
      />

      <div className="daw-workspace">
        <div className="workspace-tabs">
          {[['arrange','ARRANGE'],['piano','PIANO ROLL'],['beat','BEAT GRID'],['perform','PERFORM']].map(([id, label]) => (
            <button key={id} className={`workspace-tab ${centerTab === id ? 'active' : ''}`}
              onClick={() => setCenterTab(id)}>{label}</button>
          ))}
          {daw.midiInputs.length > 0 && (
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, paddingRight: 10 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(8px * var(--font-scale, 1))', color: 'var(--accent-purple)', letterSpacing: '0.12em' }}>
                ◆ MIDI
              </span>
              <select
                value={daw.selectedMidiId ?? ''}
                onChange={e => daw.selectMidiInput(e.target.value)}
                style={{ fontSize: 'calc(8px * var(--font-scale, 1))', fontFamily: 'var(--font-mono)', background: 'var(--bg-element)', color: 'var(--text-secondary)', border: '1px solid var(--border-default)', borderRadius: 2, padding: '1px 4px' }}
              >
                {daw.midiInputs.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
          )}
        </div>

        <div className="workspace-content">
          {centerTab === 'arrange' && (
            <TrackView
              tracks={tracks}
              clips={daw.clips}
              onTrackUpdate={handleTrackUpdate}
              armedTracks={daw.armedTracks}
              onArmTrack={daw.armTrack}
              currentBeat={daw.currentBeat}
              isPlaying={daw.isPlaying}
              isRecording={daw.isRecording}
              getLiveWaveform={daw.getLiveWaveform}
              bpm={bpm}
              autoLanes={daw.autoLanes}
              onAddAutoLane={daw.addAutoLane}
              onRemoveAutoLane={daw.removeAutoLane}
              onAddAutoPoint={daw.addAutoPoint}
              onUpdateAutoPoint={daw.updateAutoPoint}
              onRemoveAutoPoint={daw.removeAutoPoint}
              onAddClipAutoLane={daw.addClipAutoLane}
              onRemoveClipAutoLane={daw.removeClipAutoLane}
              onAddClipAutoPoint={daw.addClipAutoPoint}
              onUpdateClipAutoPoint={daw.updateClipAutoPoint}
              onRemoveClipAutoPoint={daw.removeClipAutoPoint}
              frozenTracks={daw.frozenTracks}
              onFreezeTrack={daw.freezeTrack}
              selectedClipId={selectedClipId}
              onClipSelect={setSelectedClipId}
              onClipOpen={id => { setPianoClipId(id); setCenterTab('piano'); }}
              totalBeats={daw.loopBeats}
              barBeats={barBeats}
              getBeat={daw.getBeat}
              instrumentLabel={t => { const v = instrumentOf(t); return v && instrumentInfo(v).label.replace(' (knobs)', ''); }}
              onInstrumentOpen={id => { setSoundTrackId(id); handleBottomTab('synth'); }}
              warpMarkers={daw.warpMarkers}
              onAddWarpMarker={daw.addWarpMarker}
              onUpdateWarpMarker={daw.updateWarpMarker}
              onDeleteWarpMarker={daw.deleteWarpMarker}
            />
          )}
          {centerTab === 'piano' && (
            <PianoRoll
              clipId={pianoClip?.id}
              clips={pianoClips}
              onClipChange={setPianoClipId}
              notes={pianoClip?.notes}
              beats={pianoClip?.durationBeats}
              barBeats={barBeats}
              onAddNote={note => pianoClip && daw.addNote(pianoClip.id, note)}
              onRemoveNote={id => daw.removeNote(pianoClip.id, id)}
              onUpdateNote={(id, updates) => daw.updateNote(pianoClip.id, id, updates)}
              onNotePlay={(freq) => daw.playNote(freq, 0.5, pianoClip?.trackId ?? 6)}
            />
          )}
          {centerTab === 'perform' && (
            <PerformanceMode
              tracks={tracks}
              steps={daw.sequencerSteps}
              bpm={bpm}
              isPlaying={daw.isPlaying}
              currentBeat={daw.currentBeat}
              onTrackUpdate={handleTrackUpdate}
              onAutomate={handleAutomate}
              onCaptureArrangement={handleCaptureArrangement}
              onRecordComplete={handleRecordComplete}
              onGridChange={(grid, labels) => { setPerfGrid(grid); setPerfLabels(labels); }}
            />
          )}
          {centerTab === 'beat' && (
            <StepSequencer
              tracks={drumTracks}
              stepsPerBar={barBeats * 4}
              onTrackUpdate={handleTrackUpdate}
              steps={daw.sequencerSteps}
              onStepsChange={daw.setSequencerSteps}
              stepProbs={daw.stepProbs}
              onProbsChange={daw.setStepProbs}
              stepVels={daw.stepVels}
              onVelsChange={daw.setStepVels}
              swing={daw.swing}
              onSwingChange={daw.setSwing}
              trackSwings={daw.trackSwings}
              onTrackSwingChange={daw.updateTrackSwing}
              onMorphChange={daw.setMorphData}
              grooveTemplate={daw.grooveTemplate}
              onGrooveChange={daw.setGrooveTemplate}
              currentBeat={daw.currentBeat}
              isPlaying={daw.isPlaying}
            />
          )}
        </div>
      </div>

      <div className="daw-bottom">
        <div className="bottom-tabs">
          {[['mixer','MIXER'],['master','MASTER'],['synth','INSTRUMENT'],['effects','EFFECTS'],['plugins','PLUGINS'],['samples','SAMPLES'],['chords','CHORDS'],['arp','ARP'],['seed','SONG SEED'],['highlife','HIGHLIFE'],['amapiano','AMAPIANO'],['melody','AI MELODY'],['melodic','MELODIC SEQ'],['lfo','LFO'],['modmatrix','MOD MATRIX'],['quant','QUANTIZE'],['warp','WARP'],['aimix','AI MIX'],['input','INPUT'],['aichat','AI ASSISTANT']].map(([id, label]) => (
            <button key={id} className={`bottom-tab ${bottomTab === id ? 'active' : ''}`}
              onClick={() => handleBottomTab(id)}>{label}</button>
          ))}
          {daw.inputActive && (
            <div style={{ display:'flex', alignItems:'center', gap:5, marginLeft:'auto', paddingRight:12, fontFamily:'var(--font-mono)', fontSize: 'calc(9px * var(--font-scale, 1))', letterSpacing:'0.15em', color:'var(--accent-red)' }}>
              <span style={{ width:7, height:7, borderRadius:'50%', background:'var(--accent-red)', boxShadow:'0 0 6px var(--accent-red)', animation:'blink 1s step-start infinite' }} />
              INPUT ARMED
            </div>
          )}
        </div>

        <div className="bottom-content">
          {bottomTab === 'mixer' && (
            <Mixer
              key={daw.templateVersion}
              getTrackSettings={daw.getTrackSettings}
              getMasterSettings={daw.getMasterSettings}
              masterVolume={daw.masterVolume}
              onMasterVolumeChange={daw.setMasterVolume}
              tracks={tracks}
              onTrackUpdate={handleTrackUpdate}
              isPlaying={daw.isPlaying}
              getTrackLevel={daw.getTrackLevel}
              getMasterLevel={daw.getMasterLevel}
              setTrackEQ={daw.setTrackEQ}
              clips={daw.clips}
              bpm={bpm}
              onInsertToggle={daw.setTrackInsert}
              onRecordParam={daw.recordAutomation}
              sidechainMap={daw.sidechainMap}
              onSidechainChange={(targetId, sourceId) => daw.setSidechainMap(prev => ({ ...prev, [targetId]: sourceId }))}
              setMasterComp={daw.setMasterComp}
              getMasterCompReduction={daw.getMasterCompReduction}
              getLUFS={daw.getLUFS}
            />
          )}
          {bottomTab === 'master' && (
            <MasteringSuite
              key={daw.templateVersion}
              isPlaying={daw.isPlaying}
              setStereoWidth={daw.setStereoWidth}
              setStereoBypass={daw.setStereoBypass}
              setBandComp={daw.setBandComp}
              setBandBypass={daw.setBandBypass}
              getBandReduction={daw.getBandReduction}
              setMasterLimiter={daw.setMasterLimiter}
              getMasterLimiterReduction={daw.getMasterLimiterReduction}
              getStereoWidth={daw.getStereoWidth}
              isStereoBypassed={daw.isStereoBypassed}
              isBandBypassed={daw.isBandBypassed}
              getBandComp={daw.getBandComp}
              getMasterLimiter={daw.getMasterLimiter}
            />
          )}
          {bottomTab === 'synth' && (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
              {/* Instrument and chord mode bar */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '5px 12px', borderBottom: '1px solid var(--border-faint)', flexShrink: 0 }}>
                <InstrumentPicker tracks={playable} track={soundTrack} instrument={soundOf}
                  onTrackChange={setSoundTrackId} onInstrumentChange={handleInstrumentChange} onPreview={handlePreview} />
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', letterSpacing: '0.15em', color: 'var(--text-muted)' }}>CHORD MODE</span>
                <button onClick={() => daw.setChordMode(c => ({ ...c, enabled: !c.enabled }))}
                  style={{ height: 18, padding: '0 8px', borderRadius: 2, border: `1px solid ${daw.chordMode.enabled ? 'var(--accent-cyan)' : 'var(--border-default)'}`, background: daw.chordMode.enabled ? 'rgba(0,212,180,0.15)' : 'var(--bg-element)', color: daw.chordMode.enabled ? 'var(--accent-cyan)' : 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', cursor: 'pointer' }}>
                  {daw.chordMode.enabled ? 'ON' : 'OFF'}
                </button>
                {daw.chordMode.enabled && ['maj','min','dom7','maj7','min7','sus4','dim','aug'].map(t => (
                  <button key={t} onClick={() => daw.setChordMode(c => ({ ...c, type: t }))}
                    style={{ height: 18, padding: '0 6px', borderRadius: 2, border: `1px solid ${daw.chordMode.type === t ? 'var(--accent-purple)' : 'var(--border-faint)'}`, background: daw.chordMode.type === t ? 'rgba(155,114,255,0.15)' : 'transparent', color: daw.chordMode.type === t ? 'var(--accent-purple)' : 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'calc(7px * var(--font-scale, 1))', cursor: 'pointer' }}>
                    {t}
                  </button>
                ))}
              </div>
              <div style={{ flex: 1, overflow: 'hidden' }}>
                {!soundTrack || soundOf === 'synth' ? (
                  <SynthPanel params={soundTrack?.synthParams ?? synthParams}
                    onUpdate={(key, value) => {
                      const changes = typeof key === 'object' ? key : { [key]: value };
                      if (soundTrack) handleTrackUpdate(soundTrack.id, { synthParams: { ...(soundTrack.synthParams ?? synthParams), ...changes } });
                      else Object.entries(changes).forEach(([k, v]) => handleSynthUpdate(k, v));
                    }} />
                ) : (
                  <p style={{ padding: 16, margin: 0, color: 'var(--text-secondary)', fontSize: 'calc(12px * var(--font-scale, 1))', lineHeight: 1.6 }}>
                    {soundOf
                      ? `${instrumentInfo(soundOf).label} is ready to play. Shape it with the EQ and effects in the MIXER, or pick "Synth (knobs)" to build a sound yourself.`
                      : 'Drum sounds follow the notes in the clip or the Beat Grid. Shape them with the EQ and effects in the MIXER.'}
                  </p>
                )}
              </div>
            </div>
          )}
          {bottomTab === 'effects' && (
            <SynthPanel params={synthParams} onUpdate={handleSynthUpdate} effectsMode />
          )}
          {bottomTab === 'plugins' && (
            <PluginRack
              tracks={tracks}
              pluginInstances={daw.pluginInstances}
              onAddPlugin={daw.addPlugin}
              onSetPluginParam={daw.setPluginParam}
              onRemovePlugin={daw.removePlugin}
              onLoadPreset={daw.loadPluginPreset}
            />
          )}
          {bottomTab === 'chords' && (
            <ChordProgressionPanel
              tracks={tracks}
              onInsert={daw.insertMelody}
              playNote={daw.playNote}
              onChordSelect={daw.setArpChord}
            />
          )}
          {bottomTab === 'arp' && (
            <ArpeggiatorPanel
              tracks={tracks}
              isPlaying={daw.isPlaying}
              arpEnabled={daw.arpEnabled}   setArpEnabled={daw.setArpEnabled}
              arpChord={daw.arpChord}       setArpChord={daw.setArpChord}
              arpRate={daw.arpRate}         setArpRate={daw.setArpRate}
              arpPattern={daw.arpPattern}   setArpPattern={daw.setArpPattern}
              arpOctaves={daw.arpOctaves}   setArpOctaves={daw.setArpOctaves}
              arpGate={daw.arpGate}         setArpGate={daw.setArpGate}
              arpTrackId={daw.arpTrackId}   setArpTrackId={daw.setArpTrackId}
            />
          )}
          {bottomTab === 'seed' && (
            <SongSeedPanel
              tracks={tracks}
              arpChord={daw.arpChord}
              onStepsChange={daw.setSequencerSteps}
              dispatchClips={daw.dispatchClips}
            />
          )}
          {bottomTab === 'highlife' && (
            <HighlifePanel
              tracks={tracks}
              arpChord={daw.arpChord}
              onStepsChange={daw.setSequencerSteps}
              onBpmChange={setBpm}
              dispatchClips={daw.dispatchClips}
            />
          )}
          {bottomTab === 'amapiano' && (
            <AmapianoPanel
              tracks={tracks}
              arpChord={daw.arpChord}
              onStepsChange={daw.setSequencerSteps}
              onBpmChange={setBpm}
              dispatchClips={daw.dispatchClips}
            />
          )}
          {bottomTab === 'melody' && (
            <MelodyGenerator
              tracks={tracks}
              onInsert={daw.insertMelody}
            />
          )}
          {bottomTab === 'melodic' && (
            <MelodicSequencer
              tracks={tracks}
              clips={daw.clips}
              onUpdateClip={daw.updateClip}
            />
          )}
          {bottomTab === 'lfo' && (
            <LFODesigner
              tracks={tracks}
              autoLanes={daw.autoLanes}
              onAddAutoLane={daw.addAutoLane}
              onAddAutoPoint={daw.addAutoPoint}
            />
          )}
          {bottomTab === 'modmatrix' && (
            <ModMatrix
              key={daw.templateVersion}
              tracks={tracks}
              modSlots={daw.modSlots}
              onModSlotsChange={daw.setModSlots}
            />
          )}
          {bottomTab === 'quant' && (
            <QuantizerPanel
              clips={daw.clips}
              onQuantize={daw.setClipNotes}
              onHumanize={daw.setClipNotes}
            />
          )}
          {bottomTab === 'warp' && (
            <WarpPanel
              selectedClip={daw.clips.find(c => c.id === selectedClipId) ?? null}
              markers={selectedClipId ? (daw.warpMarkers[selectedClipId] ?? []) : []}
              onAdd={daw.addWarpMarker}
              onUpdate={daw.updateWarpMarker}
              onDelete={daw.deleteWarpMarker}
              onAutoDetect={daw.autoDetectWarp}
              bpm={bpm}
            />
          )}
          {bottomTab === 'aimix' && (
            <MixAssistantPanel
              tracks={tracks}
              onTrackUpdate={handleTrackUpdate}
              setTrackEQ={daw.setTrackEQ}
            />
          )}
          {bottomTab === 'samples' && (
            <SampleBrowserPanel
              tracks={tracks}
              bpm={bpm}
              onAddSampleToTrack={daw.addSample}
            />
          )}
          {bottomTab === 'aichat' && (
            <AIAssistant
              tracks={tracks}
              bpm={bpm}
              steps={daw.sequencerSteps}
              clips={daw.clips}
            />
          )}
          {bottomTab === 'input' && (
            <InputPanel
              inputDevices={daw.inputDevices}
              selectedDeviceId={daw.selectedDeviceId}
              onDeviceChange={daw.setSelectedDevice}
              isMonitoring={daw.isMonitoring}
              onMonitoringChange={daw.setIsMonitoring}
              inputGain={daw.inputGain}
              inputOptions={daw.inputOptions}
              onOptionChange={daw.setInputOption}
              onGainChange={daw.setInputGain}
              latencyCompensation={daw.latencyCompensation}
              onLatencyChange={daw.setLatencyCompensation}
              inputLevel={daw.inputLevel}
              inputActive={daw.inputActive}
              onLoadDevices={daw.loadInputDevices}
              onStartInput={daw.startInput}
              onStopInput={daw.stopInput}
              getSystemLatency={daw.getSystemLatency}
            />
          )}
        </div>
      </div>
    </div>
  );
}
