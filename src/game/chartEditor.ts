import { noteEnd, sortNotes, validateChart } from './chart';
import { sortKaraokeNotes, validateKaraokeChart } from './karaokePitch';
import type { Chart, KaraokeChart, KaraokeNote, Note } from './types';

export interface EditorHistory<T> {
  present: T;
  past: T[];
  future: T[];
}

export function createEditorHistory<T>(initial: T): EditorHistory<T> {
  return { present: initial, past: [], future: [] };
}

export function pushEditorHistory<T>(
  history: EditorHistory<T>,
  nextState: T,
  maxSteps = 60
): EditorHistory<T> {
  const past = [...history.past, history.present].slice(-maxSteps);
  return { present: nextState, past, future: [] };
}

export function undoEditorHistory<T>(history: EditorHistory<T>): EditorHistory<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    present: previous,
    past: history.past.slice(0, -1),
    future: [history.present, ...history.future].slice(0, 60),
  };
}

export function redoEditorHistory<T>(history: EditorHistory<T>): EditorHistory<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    present: next,
    past: [...history.past, history.present].slice(-60),
    future: history.future.slice(1),
  };
}

export function snapTimeToBeatGrid(
  timeSec: number,
  bpm: number,
  leadIn = 0,
  subdivision = 4,
  duration = Infinity
): number {
  const safeBpm = Math.max(40, Math.min(260, bpm || 120));
  const step = 60 / safeBpm / Math.max(1, subdivision);
  const k = Math.round((timeSec - leadIn) / step);
  const snapped = leadIn + k * step;
  return Math.round(Math.max(0, Math.min(duration, snapped)) * 1000) / 1000;
}

function roundMs(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function resolveLaneOverlap(
  notes: Note[],
  candidate: Note,
  duration: number
): Note[] {
  const clampedStart = Math.max(0, Math.min(Math.max(0, duration - 0.02), candidate.time));
  let clampedDur =
    candidate.type === 'Hold'
      ? Math.max(0.08, Math.min(duration - clampedStart, candidate.duration))
      : 0;
  let fixed: Note = {
    time: roundMs(clampedStart),
    lane: candidate.lane,
    duration: candidate.type === 'Hold' ? roundMs(clampedDur) : 0,
    type: candidate.type,
  };

  // Prevent overlap on the same lane cleanly by trimming or pushing apart
  const others = notes.filter((n) => n !== candidate);
  const sameLane = others.filter((n) => n.lane === fixed.lane).sort((a, b) => a.time - b.time);
  for (const existing of sameLane) {
    if (
      fixed.time >= existing.time - 0.015 &&
      fixed.time <= noteEnd(existing) + 0.015
    ) {
      // Shift slightly past existing end if room exists
      const pushed = roundMs(Math.min(duration - 0.04, noteEnd(existing) + 0.03));
      if (pushed < duration - 0.04) {
        fixed = { ...fixed, time: pushed };
      }
    }
    if (fixed.type === 'Hold' && existing.time > fixed.time && noteEnd(fixed) > existing.time - 0.015) {
      clampedDur = existing.time - fixed.time - 0.02;
      if (clampedDur >= 0.08) {
        fixed = { ...fixed, duration: roundMs(clampedDur) };
      } else {
        fixed = { ...fixed, type: 'Tap', duration: 0 };
      }
    }
  }

  return sortNotes([...others, fixed]);
}

export function addRhythmNote(
  chart: Chart,
  timeSec: number,
  lane: number,
  durationSec = 0
): { chart: Chart; index: number } {
  const safeLane = Math.max(0, Math.min(chart.lanes - 1, Math.round(lane)));
  const isHold = durationSec >= 0.14;
  const candidate: Note = {
    time: roundMs(Math.max(0, Math.min(chart.track.duration - 0.03, timeSec))),
    lane: safeLane,
    duration: isHold ? roundMs(Math.min(chart.track.duration - timeSec, durationSec)) : 0,
    type: isHold ? 'Hold' : 'Tap',
  };
  const merged = resolveLaneOverlap(
    chart.notes.filter(
      (n) =>
        !(n.lane === safeLane && Math.abs(n.time - candidate.time) < 0.025)
    ),
    candidate,
    chart.track.duration
  );
  const next: Chart = {
    ...chart,
    notes: merged,
    metadata: { ...chart.metadata, human_reviewed: true },
  };
  validateChart(next);
  const idx = next.notes.findIndex(
    (n) => n.lane === safeLane && Math.abs(n.time - candidate.time) < 0.05
  );
  return { chart: next, index: Math.max(0, idx) };
}

export function deleteRhythmNote(chart: Chart, index: number): Chart {
  if (index < 0 || index >= chart.notes.length) return chart;
  const notes = chart.notes.filter((_, i) => i !== index);
  const next: Chart = {
    ...chart,
    notes,
    metadata: { ...chart.metadata, human_reviewed: true },
  };
  validateChart(next);
  return next;
}

export function updateRhythmNote(
  chart: Chart,
  index: number,
  patch: Partial<Pick<Note, 'time' | 'lane' | 'duration' | 'type'>>
): { chart: Chart; index: number } {
  const target = chart.notes[index];
  if (!target) return { chart, index: -1 };
  const nextLane =
    patch.lane !== undefined
      ? Math.max(0, Math.min(chart.lanes - 1, Math.round(patch.lane)))
      : target.lane;
  const nextTime = roundMs(
    Math.max(
      0,
      Math.min(
        chart.track.duration - 0.03,
        patch.time !== undefined ? patch.time : target.time
      )
    )
  );
  const desiredType = patch.type ?? target.type;
  let nextDur =
    patch.duration !== undefined
      ? patch.duration
      : desiredType === 'Hold'
        ? Math.max(0.24, target.duration)
        : 0;
  const isHold = desiredType === 'Hold' && nextDur >= 0.08;
  nextDur = isHold
    ? roundMs(Math.min(chart.track.duration - nextTime, Math.max(0.08, nextDur)))
    : 0;

  const updated: Note = {
    time: nextTime,
    lane: nextLane,
    duration: nextDur,
    type: isHold ? 'Hold' : 'Tap',
  };

  const remaining = chart.notes.filter((_, i) => i !== index);
  const merged = resolveLaneOverlap(remaining, updated, chart.track.duration);
  const next: Chart = {
    ...chart,
    notes: merged,
    metadata: { ...chart.metadata, human_reviewed: true },
  };
  validateChart(next);
  const newIdx = next.notes.findIndex(
    (n) => n.lane === updated.lane && Math.abs(n.time - updated.time) < 0.05
  );
  return { chart: next, index: Math.max(0, newIdx) };
}

function repairKaraokeNotes(notes: KaraokeNote[], duration: number): KaraokeNote[] {
  const sorted = sortKaraokeNotes(
    notes.map((n) => {
      const time = roundMs(Math.max(0, Math.min(Math.max(0, duration - 0.08), n.time)));
      const maxDur = Math.max(0.07, duration - time);
      const dur = roundMs(Math.max(0.07, Math.min(maxDur, n.duration)));
      return {
        time,
        duration: dur,
        midi: Math.max(36, Math.min(84, Math.round(n.midi))),
        lyric: (n.lyric || 'Ла').trim() || 'Ла',
        isGolden: Boolean(n.isGolden),
      };
    })
  );

  // Trim overlaps cleanly so notes remain monotonic and non-overlapping
  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i];
    const nxt = sorted[i + 1];
    if (cur.time + cur.duration > nxt.time - 0.01) {
      const trimmed = nxt.time - cur.time - 0.01;
      if (trimmed >= 0.07) {
        cur.duration = roundMs(trimmed);
      } else {
        nxt.time = roundMs(Math.min(duration - 0.08, cur.time + 0.08));
      }
    }
  }
  return sortKaraokeNotes(sorted);
}

