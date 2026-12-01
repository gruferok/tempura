import { noteEnd, sortNotes, validateChart } from './chart';
import { getHoldTrickTier } from './difficulty';
import type { Chart, ErrorStats, HoldTrickTier, InputMode, Judgment, JudgmentGrade, Note } from './types';

export interface ActiveHoldTrick {
  tier: HoldTrickTier;
  progress: number;
  duration: number;
  lane: number;
}

export const WINDOWS: Array<[number, JudgmentGrade]> = [
  [25.0, 'Perfect'],
  [50.0, 'Great'],
  [90.0, 'Good'],
];

export const POINTS: Record<JudgmentGrade, number> = {
  Perfect: 1000,
  Great: 700,
  Good: 400,
  Miss: 0,
};

const RANK: Record<JudgmentGrade, number> = {
  Perfect: 0,
  Great: 1,
  Good: 2,
  Miss: 3,
};

export function grade(deltaMs: number): JudgmentGrade {
  const abs = Math.abs(deltaMs);
  for (const [windowMs, label] of WINDOWS) {
    if (abs <= windowMs + 1e-7) {
      return label;
    }
  }
  return 'Miss';
}

export function letterGradeFromAccuracy(
  acc: number,
  misses = 0
): 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' {
  if (acc >= 99.0 && misses === 0) return 'S+';
  if (acc >= 95.0) return 'S';
  if (acc >= 88.0) return 'A';
  if (acc >= 78.0) return 'B';
  if (acc >= 65.0) return 'C';
  return 'D';
}

export function formatTimingText(deltaMs: number | null): string {
  if (deltaMs === null) return '—';
  if (Math.abs(deltaMs) < 0.05) return '0.0 ms · точно';
  const sign = deltaMs > 0 ? '+' : '';
  return `${sign}${deltaMs.toFixed(1)} ms · ${deltaMs < 0 ? 'early' : 'late'}`;
}

export type NoteState = 'pending' | 'holding' | 'hit' | 'miss';

interface HoldingEntry {
  index: number;
  startGrade: JudgmentGrade;
  startDeltaMs: number;
}

export class Judge {
  public readonly chart: Chart;
  public inputMode: InputMode;
  public readonly notes: Note[];
  public states: NoteState[];
  public holding: Map<number, HoldingEntry>;
  public holdingByKey: Map<string, HoldingEntry>;
  private byLane: number[][];
  private timesByLane: number[][];
  public counts: Record<JudgmentGrade, number>;
  public score = 0;
  public combo = 0;
  public maxCombo = 0;
  public ghosts = 0;
  public last: Judgment = { label: 'Ready', deltaMs: null, noteIndex: null, phase: 'tap' };
  public hitErrorsMs: number[] = [];
  private missCursor = 0;

  constructor(chart: Chart, inputMode: InputMode = 'strict_lanes') {
    validateChart(chart);
    this.chart = chart;
    this.inputMode = inputMode;
    this.notes = sortNotes(chart.notes);
    this.states = new Array<NoteState>(this.notes.length).fill('pending');
    this.holding = new Map();
    this.holdingByKey = new Map();
    this.byLane = Array.from({ length: chart.lanes }, (_, lane) =>
      this.notes.map((n, i) => (n.lane === lane ? i : -1)).filter((i) => i >= 0)
    );
    this.timesByLane = this.byLane.map((indices) => indices.map((i) => this.notes[i].time));
    this.counts = { Perfect: 0, Great: 0, Good: 0, Miss: 0 };
  }

  private complete(
    index: number,
    label: JudgmentGrade,
    deltaMs: number | null,
    phase: 'tap' | 'hold start' | 'hold end' = 'tap'
  ): Judgment {
    this.states[index] = label === 'Miss' ? 'miss' : 'hit';
    this.counts[label] += 1;
    this.score += POINTS[label];
    this.combo = label === 'Miss' ? 0 : this.combo + 1;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.last = { label, deltaMs, noteIndex: index, phase };
    return this.last;
  }

