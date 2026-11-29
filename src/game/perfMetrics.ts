/**
 * Zero-allocation frame rate & frame-latency sampler modeled after osu!'s corner performance meter.
 * Tracks smoothed FPS and CPU/render frame latency (ms) without triggering React re-renders.
 */

export type PerfTier = 'good' | 'warn' | 'bad';

export interface PerfSampleState {
  emaDeltaMs: number;
  emaWorkMs: number;
  fps: number;
  latencyMs: number;
  tier: PerfTier;
  sampleCount: number;
  lastUiPushMs: number;
}

export function createPerfSampleState(): PerfSampleState {
  return {
    emaDeltaMs: 16.67,
    emaWorkMs: 2.0,
    fps: 60,
    latencyMs: 2.0,
    tier: 'good',
    sampleCount: 0,
    lastUiPushMs: 0,
  };
}

export function classifyPerfTier(fps: number, latencyMs: number): PerfTier {
  if (fps >= 52 && latencyMs <= 16.5) return 'good';
  if (fps >= 30 && latencyMs <= 34.0) return 'warn';
  return 'bad';
}

/**
 * Updates `state` in place with zero heap allocations.
 * Returns `true` when enough time has elapsed (>= `uiIntervalMs`) to refresh the DOM text.
 */
export function recordPerfSample(
  state: PerfSampleState,
  nowMs: number,
  frameDeltaMs: number,
  workMs: number,
  uiIntervalMs = 240
): boolean {
  const clampedDelta = Math.max(1, Math.min(250, frameDeltaMs));
  const clampedWork = Math.max(0.1, Math.min(250, workMs));

  if (state.sampleCount === 0) {
    state.emaDeltaMs = clampedDelta;
    state.emaWorkMs = clampedWork;
  } else {
    const alpha = 0.16;
    state.emaDeltaMs += (clampedDelta - state.emaDeltaMs) * alpha;
    state.emaWorkMs += (clampedWork - state.emaWorkMs) * alpha;
  }
  state.sampleCount += 1;

  state.fps = Math.max(1, Math.min(999, Math.round(1000 / Math.max(1, state.emaDeltaMs))));
  state.latencyMs = Math.round(state.emaWorkMs * 10) / 10;
  state.tier = classifyPerfTier(state.fps, state.latencyMs);

  if (state.sampleCount === 1 || nowMs - state.lastUiPushMs >= uiIntervalMs) {
    state.lastUiPushMs = nowMs;
    return true;
  }
  return false;
}
