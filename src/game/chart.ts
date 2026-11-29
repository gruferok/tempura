import type { Chart, Note, TrackSpec } from './types';

export const DEFAULT_LAYOUTS: Record<number, string[]> = {
  1: ['space'],
  2: ['f', 'j'],
  3: ['d', 'f', 'j'],
  4: ['d', 'f', 'j', 'k'],
  5: ['d', 'f', 'g', 'j', 'k'],
  6: ['a', 'd', 'f', 'j', 'k', 'l'],
  7: ['a', 'd', 'f', 'space', 'j', 'k', 'l'],
  8: ['a', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
};

export const RESERVED_KEYS = new Set([
  'escape',
  'return',
  'enter',
  'p',
  'r',
  's',
  'backspace',
  'tab',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
]);

export const LANE_COLORS = [
  '#51DED1', // Cyan
  '#A88DFF', // Violet
  '#69B2FF', // Sky Blue
  '#FF9EB4', // Coral Rose
  '#FFCD6F', // Warm Gold
  '#9AE489', // Mint Green
  '#51DED1',
  '#A88DFF',
];

export function normalizeKeyName(key: string): string {
  if (key === ' ') return 'space';
  return key.toLowerCase();
}

const CODE_TO_KEY: Record<string, string> = {
  Space: 'space',
  Semicolon: ';',
  Comma: ',',
  Period: '.',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Quote: "'",
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Escape: 'escape',
  Enter: 'enter',
  NumpadEnter: 'enter',
  Backspace: 'backspace',
  Tab: 'tab',
  ArrowLeft: 'arrowleft',
  ArrowRight: 'arrowright',
  ArrowUp: 'arrowup',
  ArrowDown: 'arrowdown',
};

/**
 * Resolves a KeyboardEvent to a canonical key name using physical `code` first
 * (so Russian/non-Latin OS layouts still trigger D/F/J/K/P/R/V/M accurately),
 * with fallback to `key` for synthetic/accessibility events.
 */
export function eventToKeyName(e: { key: string; code?: string }): string {
  const code = e.code;
  if (code) {
    if (code.startsWith('Key') && code.length === 4) {
      return code.slice(3).toLowerCase();
    }
    if (code.startsWith('Digit') && code.length === 6) {
      return code.slice(5);
    }
    if (/^F([1-9]|1[0-2])$/.test(code)) {
      return code.toLowerCase();
    }
    const mapped = CODE_TO_KEY[code];
    if (mapped) return mapped;
  }
  return normalizeKeyName(e.key);
}

export function keyLabel(key: string): string {
  const norm = normalizeKeyName(key);
  if (norm === 'space') return 'SPACE';
  if (norm === ';') return ';';
  return norm.toUpperCase();
}

export function validateKeys(keys: string[]): void {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 8 || keys.some((k) => typeof k !== 'string' || !k)) {
    throw new Error('Требуется от 1 до 8 клавиш.');
  }
  const normalized = keys.map(normalizeKeyName);
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('Клавиши дорожек должны быть уникальными.');
  }
  if (normalized.some((k) => RESERVED_KEYS.has(k))) {
    throw new Error('Esc, Enter, P, R, S, Backspace, Tab и F1–F5 зарезервированы.');
  }
}

export function noteEnd(note: Note): number {
  return note.time + note.duration;
}

export function sortNotes(notes: Note[]): Note[] {
  return [...notes].sort((a, b) => a.time - b.time || a.lane - b.lane);
}

export function validateChart(chart: Chart): void {
  if (chart.schema_version !== 1 || chart.time_unit !== 'seconds') {
    throw new Error('Поддерживается только schema_version=1 и time_unit=seconds.');
  }
  validateKeys(chart.keys);
  if (chart.lanes !== chart.keys.length) {
    throw new Error('Поле lanes не совпадает с количеством клавиш.');
  }
  if (!chart.track || (chart.track.kind !== 'file' && chart.track.kind !== 'synthetic')) {
    throw new Error('Отсутствует корректное описание трека.');
  }
  if (!chart.track.id || !Number.isFinite(chart.track.duration) || chart.track.duration <= 0) {
    throw new Error('Некорректная длительность трека.');
  }
  const duration = chart.track.duration;
  const previousEnd = new Array<number>(chart.lanes).fill(-1);
  for (const note of sortNotes(chart.notes)) {
    if (!Number.isInteger(note.lane) || note.lane < 0 || note.lane >= chart.lanes) {
      throw new Error('Номер дорожки выходит за пределы карты.');
    }
    if (!Number.isFinite(note.time) || note.time < 0 || !Number.isFinite(note.duration) || note.duration < 0) {
      throw new Error('Время и длительность нот должны быть конечными неотрицательными числами.');
    }
    if (note.type !== 'Tap' && note.type !== 'Hold') {
      throw new Error('Тип ноты должен быть Tap или Hold.');
    }
    if ((note.type === 'Tap' && note.duration !== 0) || (note.type === 'Hold' && note.duration <= 0)) {
      throw new Error('Tap не имеет длительности; Hold должен иметь длительность > 0.');
    }
    if (noteEnd(note) > duration + 1e-6) {
      throw new Error('Нота выходит за пределы длительности трека.');
    }
    if (note.time < previousEnd[note.lane] - 1e-6) {
      throw new Error('Обнаружены перекрывающиеся ноты на одной дорожке.');
    }
    previousEnd[note.lane] = noteEnd(note);
  }
}

