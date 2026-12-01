import { parseChartJson, serializeChart } from './chart';
import { sortKaraokeNotes, validateKaraokeChart } from './karaokePitch';
import type { Chart, GameConfig, KaraokeChart, NeuralEpochMetric } from './types';
import type { NeuralModelState } from './mlTrainer';
import type { VocalNeuralModelState } from './karaokeNeural';

const CONFIG_KEY = 'tempura_rhythm_config_v1';
const CHARTS_KEY = 'tempura_rhythm_saved_charts_v1';
const KARAOKE_CHARTS_KEY = 'tempura_karaoke_saved_charts_v1';
const BESTS_KEY = 'tempura_rhythm_best_scores_v1';
const RHYTHM_MODEL_KEY = 'tempura_rhythm_neural_active_v1';
const VOCAL_MODEL_KEY = 'tempura_vocal_neural_active_v1';
const NEURAL_PRESETS_KEY = 'tempura_neural_presets_v1';

const MAX_SAVED_RECORDS = 80;

export const DEFAULT_CONFIG: GameConfig = {
  audioOffsetMs: 0,
  visualOffsetMs: 0,
  calibrated: false,
  volume: 0.65,
  muted: false,
  scrollSeconds: 1.5,
  visualMode: '3d',
  orientation: 'vertical',
  inputMode: 'any_key',
  cameraMode: 'chase',
  holdThresholdMs: 150,
  hitSoundEnabled: true,
  karaokeOctaveFree: true,
  karaokeTranspose: 0,
  playbackRate: 1.0,
  karaokeVocalCut: false,
  karaokeGuideVolume: 0.3,
  micNoiseGate: 0.008,
  micOffsetMs: 0,
  onlyActiveTrackFilter: false,
};

export interface SavedChartRecord {
  id: string;
  name: string;
  savedAt: string;
  chart: Chart;
}

export interface SavedKaraokeRecord {
  id: string;
  name: string;
  savedAt: string;
  chart: KaraokeChart;
}

export interface BestScoreRecord {
  score: number;
  accuracy: number;
  maxCombo: number;
  grade: string;
}

export interface SavedNeuralPreset {
  id: string;
  kind: 'rhythm' | 'vocal';
  name: string;
  savedAt: string;
  epochs: number;
  trainedOnTracks: string[];
  model: NeuralModelState | VocalNeuralModelState;
}

let lastQuotaExceeded = false;

export function consumeStorageQuotaWarning(): boolean {
  const v = lastQuotaExceeded;
  lastQuotaExceeded = false;
  return v;
}

function safeWriteStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    lastQuotaExceeded = true;
    return false;
  }
}

export function loadConfig(): GameConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<GameConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      audioOffsetMs: clampNum(parsed.audioOffsetMs, -500, 500, 0),
      visualOffsetMs: clampNum(parsed.visualOffsetMs, -500, 500, 0),
      volume: clampNum(parsed.volume, 0, 1, 0.65),
      scrollSeconds: clampNum(parsed.scrollSeconds, 0.5, 4.0, 1.5),
      holdThresholdMs: clampNum(parsed.holdThresholdMs, 50, 500, 150),
      visualMode: parsed.visualMode === 'classic_2d' ? 'classic_2d' : '3d',
      orientation: parsed.orientation === 'horizontal' ? 'horizontal' : 'vertical',
      inputMode: parsed.inputMode === 'strict_lanes' ? 'strict_lanes' : 'any_key',
      cameraMode: parsed.cameraMode === 'cinematic' ? 'cinematic' : 'chase',
      karaokeOctaveFree:
        typeof parsed.karaokeOctaveFree === 'boolean' ? parsed.karaokeOctaveFree : true,
      karaokeTranspose: Math.round(clampNum(parsed.karaokeTranspose, -12, 12, 0)),
      playbackRate: clampNum(parsed.playbackRate, 0.5, 1.5, 1.0),
      karaokeVocalCut: Boolean(parsed.karaokeVocalCut),
      karaokeGuideVolume: clampNum(parsed.karaokeGuideVolume, 0, 1, 0.3),
      micNoiseGate: clampNum(parsed.micNoiseGate, 0.002, 0.08, 0.008),
      micOffsetMs: Math.round(clampNum(parsed.micOffsetMs, -300, 300, 0)),
      onlyActiveTrackFilter: Boolean(parsed.onlyActiveTrackFilter),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: GameConfig): void {
  safeWriteStorage(CONFIG_KEY, JSON.stringify(config));
}

