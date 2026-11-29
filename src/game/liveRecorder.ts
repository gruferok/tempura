import { noteEnd, sortNotes, validateChart, validateKeys } from './chart';
import type { Chart, ChartMetadata, Note, TrackSpec } from './types';

export class LiveRecorder {
  public readonly keys: string[];
  public readonly duration: number;
  public readonly holdThreshold: number;
  public notes: Note[] = [];
  public pressed = new Map<number, number>();
  public rewindCount = 0;

  constructor(
    keys: string[],
    duration: number,
    holdThresholdSec = 0.15,
    initialNotes: Note[] = []
  ) {
    validateKeys(keys);
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isFinite(holdThresholdSec) ||
      holdThresholdSec <= 0
    ) {
      throw new Error('Некорректная длительность или порог удержания.');
    }
    this.keys = [...keys];
    this.duration = duration;
    this.holdThreshold = holdThresholdSec;
    if (initialNotes.length > 0) {
      this.notes = sortNotes(
        initialNotes
          .filter(
            (n) =>
              n.lane >= 0 &&
              n.lane < keys.length &&
              Number.isFinite(n.time) &&
              n.time >= 0 &&
              n.time < duration
          )
          .map((n) => ({ ...n }))
      );
    }
  }

  keyDown(lane: number, time: number): boolean {
    if (
      lane < 0 ||
      lane >= this.keys.length ||
      this.pressed.has(lane) ||
      !Number.isFinite(time) ||
      time < 0 ||
      time >= this.duration
    ) {
      return false;
    }
    if (this.notes.some((n) => n.lane === lane && noteEnd(n) > time + 1e-6)) {
      return false;
    }
    this.pressed.set(lane, time);
    return true;
  }

  private finishedNote(lane: number, start: number, time: number): Note {
    const dur = Math.min(this.duration, Math.max(start, time)) - start;
    const isHold = dur > this.holdThreshold + 1e-9;
    return {
      time: start,
      lane,
      duration: isHold ? dur : 0,
      type: isHold ? 'Hold' : 'Tap',
    };
  }

  keyUp(lane: number, time: number): Note | null {
    const start = this.pressed.get(lane);
    if (start === undefined || !Number.isFinite(time)) {
      return null;
    }
    this.pressed.delete(lane);
    const note = this.finishedNote(lane, start, time);
    this.notes.push(note);
    return note;
  }

  /**
   * Remove all notes belonging to a single lane (for re-recording a single button pass)
   * while leaving all other lanes intact.
   */
  clearLane(lane: number): number {
    if (lane < 0 || lane >= this.keys.length) return 0;
    this.pressed.delete(lane);
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => n.lane !== lane);
    return before - this.notes.length;
  }

  countByLane(): number[] {
    const counts = new Array<number>(this.keys.length).fill(0);
    for (const n of this.notes) {
      if (n.lane >= 0 && n.lane < counts.length) {
        counts[n.lane] += 1;
      }
    }
    return counts;
  }

  rewindTo(correctedTime: number, targetLane: number | null = null): number {
    if (!Number.isFinite(correctedTime)) {
      throw new Error('Граница отката должна быть конечной.');
    }
    const cutoff = Math.max(0, Math.min(this.duration, correctedTime));
    const kept: Note[] = [];
    for (const note of this.notes) {
      if (targetLane !== null && note.lane !== targetLane) {
        kept.push(note);
        continue;
      }
      if (note.time < cutoff - 1e-9) {
        kept.push(
          noteEnd(note) > cutoff
            ? this.finishedNote(note.lane, note.time, cutoff)
            : note
        );
      }
    }
    for (const [lane, start] of Array.from(this.pressed.entries())) {
      if (targetLane !== null && lane !== targetLane) {
        continue;
      }
      if (start < cutoff - 1e-9) {
        kept.push(this.finishedNote(lane, start, cutoff));
      }
      this.pressed.delete(lane);
    }
    this.notes = kept;
    this.rewindCount += 1;
    return cutoff;
  }

  releaseAll(time: number, targetLane: number | null = null): void {
    for (const lane of Array.from(this.pressed.keys())) {
      if (targetLane !== null && lane !== targetLane) continue;
      this.keyUp(lane, time);
    }
  }

  undoLast(targetLane: number | null = null): Note | undefined {
    if (targetLane === null) {
      return this.notes.pop();
    }
    for (let i = this.notes.length - 1; i >= 0; i--) {
      if (this.notes[i].lane === targetLane) {
        const [removed] = this.notes.splice(i, 1);
        return removed;
      }
    }
    return undefined;
  }

  visibleNotes(time: number): Note[] {
    const result = [...this.notes];
    for (const [lane, start] of this.pressed.entries()) {
      const length = Math.max(0, time - start);
      const isHold = length > this.holdThreshold;
      result.push({
        time: start,
        lane,
        duration: isHold ? length : 0,
        type: isHold ? 'Hold' : 'Tap',
      });
    }
    return sortNotes(result);
  }

  toChart(track: TrackSpec, metadata: ChartMetadata = {}): Chart {
    const chart: Chart = {
      schema_version: 1,
      time_unit: 'seconds',
      track,
      lanes: this.keys.length,
      keys: [...this.keys],
      notes: sortNotes(this.notes),
      metadata: {
        include_in_training: true,
        human_reviewed: true,
        created_utc: new Date().toISOString(),
        ...metadata,
      },
    };
    validateChart(chart);
    return chart;
  }
}