export function parseChartJson(raw: unknown): Chart {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON карты должен быть объектом.');
  }
  const obj = raw as Record<string, unknown>;
  const rawNotes = Array.isArray(obj.notes) ? obj.notes : [];
  const notes: Note[] = rawNotes.map((item) => {
    const n = item as Record<string, unknown>;
    return {
      time: Number(n.time),
      lane: Number(n.lane),
      duration: Number(n.duration ?? 0),
      type: n.type === 'Hold' ? 'Hold' : 'Tap',
    };
  });
  const chart: Chart = {
    schema_version: (obj.schema_version as 1) ?? 1,
    time_unit: (obj.time_unit as 'seconds') ?? 'seconds',
    track: obj.track as TrackSpec,
    lanes: Number(obj.lanes),
    keys: (obj.keys as string[]).map(normalizeKeyName),
    notes: sortNotes(notes),
    metadata: (obj.metadata as Chart['metadata']) ?? {},
  };
  validateChart(chart);
  return chart;
}

export function serializeChart(chart: Chart): string {
  validateChart(chart);
  const ordered: Chart = {
    ...chart,
    notes: sortNotes(chart.notes),
  };
  return JSON.stringify(ordered, null, 2);
}

export function getNoteInstrument(lane: number): 'percussion' | 'melody' {
  return lane % 2 === 0 ? 'percussion' : 'melody';
}

/**
 * Deterministic dual-instrument rhythm chart:
 * even lanes (0, 2, ...) represent Percussion/Beat transients,
 * odd lanes (1, 3, ...) represent Melody/Synth phrases & Holds.
 */
export function generateDemoChart(track: TrackSpec, lanes: number = 4): Chart {
  const keys = [...(DEFAULT_LAYOUTS[lanes] ?? DEFAULT_LAYOUTS[4])];
  const beatInterval = track.bpm > 0 ? 60.0 / track.bpm : 0.5;
  const start = track.leadIn;
  const beats = Math.floor((track.duration - start) / beatInterval);
  const notes: Note[] = [];
  const melodyLane = (idx: number) =>
    lanes > 1 ? (1 + ((idx * 2) % Math.max(1, lanes - (lanes % 2 === 0 ? 0 : 1)))) % lanes : 0;
  const drumLane = (idx: number) => (idx * 2) % lanes;

  if (track.preset === 'neon_drift') {
    for (let i = 0; i < beats; i++) {
      const t = start + i * beatInterval;
      if (t >= track.duration - 0.1) break;
      // Percussion kick/snare groove on even lanes
      if (lanes > 1 || i % 8 !== 0) {
        notes.push({ time: t, lane: drumLane(i), duration: 0, type: 'Tap' });
      }

      // Melody offbeat synth phrasing & holds on odd lanes
      const halfT = t + beatInterval / 2;
      if (i % 16 === 0 && halfT + beatInterval * 2.3 < track.duration - 0.08 && lanes >= 4) {
        notes.push({
          time: halfT,
          lane: melodyLane(i),
          duration: Math.min(1.25, beatInterval * 2.2),
          type: 'Hold',
        });
      } else if (i % 8 === 0 && halfT + beatInterval * 0.9 < track.duration - 0.08 && lanes >= 2) {
        notes.push({
          time: halfT,
          lane: melodyLane(i),
          duration: Math.min(0.42, beatInterval * 0.85),
          type: 'Hold',
        });
      } else if (i % 2 === 1 && halfT < track.duration - 0.08 && i % 8 !== 1) {
        const candLane = melodyLane(i);
        const lastOnLane = notes.filter((n) => n.lane === candLane).pop();
        if (!lastOnLane || halfT > lastOnLane.time + lastOnLane.duration + 0.08) {
          notes.push({ time: halfT, lane: candLane, duration: 0, type: 'Tap' });
        }
      }
    }
  } else if (track.preset === 'kyoto_rain') {
    for (let i = 0; i < beats; i++) {
      const t = start + i * beatInterval;
      if (t >= track.duration - 0.1) break;
      if (i % 4 === 0 && t + beatInterval * 1.4 < track.duration - 0.08 && lanes >= 2) {
        // Warm sustained Rhodes Hold on Melody stream (phrase climax every 16 beats gets epic Hold)
        const dur = i % 16 === 0 && t + beatInterval * 2.1 < track.duration - 0.08 ? beatInterval * 1.9 : beatInterval * 1.25;
        notes.push({ time: t, lane: melodyLane(i), duration: dur, type: 'Hold' });
      } else {
        // Soft percussive pulse on Drum stream
        notes.push({ time: t, lane: drumLane(i), duration: 0, type: 'Tap' });
      }
      if (i % 4 === 2) {
        const halfT = t + beatInterval * 0.5;
        if (halfT < track.duration - 0.08) {
          const candLane = melodyLane(i + 1);
          const lastOnLane = notes.filter((n) => n.lane === candLane).pop();
          if (!lastOnLane || halfT > lastOnLane.time + lastOnLane.duration + 0.08) {
            notes.push({ time: halfT, lane: candLane, duration: 0, type: 'Tap' });
          }
        }
      }
    }
  } else {
    // Classic Tempura 120 BPM Dual-Instrument Demo Chart (Percussion on beats, Melody on syncopations/holds)
    for (let i = 0; i < beats; i++) {
      const t = start + i * beatInterval;
      if (t >= track.duration - 1e-9) break;
      if (i % 16 === 0 && lanes >= 4 && t + beatInterval * 2.5 < track.duration - 0.08) {
        // Phrase climax long Hold -> triggers epic 3D Leap of Faith!
        notes.push({
          time: t,
          lane: melodyLane(i),
          duration: Math.min(1.2, beatInterval * 2.3),
          type: 'Hold',
        });
      } else if (i % 8 === 0 && lanes >= 2 && t + beatInterval * 1.35 < track.duration - 0.08) {
        notes.push({
          time: t,
          lane: melodyLane(i),
          duration: Math.min(0.7, beatInterval * 1.3),
          type: 'Hold',
        });
      } else {
        notes.push({ time: t, lane: drumLane(i), duration: 0, type: 'Tap' });
      }
    }
    for (let i = 0; i < beats; i += 3) {
      if (i % 8 === 0 || (lanes === 2 && i % 8 === 1)) continue;
      const extra = start + i * beatInterval + beatInterval / 2;
      if (extra < track.duration - 1e-9) {
        const candLane = melodyLane(i);
        const conflict = notes.some(
          (n) => n.lane === candLane && extra >= n.time - 0.05 && extra <= n.time + n.duration + 0.08
        );
        if (!conflict) {
          notes.push({ time: extra, lane: candLane, duration: 0, type: 'Tap' });
        }
      }
    }
  }

  const chart: Chart = {
    schema_version: 1,
    time_unit: 'seconds',
    track,
    lanes: keys.length,
    keys,
    notes: sortNotes(notes),
    metadata: {
      example_only: true,
      demo: true,
      generated_by: 'demo_chart',
      note: 'Детерминированная двух-инструментальная ритм-карта (Ударные + Мелодия).',
    },
  };
  validateChart(chart);
  return chart;
}