  keyDown(laneOrKey: number | string, time: number): Judgment {
    if (this.inputMode === 'any_key') {
      return this.keyDownAny(String(laneOrKey), time);
    }
    const lane = typeof laneOrKey === 'number' ? laneOrKey : Number(laneOrKey);
    if (!Number.isInteger(lane) || lane < 0 || lane >= this.chart.lanes || this.holding.has(lane)) {
      return { label: 'Empty', deltaMs: null, noteIndex: null, phase: 'tap' };
    }
    const indices = this.byLane[lane];
    const times = this.timesByLane[lane];
    const minT = time - 0.09 - 1e-9;
    const maxT = time + 0.09 + 1e-9;

    let bestIndex = -1;
    let bestAbs = Infinity;
    for (let k = 0; k < times.length; k++) {
      const t = times[k];
      if (t > maxT) break;
      if (t >= minT && this.states[indices[k]] === 'pending') {
        const d = Math.abs(time - t);
        if (d < bestAbs) {
          bestAbs = d;
          bestIndex = indices[k];
        }
      }
    }

    if (bestIndex === -1) {
      this.ghosts += 1;
      this.last = { label: 'Empty', deltaMs: null, noteIndex: null, phase: 'tap' };
      return this.last;
    }

    const note = this.notes[bestIndex];
    const deltaMs = (time - note.time) * 1000;
    const label = grade(deltaMs);

    if (note.type === 'Hold') {
      this.states[bestIndex] = 'holding';
      this.holding.set(lane, { index: bestIndex, startGrade: label, startDeltaMs: deltaMs });
      this.last = { label, deltaMs, noteIndex: bestIndex, phase: 'hold start' };
      return this.last;
    }

    if (label !== 'Miss') {
      this.hitErrorsMs.push(deltaMs);
    }
    return this.complete(bestIndex, label, deltaMs, 'tap');
  }

  private keyDownAny(inputKey: string, time: number): Judgment {
    if (this.holdingByKey.has(inputKey)) {
      return { label: 'Empty', deltaMs: null, noteIndex: null, phase: 'tap' };
    }
    const minT = time - 0.09 - 1e-9;
    const maxT = time + 0.09 + 1e-9;

    // Chronological FIFO match across all instruments/lanes so interleaved rhythms never skip an earlier note
    let bestIndex = -1;
    for (let i = this.missCursor; i < this.notes.length; i++) {
      const t = this.notes[i].time;
      if (t > maxT) break;
      if (t >= minT && this.states[i] === 'pending') {
        bestIndex = i;
        break;
      }
    }

    if (bestIndex === -1) {
      this.ghosts += 1;
      this.last = { label: 'Empty', deltaMs: null, noteIndex: null, phase: 'tap' };
      return this.last;
    }

    const note = this.notes[bestIndex];
    const deltaMs = (time - note.time) * 1000;
    const label = grade(deltaMs);

    if (note.type === 'Hold') {
      this.states[bestIndex] = 'holding';
      this.holdingByKey.set(inputKey, { index: bestIndex, startGrade: label, startDeltaMs: deltaMs });
      this.last = { label, deltaMs, noteIndex: bestIndex, phase: 'hold start' };
      return this.last;
    }

    if (label !== 'Miss') {
      this.hitErrorsMs.push(deltaMs);
    }
    return this.complete(bestIndex, label, deltaMs, 'tap');
  }

  keyUp(laneOrKey: number | string, time: number): Judgment | null {
    let active: HoldingEntry | undefined;
    if (this.inputMode === 'any_key') {
      const key = String(laneOrKey);
      active = this.holdingByKey.get(key);
      if (!active) return null;
      this.holdingByKey.delete(key);
    } else {
      const lane = typeof laneOrKey === 'number' ? laneOrKey : Number(laneOrKey);
      active = this.holding.get(lane);
      if (!active) return null;
      this.holding.delete(lane);
    }
    const { index, startGrade, startDeltaMs } = active;
    const deltaMs = (time - noteEnd(this.notes[index])) * 1000;
    const endGrade = grade(deltaMs);
    const combined = RANK[startGrade] >= RANK[endGrade] ? startGrade : endGrade;
    if (combined !== 'Miss') {
      this.hitErrorsMs.push(startDeltaMs);
    }
    return this.complete(index, combined, deltaMs, 'hold end');
  }

  releaseAll(time: number): void {
    if (this.inputMode === 'any_key') {
      for (const key of Array.from(this.holdingByKey.keys())) {
        this.keyUp(key, time);
      }
    } else {
      for (const lane of Array.from(this.holding.keys())) {
        this.keyUp(lane, time);
      }
    }
  }

  setInputMode(nextMode: InputMode, time: number): void {
    if (this.inputMode === nextMode) return;
    this.releaseAll(time);
    this.inputMode = nextMode;
  }

  update(time: number): Judgment[] {
    let misses: Judgment[] | null = null;
    while (
      this.missCursor < this.notes.length &&
      this.notes[this.missCursor].time < time - 0.09 - 1e-9
    ) {
      const idx = this.missCursor;
      this.missCursor += 1;
      if (this.states[idx] === 'pending') {
        if (!misses) misses = [];
        misses.push(this.complete(idx, 'Miss', (time - this.notes[idx].time) * 1000, 'tap'));
      }
    }
    if (this.holding.size > 0) {
      for (const [lane, entry] of this.holding) {
        const endT = noteEnd(this.notes[entry.index]);
        if (time > endT + 0.09 + 1e-9) {
          this.holding.delete(lane);
          if (!misses) misses = [];
          misses.push(this.complete(entry.index, 'Miss', (time - endT) * 1000, 'hold end'));
        }
      }
    }
    if (this.holdingByKey.size > 0) {
      for (const [key, entry] of this.holdingByKey) {
        const endT = noteEnd(this.notes[entry.index]);
        if (time > endT + 0.09 + 1e-9) {
          this.holdingByKey.delete(key);
          if (!misses) misses = [];
          misses.push(this.complete(entry.index, 'Miss', (time - endT) * 1000, 'hold end'));
        }
      }
    }
    return misses ?? [];
  }

