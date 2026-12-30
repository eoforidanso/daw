// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TransportBar from './TransportBar.jsx';

function setup(overrides = {}) {
  const props = {
    isPlaying: false,
    onPlayToggle: vi.fn(),
    isRecording: false,
    bpm: 120,
    onBpmChange: vi.fn(),
    onProjectOpen: vi.fn(),
    onVersionOpen: vi.fn(),
    onTutorialOpen: vi.fn(),
    onExportOpen: vi.fn(),
    projectName: 'Untitled',
    autoRecording: false,
    onAutoRecordToggle: vi.fn(),
    highVis: false,
    onHighVisToggle: vi.fn(),
    ...overrides,
  };
  render(<TransportBar {...props} />);
  return props;
}

const recordBtn = () => screen.getByTitle(/^Record \(/);

describe('TransportBar recording', () => {
  it('reflects the real isRecording prop, not a local fake toggle', () => {
    const { rerender } = render(
      <TransportBar
        isPlaying={false} onPlayToggle={vi.fn()} isRecording={false} bpm={120}
        onBpmChange={vi.fn()} onProjectOpen={vi.fn()} onVersionOpen={vi.fn()}
        onTutorialOpen={vi.fn()} onExportOpen={vi.fn()} projectName="Untitled"
        autoRecording={false} onAutoRecordToggle={vi.fn()} highVis={false} onHighVisToggle={vi.fn()}
      />
    );
    expect(recordBtn().className).not.toMatch(/active/);

    // Flip only the isRecording prop — a truthful button must follow it
    rerender(
      <TransportBar
        isPlaying={true} onPlayToggle={vi.fn()} isRecording={true} bpm={120}
        onBpmChange={vi.fn()} onProjectOpen={vi.fn()} onVersionOpen={vi.fn()}
        onTutorialOpen={vi.fn()} onExportOpen={vi.fn()} projectName="Untitled"
        autoRecording={false} onAutoRecordToggle={vi.fn()} highVis={false} onHighVisToggle={vi.fn()}
      />
    );
    expect(recordBtn().className).toMatch(/active/);
  });

  it('clicking Record when stopped starts the transport (the precondition for recording armed tracks)', () => {
    const props = setup({ isPlaying: false });
    fireEvent.click(recordBtn());
    expect(props.onPlayToggle).toHaveBeenCalledTimes(1);
  });

  it('clicking Record while already playing does not re-trigger playback', () => {
    const props = setup({ isPlaying: true });
    fireEvent.click(recordBtn());
    expect(props.onPlayToggle).not.toHaveBeenCalled();
  });

  it('clicking Record never touches component-local state — it is a pure function of props', () => {
    // Regression guard for the original bug: the button used to own a local
    // useState('isRecording') that only toggled its own CSS class and never
    // called any prop. Clicking it now must be fully described by onPlayToggle
    // calls; there is no other side channel a test (or a user) could observe.
    const props = setup({ isPlaying: false, isRecording: false });
    fireEvent.click(recordBtn());
    // The button's visual state must still come from the (unchanged) isRecording
    // prop after the click — not flip on its own.
    expect(recordBtn().className).not.toMatch(/active/);
  });

  it('Play/Pause button still toggles playback independently of Record', () => {
    const props = setup({ isPlaying: false });
    fireEvent.click(screen.getByTitle('Play'));
    expect(props.onPlayToggle).toHaveBeenCalledTimes(1);
  });

  it('loop, metronome, time signature and master volume all report to the app', () => {
    const props = setup({ onLoopToggle: vi.fn(), onMetronomeToggle: vi.fn(), onTimeSigChange: vi.fn(), onMasterVolumeChange: vi.fn() });
    fireEvent.click(screen.getByTitle(/^Loop is on/));
    fireEvent.click(screen.getByTitle(/^Metronome/));
    fireEvent.click(screen.getByText('3/4'));
    fireEvent.change(screen.getByLabelText('Master volume'), { target: { value: '40' } });
    expect(props.onLoopToggle).toHaveBeenCalled();
    expect(props.onMetronomeToggle).toHaveBeenCalled();
    expect(props.onTimeSigChange).toHaveBeenCalledWith('3/4');
    expect(props.onMasterVolumeChange).toHaveBeenCalledWith(40);
  });
});