export function loadSavedCharts(): SavedChartRecord[] {
  try {
    const raw = localStorage.getItem(CHARTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as Array<{ id: string; name: string; savedAt: string; chart: unknown }>;
    const valid: SavedChartRecord[] = [];
    for (const item of arr) {
      try {
        const chart = parseChartJson(item.chart);
        valid.push({
          id: item.id,
          name: item.name,
          savedAt: item.savedAt,
          chart,
        });
      } catch {
        // skip corrupted record
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveChartRecord(name: string, chart: Chart): SavedChartRecord[] {
  const existing = loadSavedCharts();
  const id = `${chart.track.id}_${chart.lanes}K_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const record: SavedChartRecord = {
    id,
    name: name.trim() || `${chart.track.name} ${chart.lanes}K`,
    savedAt: new Date().toISOString(),
    chart,
  };
  const updated = [record, ...existing].slice(0, MAX_SAVED_RECORDS);
  safeWriteStorage(CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function updateChartRecord(id: string, chart: Chart, name?: string): SavedChartRecord[] {
  const existing = loadSavedCharts();
  const updated = existing.map((r) =>
    r.id === id
      ? {
          ...r,
          name: name !== undefined ? name.trim() || r.name : r.name,
          savedAt: new Date().toISOString(),
          chart,
        }
      : r
  );
  safeWriteStorage(CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function renameChartRecord(id: string, nextName: string): SavedChartRecord[] {
  const trimmed = nextName.trim();
  const existing = loadSavedCharts();
  if (!trimmed) return existing;
  const updated = existing.map((r) => (r.id === id ? { ...r, name: trimmed } : r));
  safeWriteStorage(CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function duplicateChartRecord(id: string): SavedChartRecord[] {
  const existing = loadSavedCharts();
  const src = existing.find((r) => r.id === id);
  if (!src) return existing;
  const copyChart: Chart = {
    ...src.chart,
    keys: [...src.chart.keys],
    notes: src.chart.notes.map((n) => ({ ...n })),
    metadata: { ...src.chart.metadata },
  };
  return saveChartRecord(`${src.name} (копия)`, copyChart);
}

export function deleteChartRecord(id: string): SavedChartRecord[] {
  const updated = loadSavedCharts().filter((r) => r.id !== id);
  safeWriteStorage(CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function parseKaraokeChartJson(raw: unknown): KaraokeChart {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Ожидался JSON-объект караоке-карты.');
  }
  const obj = raw as Record<string, unknown>;
  const track = obj.track as KaraokeChart['track'] | undefined;
  const rawNotes = Array.isArray(obj.notes) ? obj.notes : null;
  if (!track || !rawNotes) {
    throw new Error('Караоке JSON не содержит поля track или notes.');
  }
  const notes = sortKaraokeNotes(
    rawNotes.map((n: unknown) => {
      const r = n as Record<string, unknown>;
      return {
        time: Number(r.time),
        duration: Number(r.duration),
        midi: Number(r.midi),
        lyric: typeof r.lyric === 'string' && r.lyric.trim() ? r.lyric : 'Ла',
        isGolden: Boolean(r.isGolden),
      };
    })
  );
  const chart: KaraokeChart = {
    schema_version: 1,
    kind: 'karaoke',
    time_unit: 'seconds',
    track,
    notes,
    metadata:
      obj.metadata && typeof obj.metadata === 'object'
        ? (obj.metadata as KaraokeChart['metadata'])
        : {},
  };
  validateKaraokeChart(chart);
  return chart;
}

export function loadSavedKaraokeCharts(): SavedKaraokeRecord[] {
  try {
    const raw = localStorage.getItem(KARAOKE_CHARTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as Array<{ id: string; name: string; savedAt: string; chart: unknown }>;
    const valid: SavedKaraokeRecord[] = [];
    for (const item of arr) {
      try {
        const chart = parseKaraokeChartJson(item.chart);
        valid.push({
          id: item.id,
          name: item.name,
          savedAt: item.savedAt,
          chart,
        });
      } catch {
        // skip corrupted karaoke record
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveKaraokeChartRecord(name: string, chart: KaraokeChart): SavedKaraokeRecord[] {
  const existing = loadSavedKaraokeCharts();
  const id = `karaoke_${chart.track.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const record: SavedKaraokeRecord = {
    id,
    name: name.trim() || `${chart.track.name} · Вокал`,
    savedAt: new Date().toISOString(),
    chart,
  };
  const updated = [record, ...existing].slice(0, MAX_SAVED_RECORDS);
  safeWriteStorage(KARAOKE_CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function updateKaraokeChartRecord(
  id: string,
  chart: KaraokeChart,
  name?: string
): SavedKaraokeRecord[] {
  const existing = loadSavedKaraokeCharts();
  const updated = existing.map((r) =>
    r.id === id
      ? {
          ...r,
          name: name !== undefined ? name.trim() || r.name : r.name,
          savedAt: new Date().toISOString(),
          chart,
        }
      : r
  );
  safeWriteStorage(KARAOKE_CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function renameKaraokeChartRecord(id: string, nextName: string): SavedKaraokeRecord[] {
  const trimmed = nextName.trim();
  const existing = loadSavedKaraokeCharts();
  if (!trimmed) return existing;
  const updated = existing.map((r) => (r.id === id ? { ...r, name: trimmed } : r));
  safeWriteStorage(KARAOKE_CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function duplicateKaraokeChartRecord(id: string): SavedKaraokeRecord[] {
  const existing = loadSavedKaraokeCharts();
  const src = existing.find((r) => r.id === id);
  if (!src) return existing;
  const copyChart: KaraokeChart = {
    ...src.chart,
    notes: src.chart.notes.map((n) => ({ ...n })),
    metadata: { ...src.chart.metadata },
  };
  return saveKaraokeChartRecord(`${src.name} (копия)`, copyChart);
}

export function deleteKaraokeChartRecord(id: string): SavedKaraokeRecord[] {
  const updated = loadSavedKaraokeCharts().filter((r) => r.id !== id);
  safeWriteStorage(KARAOKE_CHARTS_KEY, JSON.stringify(updated));
  return updated;
}

export function downloadKaraokeChartJson(chart: KaraokeChart, filename?: string): void {
  const json = JSON.stringify(chart, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (filename || `${chart.track.name}_karaoke`)
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  a.href = url;
  a.download = `${safeName || 'tempura_karaoke'}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function loadBestScores(): Record<string, BestScoreRecord> {
  try {
    const raw = localStorage.getItem(BESTS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, BestScoreRecord>) : {};
  } catch {
    return {};
  }
}

export function updateBestScore(
  chartKey: string,
  record: BestScoreRecord
): { bests: Record<string, BestScoreRecord>; isNewBest: boolean } {
  const bests = loadBestScores();
  const prev = bests[chartKey];
  const isNewBest = !prev || record.score > prev.score;
  if (isNewBest) {
    bests[chartKey] = record;
    safeWriteStorage(BESTS_KEY, JSON.stringify(bests));
  }
  return { bests, isNewBest };
}

export function downloadChartJson(chart: Chart, filename?: string): void {
  const json = serializeChart(chart);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = (filename || `${chart.track.name}_${chart.lanes}K`)
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  a.href = url;
  a.download = `${safeName || 'tempura_chart'}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Persistent Neural Model States & Named Presets

function sanitizeRhythmModel(raw: unknown): NeuralModelState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<NeuralModelState>;
  if (
    !Array.isArray(obj.onsetWeights) ||
    obj.onsetWeights.length !== 6 ||
    !Array.isArray(obj.holdWeights) ||
    obj.holdWeights.length !== 6 ||
    typeof obj.onsetBias !== 'number' ||
    typeof obj.holdBias !== 'number'
  ) {
    return null;
  }
  return {
    id: typeof obj.id === 'string' ? obj.id : 'rhythm-crnn-lite-v1',
    onsetWeights: obj.onsetWeights.map((n) => (Number.isFinite(n) ? Number(n) : 0)),
    onsetBias: Number.isFinite(obj.onsetBias) ? obj.onsetBias : -0.5,
    holdWeights: obj.holdWeights.map((n) => (Number.isFinite(n) ? Number(n) : 0)),
    holdBias: Number.isFinite(obj.holdBias) ? obj.holdBias : -0.5,
    history: Array.isArray(obj.history) ? (obj.history as NeuralEpochMetric[]).slice(-60) : [],
    trainedOnTracks: Array.isArray(obj.trainedOnTracks)
      ? obj.trainedOnTracks.filter((s): s is string => typeof s === 'string')
      : [],
    learningRate:
      typeof obj.learningRate === 'number' && Number.isFinite(obj.learningRate)
        ? obj.learningRate
        : 0.14,
  };
}

function sanitizeVocalModel(raw: unknown): VocalNeuralModelState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<VocalNeuralModelState>;
  if (
    !Array.isArray(obj.singWeights) ||
    obj.singWeights.length !== 6 ||
    !Array.isArray(obj.goldenWeights) ||
    obj.goldenWeights.length !== 6 ||
    typeof obj.singBias !== 'number' ||
    typeof obj.goldenBias !== 'number'
  ) {
    return null;
  }
  return {
    id: typeof obj.id === 'string' ? obj.id : 'vocal-pitch-crnn-lite-v1',
    singWeights: obj.singWeights.map((n) => (Number.isFinite(n) ? Number(n) : 0)),
    singBias: Number.isFinite(obj.singBias) ? obj.singBias : -0.42,
    goldenWeights: obj.goldenWeights.map((n) => (Number.isFinite(n) ? Number(n) : 0)),
    goldenBias: Number.isFinite(obj.goldenBias) ? obj.goldenBias : -0.68,
    history: Array.isArray(obj.history) ? (obj.history as NeuralEpochMetric[]).slice(-60) : [],
    trainedOnTracks: Array.isArray(obj.trainedOnTracks)
      ? obj.trainedOnTracks.filter((s): s is string => typeof s === 'string')
      : [],
    learningRate:
      typeof obj.learningRate === 'number' && Number.isFinite(obj.learningRate)
        ? obj.learningRate
        : 0.2,
  };
}

export function loadActiveRhythmModel(): NeuralModelState | null {
  try {
    const raw = localStorage.getItem(RHYTHM_MODEL_KEY);
    return raw ? sanitizeRhythmModel(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveActiveRhythmModel(model: NeuralModelState): void {
  const compact: NeuralModelState = {
    ...model,
    history: model.history.slice(-40),
  };
  safeWriteStorage(RHYTHM_MODEL_KEY, JSON.stringify(compact));
}

export function loadActiveVocalModel(): VocalNeuralModelState | null {
  try {
    const raw = localStorage.getItem(VOCAL_MODEL_KEY);
    return raw ? sanitizeVocalModel(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveActiveVocalModel(model: VocalNeuralModelState): void {
  const compact: VocalNeuralModelState = {
    ...model,
    history: model.history.slice(-40),
  };
  safeWriteStorage(VOCAL_MODEL_KEY, JSON.stringify(compact));
}

export function loadNeuralPresets(kind?: 'rhythm' | 'vocal'): SavedNeuralPreset[] {
  try {
    const raw = localStorage.getItem(NEURAL_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown[];
    if (!Array.isArray(parsed)) return [];
    const out: SavedNeuralPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Partial<SavedNeuralPreset>;
      if (p.kind !== 'rhythm' && p.kind !== 'vocal') continue;
      const validModel =
        p.kind === 'rhythm' ? sanitizeRhythmModel(p.model) : sanitizeVocalModel(p.model);
      if (!validModel || typeof p.id !== 'string' || typeof p.name !== 'string') continue;
      out.push({
        id: p.id,
        kind: p.kind,
        name: p.name,
        savedAt: typeof p.savedAt === 'string' ? p.savedAt : new Date().toISOString(),
        epochs: validModel.history.length,
        trainedOnTracks: validModel.trainedOnTracks,
        model: validModel,
      });
    }
    return kind ? out.filter((p) => p.kind === kind) : out;
  } catch {
    return [];
  }
}

export function saveNeuralPreset(
  kind: 'rhythm' | 'vocal',
  name: string,
  model: NeuralModelState | VocalNeuralModelState
): SavedNeuralPreset[] {
  const existing = loadNeuralPresets();
  const preset: SavedNeuralPreset = {
    id: `preset_${kind}_${Date.now().toString(36)}`,
    kind,
    name: name.trim() || (kind === 'rhythm' ? 'RhythmCRNN пресет' : 'VocalPitch пресет'),
    savedAt: new Date().toISOString(),
    epochs: model.history.length,
    trainedOnTracks: [...model.trainedOnTracks],
    model: {
      ...model,
      history: model.history.slice(-30),
    },
  };
  const updated = [preset, ...existing].slice(0, 24);
  safeWriteStorage(NEURAL_PRESETS_KEY, JSON.stringify(updated));
  return kind ? updated.filter((p) => p.kind === kind) : updated;
}

export function deleteNeuralPreset(id: string, filterKind?: 'rhythm' | 'vocal'): SavedNeuralPreset[] {
  const updated = loadNeuralPresets().filter((p) => p.id !== id);
  safeWriteStorage(NEURAL_PRESETS_KEY, JSON.stringify(updated));
  return filterKind ? updated.filter((p) => p.kind === filterKind) : updated;
}

// Library Backup Export / Import

export interface LibraryBackupPayload {
  schema_version: 1;
  exportedAt: string;
  charts: SavedChartRecord[];
  karaokeCharts: SavedKaraokeRecord[];
  bestScores: Record<string, BestScoreRecord>;
  neuralPresets: SavedNeuralPreset[];
}

export function exportLibraryBackupJson(): string {
  const payload: LibraryBackupPayload = {
    schema_version: 1,
    exportedAt: new Date().toISOString(),
    charts: loadSavedCharts(),
    karaokeCharts: loadSavedKaraokeCharts(),
    bestScores: loadBestScores(),
    neuralPresets: loadNeuralPresets(),
  };
  return JSON.stringify(payload, null, 2);
}

export function downloadLibraryBackup(): void {
  const json = exportLibraryBackupJson();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tempura_library_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function importLibraryBackupJson(rawText: string): {
  charts: SavedChartRecord[];
  karaokeCharts: SavedKaraokeRecord[];
  bestScores: Record<string, BestScoreRecord>;
  addedCharts: number;
  addedKaraoke: number;
} {
  const parsed = JSON.parse(rawText) as Partial<LibraryBackupPayload>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Некорректный JSON-файл резервной копии.');
  }

  const curCharts = loadSavedCharts();
  const seenChartIds = new Set(curCharts.map((c) => c.id));
  let addedCharts = 0;
  if (Array.isArray(parsed.charts)) {
    for (const item of parsed.charts) {
      try {
        const chart = parseChartJson(item.chart);
        const id =
          typeof item.id === 'string' && !seenChartIds.has(item.id)
            ? item.id
            : `${chart.track.id}_${chart.lanes}K_${Date.now().toString(36)}_${addedCharts}`;
        if (!seenChartIds.has(id)) {
          seenChartIds.add(id);
          curCharts.unshift({
            id,
            name: typeof item.name === 'string' ? item.name : chart.track.name,
            savedAt: typeof item.savedAt === 'string' ? item.savedAt : new Date().toISOString(),
            chart,
          });
          addedCharts++;
        }
      } catch {
        // skip invalid entry
      }
    }
  }
  const finalCharts = curCharts.slice(0, MAX_SAVED_RECORDS);
  safeWriteStorage(CHARTS_KEY, JSON.stringify(finalCharts));

  const curKaraoke = loadSavedKaraokeCharts();
  const seenKaraokeIds = new Set(curKaraoke.map((k) => k.id));
  let addedKaraoke = 0;
  if (Array.isArray(parsed.karaokeCharts)) {
    for (const item of parsed.karaokeCharts) {
      try {
        const chart = parseKaraokeChartJson(item.chart);
        const id =
          typeof item.id === 'string' && !seenKaraokeIds.has(item.id)
            ? item.id
            : `karaoke_${chart.track.id}_${Date.now().toString(36)}_${addedKaraoke}`;
        if (!seenKaraokeIds.has(id)) {
          seenKaraokeIds.add(id);
          curKaraoke.unshift({
            id,
            name: typeof item.name === 'string' ? item.name : `${chart.track.name} · Вокал`,
            savedAt: typeof item.savedAt === 'string' ? item.savedAt : new Date().toISOString(),
            chart,
          });
          addedKaraoke++;
        }
      } catch {
        // skip invalid entry
      }
    }
  }
  const finalKaraoke = curKaraoke.slice(0, MAX_SAVED_RECORDS);
  safeWriteStorage(KARAOKE_CHARTS_KEY, JSON.stringify(finalKaraoke));

  const curBests = loadBestScores();
  if (parsed.bestScores && typeof parsed.bestScores === 'object') {
    for (const [k, rec] of Object.entries(parsed.bestScores)) {
      if (rec && typeof rec.score === 'number') {
        if (!curBests[k] || rec.score > curBests[k].score) {
          curBests[k] = rec;
        }
      }
    }
  }
  safeWriteStorage(BESTS_KEY, JSON.stringify(curBests));

  if (Array.isArray(parsed.neuralPresets)) {
    const existingPresets = loadNeuralPresets();
    const seenP = new Set(existingPresets.map((p) => p.id));
    for (const p of parsed.neuralPresets) {
      if (p && typeof p.id === 'string' && !seenP.has(p.id) && (p.kind === 'rhythm' || p.kind === 'vocal')) {
        seenP.add(p.id);
        existingPresets.push(p);
      }
    }
    safeWriteStorage(NEURAL_PRESETS_KEY, JSON.stringify(existingPresets.slice(0, 24)));
  }

  return {
    charts: finalCharts,
    karaokeCharts: finalKaraoke,
    bestScores: curBests,
    addedCharts,
    addedKaraoke,
  };
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}
