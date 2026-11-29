import type { GameConfig } from './types';

export const MIN_TAPS = 16;

export interface RobustSummary {
  medianMs: number;
  madMs: number;
  robustJitterMs: number;
  acceptedTaps: number;
  inliers: number;
  errorsMs: number[];
}

export interface CalibrationEstimate {
  audioOffsetMs: number;
  visualOffsetMs: number;
  audio: RobustSummary;
  visual: RobustSummary;
}

function medianOf(sortedValues: number[]): number {
  const n = sortedValues.length;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sortedValues[mid];
  return (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

export function robustSummary(errorsMs: number[], minimum: number = MIN_TAPS): RobustSummary {
  if (errorsMs.length < minimum || errorsMs.some((v) => !Number.isFinite(v))) {
    throw new Error(`Нужно минимум ${minimum} корректных измерений.`);
  }
  const sorted = [...errorsMs].sort((a, b) => a - b);
  const median = medianOf(sorted);
  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = medianOf(absDevs);
  const threshold = Math.max(15.0, 3 * 1.4826 * mad);
  const inliers = sorted.filter((v) => Math.abs(v - median) <= threshold);
  const finalMedian = inliers.length > 0 ? medianOf(inliers) : median;

  return {
    medianMs: finalMedian,
    madMs: mad,
    robustJitterMs: 1.4826 * mad,
    acceptedTaps: errorsMs.length,
    inliers: inliers.length,
    errorsMs: errorsMs.map((v) => Math.round(v * 1000) / 1000),
  };
}

export function estimateOffsets(audioErrorsMs: number[], visualErrorsMs: number[]): CalibrationEstimate {
  const audio = robustSummary(audioErrorsMs);
  const visual = robustSummary(visualErrorsMs);
  return {
    audioOffsetMs: Math.round(audio.medianMs * 1000) / 1000,
    visualOffsetMs: Math.round((visual.medianMs - audio.medianMs) * 1000) / 1000,
    audio,
    visual,
  };
}

export class TapCollector {
  public readonly bpm: number;
  public readonly firstBeat: number;
  public errorsMs: number[] = [];
  public usedBeats = new Set<number>();
  public rejected = 0;

  constructor(bpm = 120.0, firstBeat = 2.0) {
    this.bpm = bpm;
    this.firstBeat = firstBeat;
  }

  add(songTime: number): { accepted: boolean; deltaMs: number | null } {
    if (!Number.isFinite(songTime)) {
      this.rejected += 1;
      return { accepted: false, deltaMs: null };
    }
    const interval = 60.0 / this.bpm;
    const beat = Math.round((songTime - this.firstBeat) / interval);
    const delta = songTime - (this.firstBeat + beat * interval);
    if (beat < 0 || this.usedBeats.has(beat) || Math.abs(delta) > interval * 0.42) {
      this.rejected += 1;
      return { accepted: false, deltaMs: delta * 1000 };
    }
    this.usedBeats.add(beat);
    const deltaMs = delta * 1000;
    this.errorsMs.push(deltaMs);
    return { accepted: true, deltaMs };
  }

  get complete(): boolean {
    return this.errorsMs.length >= MIN_TAPS;
  }
}

export function toInputTime(rawSongTime: number, config: Pick<GameConfig, 'audioOffsetMs'>): number {
  return rawSongTime - config.audioOffsetMs / 1000.0;
}

export function toDisplayTime(rawSongTime: number, config: Pick<GameConfig, 'visualOffsetMs'>): number {
  return rawSongTime + config.visualOffsetMs / 1000.0;
}
