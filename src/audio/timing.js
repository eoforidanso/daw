// Per-track latency compensation: shifts a scheduled event's target time by
// a track's latencyComp (ms), clamped so it can never land in the past.
export function withLatencyComp(time, latencyCompMs, now) {
  return Math.max(now, time + (latencyCompMs ?? 0) / 1000);
}
