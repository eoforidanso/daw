// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import PianoRoll from './PianoRoll.jsx';

const note = { id: 'a', pitch: 60, startBeat: 0.13, durationBeats: 0.4, velocity: 90 };

describe('PianoRoll', () => {
  it('shows every bar of a long clip and lets another clip be opened', () => {
    const onClipChange = vi.fn();
    render(<PianoRoll clipId="1" beats={160} notes={[note]} clips={[{ id: '1', label: 'Piano' }, { id: '2', label: 'Bass' }]} onClipChange={onClipChange} />);
    expect(screen.getByText('Bar 40')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('CLIP'), { target: { value: '2' } });
    expect(onClipChange).toHaveBeenCalledWith('2');
  });

  it('snaps the distance a note is dragged, not the note itself', () => {
    const onUpdateNote = vi.fn();
    const { container } = render(<PianoRoll clipId="1" notes={[note]} onUpdateNote={onUpdateNote} />);
    fireEvent.mouseDown(container.querySelector('.pr-note'), { clientX: 0, clientY: 0 });
    // jsdom has no layout, so the drag zone reads as the resize edge: the length moves by one beat.
    fireEvent.mouseMove(document, { clientX: 80, clientY: 0 });
    expect(onUpdateNote.mock.calls[0][1].durationBeats).toBeCloseTo(1.4);
  });
});