  finish(): void {
    for (let i = 0; i < this.states.length; i++) {
      if (this.states[i] === 'pending' || this.states[i] === 'holding') {
        this.complete(i, 'Miss', null);
      }
    }
    this.holding.clear();
    this.holdingByKey.clear();
  }

  /**
   * Resyncs note states & cursors when scrubbing timeline in PlaytestStage.
   */
  seekTo(timeSec: number): void {
    this.holding.clear();
    this.holdingByKey.clear();
    this.counts = { Perfect: 0, Great: 0, Good: 0, Miss: 0 };
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.ghosts = 0;
    this.hitErrorsMs = [];
    this.last = { label: 'Ready', deltaMs: null, noteIndex: null, phase: 'tap' };

    let nextCursor = this.notes.length;
    for (let i = 0; i < this.notes.length; i++) {
      if (this.notes[i].time < timeSec - 0.09) {
        this.states[i] = 'hit';
      } else {
        this.states[i] = 'pending';
        if (nextCursor === this.notes.length) nextCursor = i;
      }
    }
    this.missCursor = nextCursor;
  }

  /** Used by PunchInEditor live mode to re-sync judge state after replacing an interval */
  syncPunchInReplacement(updatedChart: Chart, punchStart: number, punchEnd: number): Judge {
    const next = new Judge(updatedChart, this.inputMode);
    const oldMap = new Map<string, NoteState>();
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      oldMap.set(`${n.time.toFixed(6)}:${n.lane}:${n.duration.toFixed(6)}:${n.type}`, this.states[i]);
    }
    for (let i = 0; i < next.notes.length; i++) {
      const n = next.notes[i];
      if (n.time >= punchStart - 1e-9 && n.time <= punchEnd + 1e-9) {
        next.states[i] = 'hit';
      } else {
        const key = `${n.time.toFixed(6)}:${n.lane}:${n.duration.toFixed(6)}:${n.type}`;
        next.states[i] = oldMap.get(key) ?? 'pending';
      }
    }
    next.counts = { ...this.counts };
    next.score = this.score;
    next.combo = this.combo;
    next.maxCombo = this.maxCombo;
    next.ghosts = this.ghosts;
    next.hitErrorsMs = [...this.hitErrorsMs];
    next.last = this.last;
    return next;
  }

  get accuracy(): number {
    const judged =
      this.counts.Perfect + this.counts.Great + this.counts.Good + this.counts.Miss;
    return judged > 0 ? (100 * this.score) / (judged * 1000) : 100.0;
  }

  get letterGrade(): 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' {
    return letterGradeFromAccuracy(this.accuracy, this.counts.Miss);
  }


  getActiveHoldTrick(nowSec: number): ActiveHoldTrick | null {
    let best: ActiveHoldTrick | null = null;
    const inspectEntry = (entry: HoldingEntry) => {
      const note = this.notes[entry.index];
      if (!note || note.type !== 'Hold' || note.duration <= 0) return;
      const tier = getHoldTrickTier(note.duration);
      const progress = Math.max(0, Math.min(1, (nowSec - note.time) / note.duration));
      if (!best || note.duration > best.duration) {
        best = { tier, progress, duration: note.duration, lane: note.lane };
      }
    };
    for (const entry of this.holding.values()) inspectEntry(entry);
    for (const entry of this.holdingByKey.values()) inspectEntry(entry);
    return best;
  }
}

export function computeErrorStatistics(hitErrorsMs: number[]): ErrorStats {
  const count = hitErrorsMs.length;
  const bins = new Array<number>(18).fill(0);
  if (count === 0) {
    return {
      count: 0,
      meanErrorMs: null,
      stdErrorMs: null,
      unstableRate: null,
      histogram: bins,
    };
  }
  const mean = hitErrorsMs.reduce((acc, v) => acc + v, 0) / count;
  const variance = hitErrorsMs.reduce((acc, v) => acc + (v - mean) ** 2, 0) / count;
  const std = Math.sqrt(variance);
  for (const value of hitErrorsMs) {
    const idx = Math.max(0, Math.min(17, Math.floor((value + 90) / 10)));
    bins[idx] += 1;
  }
  return {
    count,
    meanErrorMs: mean,
    stdErrorMs: std,
    unstableRate: std * 10,
    histogram: bins,
  };
}
