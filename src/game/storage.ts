import { parseChartJson, serializeChart } from './chart';
import type { Chart, GameConfig } from './types';

const CONFIG_KEY = 'tempura_rhythm_config_v1';
const CHARTS_KEY = 'tempura_rhythm_saved_charts_v1';
const BESTS_KEY = 'tempura_rhythm_best_scores_v1';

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
};

export interface SavedChartRecord {
  id: string;
  name: string;
  savedAt: string;
  chart: Chart;
}

export interface BestScoreRecord {
  score: number;
  accuracy: number;
  maxCombo: number;
  grade: string;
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
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: GameConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch {
    // ignore quota issues
  }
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
  const id = `${chart.track.id}_${chart.lanes}K_${Date.now().toString(36)}`;
  const record: SavedChartRecord = {
    id,
    name,
    savedAt: new Date().toISOString(),
    chart,
  };
  const updated = [record, ...existing].slice(0, 24);
  try {
    localStorage.setItem(CHARTS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }
  return updated;
}

export function deleteChartRecord(id: string): SavedChartRecord[] {
  const updated = loadSavedCharts().filter((r) => r.id !== id);
  try {
    localStorage.setItem(CHARTS_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }
  return updated;
}

export function loadBestScores(): Record<string, BestScoreRecord> {
  try {
    const raw = localStorage.getItem(BESTS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, BestScoreRecord>) : {};
  } catch {
    return {};
  }
}

export function updateBestScore(chartKey: string, record: BestScoreRecord): { bests: Record<string, BestScoreRecord>; isNewBest: boolean } {
  const bests = loadBestScores();
  const prev = bests[chartKey];
  const isNewBest = !prev || record.score > prev.score;
  if (isNewBest) {
    bests[chartKey] = record;
    try {
      localStorage.setItem(BESTS_KEY, JSON.stringify(bests));
    } catch {
      // ignore
    }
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

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}
