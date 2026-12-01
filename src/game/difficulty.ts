import { noteEnd, sortNotes } from './chart';
import type { Chart, DifficultyRating, DifficultyTier, HoldTrickTier } from './types';

/**
 * Classifies a Hold note's 3D trick tier based on its duration in seconds.
 * Short holds -> power slide, medium holds -> corkscrew spin, long holds -> Leap of Faith!
 */
export function getHoldTrickTier(durationSec: number): HoldTrickTier {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 'none';
  if (durationSec >= 0.95) return 'leap_of_faith';
  if (durationSec >= 0.45) return 'spin';
  return 'slide';
}

export function getTierColor(tier: DifficultyTier): string {
  switch (tier) {
    case 'Easy':
      return '#51DED1';
    case 'Normal':
      return '#69B2FF';
    case 'Hard':
      return '#FFCD6F';
    case 'Insane':
      return '#FF718B';
    case 'Expert':
      return '#C084FC';
  }
}

export function starToTier(stars: number): DifficultyTier {
  if (stars < 1.8) return 'Easy';
  if (stars < 3.0) return 'Normal';
  if (stars < 4.4) return 'Hard';
  if (stars < 5.8) return 'Insane';
  return 'Expert';
}

/**
 * Deterministic osu!mania-inspired automatic Star Rating & difficulty analyzer.
 * Evaluates average NPS, 95th-percentile peak NPS, chord density, hold ratio,
 * lane-switching stream strain, and active key count.
 */
export function computeChartDifficulty(chart: Chart): DifficultyRating {
  const notes = sortNotes(chart.notes);
  const count = notes.length;
  if (count === 0) {
    return {
      stars: 0,
      tier: 'Easy',
      tierColor: getTierColor('Easy'),
      nps: 0,
      peakNps: 0,
      tapCount: 0,
      holdCount: 0,
      holdRatio: 0,
      chordCount: 0,
      chordRatio: 0,
      longestHoldSec: 0,
    };
  }

  const firstTime = notes[0].time;
  const lastTime = notes.reduce((mx, n) => Math.max(mx, noteEnd(n)), firstTime);
  const activeSpan = Math.max(2.0, lastTime - firstTime);

  let holdCount = 0;
  let tapCount = 0;
  let longestHoldSec = 0;
  const chordTimestamps = new Map<number, number>();
  let streamTransitions = 0;

  for (let i = 0; i < count; i++) {
    const n = notes[i];
    if (n.type === 'Hold') {
      holdCount++;
      if (n.duration > longestHoldSec) longestHoldSec = n.duration;
    } else {
      tapCount++;
    }
    const msKey = Math.round(n.time * 100);
    chordTimestamps.set(msKey, (chordTimestamps.get(msKey) ?? 0) + 1);

    if (i > 0) {
      const dt = n.time - notes[i - 1].time;
      if (dt > 0.025 && dt < 0.19 && n.lane !== notes[i - 1].lane) {
        streamTransitions++;
      }
    }
  }

  let chordCount = 0;
  for (const c of chordTimestamps.values()) {
    if (c >= 2) chordCount++;
  }

  // Sliding 1.5-second window peak NPS (95th percentile across 0.5s steps)
  const windowSec = 1.5;
  const windowRates: number[] = [];
  let left = 0;
  let right = 0;
  for (let t = firstTime; t <= lastTime; t += 0.5) {
    while (left < count && notes[left].time < t) left++;
    while (right < count && notes[right].time <= t + windowSec) right++;
    windowRates.push((right - left) / windowSec);
  }
  windowRates.sort((a, b) => a - b);
  const p95Idx = Math.min(windowRates.length - 1, Math.floor(windowRates.length * 0.95));
  const peakNps = windowRates[p95Idx] ?? 0;

  const nps = count / activeSpan;
  const holdRatio = holdCount / count;
  const chordRatio = chordCount / Math.max(1, chordTimestamps.size);
  const streamRatio = streamTransitions / Math.max(1, count - 1);
  const laneFactor = 0.78 + Math.min(8, Math.max(1, chart.lanes)) * 0.055;

  // Weighted rhythmic strain formula -> 0.50★ .. 8.50★
  const rawStars =
    (Math.pow(nps, 0.72) * 0.75 +
      Math.pow(peakNps, 0.68) * 0.62 +
      chordRatio * 1.15 +
      streamRatio * 1.35 +
      holdRatio * 0.45) *
    laneFactor;

  const stars = Math.round(Math.max(0.4, Math.min(8.9, rawStars)) * 100) / 100;
  const tier = starToTier(stars);

  return {
    stars,
    tier,
    tierColor: getTierColor(tier),
    nps: Math.round(nps * 100) / 100,
    peakNps: Math.round(peakNps * 100) / 100,
    tapCount,
    holdCount,
    holdRatio,
    chordCount,
    chordRatio,
    longestHoldSec: Math.round(longestHoldSec * 100) / 100,
  };
}
