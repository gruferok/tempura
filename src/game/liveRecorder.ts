import { noteEnd, sortNotes, validateChart, validateKeys } from './chart';
import type { Chart, ChartMetadata, Note, TrackSpec } from './types';

export class LiveRecorder {
  public readonly keys: string[];
  public readonly duration: number;
  public readonly holdThreshold: number;
  public notes: Note[] = [];
  public pressed = new Map<number, number>();
  public rewindCount = 0;

  constructor(keys: string[], duration: number, holdThresholdSec = 0.15) {
    validateKeys(keys);
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(holdThresholdSec) || holdThresholdSec <= 0) {
      throw new Error('Некорректная длительность или порог удержания.');
    }
    this.keys = [...keys];
    this.duration = duration;
    this.holdThreshold = holdThresholdSec;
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

  rewindTo(correctedTime: number): number {
    if (!Number.isFinite(correctedTime)) {
      throw new Error('Граница отката должна быть конечной.');
    }
    const cutoff = Math.max(0, Math.min(this.duration, correctedTime));
    const kept: Note[] = [];
    for (const note of this.notes) {
      if (note.time < cutoff - 1e-9) {
        kept.push(
          noteEnd(note) > cutoff
            ? this.finishedNote(note.lane, note.time, cutoff)
            : note
        );
      }
    }
    for (const [lane, start] of this.pressed.entries()) {
      if (start < cutoff - 1e-9) {
        kept.push(this.finishedNote(lane, start, cutoff));
      }
    }
    this.notes = kept;
    this.pressed.clear();
    this.rewindCount += 1;
    return cutoff;
  }

  releaseAll(time: number): void {
    for (const lane of Array.from(this.pressed.keys())) {
      this.keyUp(lane, time);
    }
  }

  undoLast(): Note | undefined {
    return this.notes.pop();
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
