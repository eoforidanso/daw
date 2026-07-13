import { describe, it, expect } from 'vitest';
import { withLatencyComp } from './timing.js';

describe('withLatencyComp', () => {
  it('shifts a time forward by a positive latencyComp (ms)', () => {
    expect(withLatencyComp(10, 50, 0)).toBeCloseTo(10.05, 5); // +50ms
  });

  it('shifts a time backward by a negative latencyComp (ms)', () => {
    expect(withLatencyComp(10, -50, 0)).toBeCloseTo(9.95, 5);
  });

  it('treats a missing/undefined latencyComp as zero', () => {
    expect(withLatencyComp(10, undefined, 0)).toBe(10);
    expect(withLatencyComp(10, null, 0)).toBe(10);
  });

  it('never schedules earlier than now, even with a large negative comp', () => {
    expect(withLatencyComp(10, -50000, 5)).toBe(5); // 10 - 50s would be way in the past
  });

  it('passes through a time already at or after now unaffected by zero comp', () => {
    expect(withLatencyComp(12.345, 0, 5)).toBe(12.345);
  });
});
