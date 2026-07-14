// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import AutomationLane from './AutomationLane.jsx';

const lane = { id: 'l1', param: 'volume', points: [] };

function clickAt(container, clientX, clientY = 20) {
  const svg = container.querySelector('svg');
  fireEvent.click(svg, { clientX, clientY });
}

describe('AutomationLane totalBeats guard', () => {
  it('clicking a normal (32-beat) lane produces a finite beat value', () => {
    const onAdd = vi.fn();
    const { container } = render(
      <AutomationLane lane={lane} onAdd={onAdd} onUpdate={vi.fn()} onRemove={vi.fn()} totalBeats={32} />
    );
    clickAt(container, 100);
    expect(onAdd).toHaveBeenCalledTimes(1);
    const [, point] = onAdd.mock.calls[0];
    expect(Number.isFinite(point.beat)).toBe(true);
  });

  it('a zero-duration clip (totalBeats=0) does not produce NaN beat/x values', () => {
    // Regression guard: laneW = totalBeats * PX_PER_BEAT was 0 when a clip's
    // durationBeats rounded to 0, turning every x/laneW division into NaN.
    const onAdd = vi.fn();
    const { container } = render(
      <AutomationLane lane={lane} onAdd={onAdd} onUpdate={vi.fn()} onRemove={vi.fn()} totalBeats={0} />
    );
    const svg = container.querySelector('svg');
    expect(Number.isFinite(Number(svg.getAttribute('width')))).toBe(true);

    clickAt(container, 5);
    expect(onAdd).toHaveBeenCalledTimes(1);
    const [, point] = onAdd.mock.calls[0];
    expect(Number.isFinite(point.beat)).toBe(true);
    expect(Number.isNaN(point.beat)).toBe(false);
  });

  it('a negative totalBeats (defensive) still yields finite values', () => {
    const onAdd = vi.fn();
    const { container } = render(
      <AutomationLane lane={lane} onAdd={onAdd} onUpdate={vi.fn()} onRemove={vi.fn()} totalBeats={-1} />
    );
    clickAt(container, 5);
    const [, point] = onAdd.mock.calls[0];
    expect(Number.isFinite(point.beat)).toBe(true);
  });
});