export function addKaraokeNote(
  chart: KaraokeChart,
  timeSec: number,
  midi: number,
  durationSec = 0.45,
  lyric = 'Ла',
  isGolden = false
): { chart: KaraokeChart; index: number } {
  const safeTime = roundMs(Math.max(0, Math.min(chart.track.duration - 0.1, timeSec)));
  const candidate: KaraokeNote = {
    time: safeTime,
    duration: roundMs(Math.max(0.08, Math.min(chart.track.duration - safeTime, durationSec))),
    midi: Math.max(36, Math.min(84, Math.round(midi))),
    lyric: lyric.trim() || 'Ла',
    isGolden,
  };
  const filtered = chart.notes.filter((n) => Math.abs(n.time - safeTime) >= 0.04);
  const notes = repairKaraokeNotes([...filtered, candidate], chart.track.duration);
  const next: KaraokeChart = { ...chart, notes };
  validateKaraokeChart(next);
  const idx = next.notes.findIndex((n) => Math.abs(n.time - candidate.time) < 0.06);
  return { chart: next, index: Math.max(0, idx) };
}

export function deleteKaraokeNote(chart: KaraokeChart, index: number): KaraokeChart {
  if (index < 0 || index >= chart.notes.length) return chart;
  const notes = chart.notes.filter((_, i) => i !== index);
  const next: KaraokeChart = { ...chart, notes };
  validateKaraokeChart(next);
  return next;
}

export function updateKaraokeNote(
  chart: KaraokeChart,
  index: number,
  patch: Partial<KaraokeNote>
): { chart: KaraokeChart; index: number } {
  const cur = chart.notes[index];
  if (!cur) return { chart, index: -1 };
  const merged: KaraokeNote = {
    ...cur,
    ...patch,
    time:
      patch.time !== undefined
        ? roundMs(Math.max(0, Math.min(chart.track.duration - 0.08, patch.time)))
        : cur.time,
    duration:
      patch.duration !== undefined
        ? roundMs(Math.max(0.08, patch.duration))
        : cur.duration,
    midi:
      patch.midi !== undefined
        ? Math.max(36, Math.min(84, Math.round(patch.midi)))
        : cur.midi,
    lyric:
      patch.lyric !== undefined ? patch.lyric.trim() || 'Ла' : cur.lyric,
    isGolden:
      patch.isGolden !== undefined ? Boolean(patch.isGolden) : Boolean(cur.isGolden),
  };

  const rawList = chart.notes.map((n, i) => (i === index ? merged : { ...n }));
  const notes = repairKaraokeNotes(rawList, chart.track.duration);
  const next: KaraokeChart = { ...chart, notes };
  validateKaraokeChart(next);
  const newIdx = next.notes.findIndex((n) => Math.abs(n.time - merged.time) < 0.06);
  return { chart: next, index: Math.max(0, newIdx) };
}