/**
 * Punch-In Overdub Editor: replaces notes inside [start, end] while preserving
 * outside notes and repairing crossing Holds cleanly (fixing the Python repo's
 * inconsistent Hold truncation rule by converting short leftovers into Tap).
 */
export class PunchInEditor {
  public chart: Chart;
  public intervals: Array<[number, number]> = [];

  constructor(chart: Chart) {
    this.chart = {
      ...chart,
      keys: [...chart.keys],
      notes: sortNotes(chart.notes),
      metadata: { ...chart.metadata },
    };
  }

  get changed(): boolean {
    return this.intervals.length > 0;
  }

  replace(start: number, end: number, recordedNotes: Note[]): void {
    const duration = this.chart.track.duration;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > duration + 1e-6) {
      throw new Error('Некорректная граница Punch-In.');
    }
    const candidate: Note[] = [];
    for (const note of this.chart.notes) {
      if (note.time >= start - 1e-9 && note.time <= end + 1e-9) {
        continue;
      }
      if (note.type === 'Hold' && note.time < start && noteEnd(note) > start) {
        const prefix = start - note.time;
        if (prefix > 0.15) {
          candidate.push({ time: note.time, lane: note.lane, duration: prefix, type: 'Hold' });
        } else {
          candidate.push({ time: note.time, lane: note.lane, duration: 0, type: 'Tap' });
        }
      } else {
        candidate.push(note);
      }
    }
    for (const n of recordedNotes) {
      if (n.time >= start - 1e-9 && n.time <= end + 1e-9) {
        candidate.push(n);
      }
    }
    const sorted = sortNotes(candidate);
    const repaired: Note[] = [];
    for (let i = 0; i < sorted.length; i++) {
      let note = sorted[i];
      let following: Note | undefined;
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].lane === note.lane && sorted[j].time > note.time + 1e-9) {
          following = sorted[j];
          break;
        }
      }
      if (note.type === 'Hold' && following && noteEnd(note) > following.time) {
        const length = following.time - note.time;
        if (length > 0.15) {
          note = { time: note.time, lane: note.lane, duration: length, type: 'Hold' };
        } else {
          // Fixed from Python repo: convert short overlapping tail into a Tap instead of dropping!
          note = { time: note.time, lane: note.lane, duration: 0, type: 'Tap' };
        }
      }
      repaired.push(note);
    }

    const updated: Chart = {
      ...this.chart,
      notes: sortNotes(repaired),
      metadata: {
        ...this.chart.metadata,
        human_reviewed: true,
      },
    };
    validateChart(updated);
    this.chart = updated;
    this.intervals.push([start, end]);
  }
}
