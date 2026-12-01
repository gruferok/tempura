export type AppScreen =
  | 'title'
  | 'hub'
  | 'playing'
  | 'paused'
  | 'gameover'
  | 'live_mapper'
  | 'calibration'
  | 'beat_snap'
  | 'karaoke_play';

export type HubWorkspace = 'rhythm' | 'karaoke';
export type HubSection = 'select' | 'consensus' | 'neural' | 'editor';

export type VisualMode = '3d' | 'classic_2d';
export type Orientation = 'vertical' | 'horizontal';
export type InputMode = 'any_key' | 'strict_lanes';
export type CameraMode = 'chase' | 'cinematic';
export type InstrumentRole = 'percussion' | 'melody';
export type NoteType = 'Tap' | 'Hold';

export type HoldTrickTier = 'none' | 'slide' | 'spin' | 'leap_of_faith';

export type DifficultyTier = 'Easy' | 'Normal' | 'Hard' | 'Insane' | 'Expert';

export interface DifficultyRating {
  stars: number;
  tier: DifficultyTier;
  tierColor: string;
  nps: number;
  peakNps: number;
  tapCount: number;
  holdCount: number;
  holdRatio: number;
  chordCount: number;
  chordRatio: number;
  longestHoldSec: number;
}

export interface Note {
  time: number;
  lane: number;
  duration: number;
  type: NoteType;
}

export interface TrackSpec {
  kind: 'synthetic' | 'file';
  id: string;
  name: string;
  audioPath: string | null;
  sampleRate: number;
  duration: number;
  bpm: number;
  leadIn: number;
  generatorVersion?: number;
  preset?: 'tempura_demo' | 'neon_drift' | 'kyoto_rain';
  formatLabel?: string;
}

export interface ChartMetadata {
  example_only?: boolean;
  demo?: boolean;
  generated_by?: string;
  include_in_training?: boolean;
  human_reviewed?: boolean;
  auto_quantized?: boolean;
  audio_offset_ms_used?: number;
  created_utc?: string;
  note?: string;
  beat_snap?: {
    version: number;
    algorithm: string;
    max_shift_ms: number;
    moved_notes: number;
    blocked_notes: number;
    detected_onsets: number;
    tempo_bpm: number | null;
  };
  ai_generation?: {
    sensitivity: number;
    threshold: number;
    detected_onsets: number;
    tempo_bpm: number | null;
  };
  consensus?: {
    source_count: number;
    merge_window_ms: number;
    min_agreement: number;
    consensus_ratio: number;
    avg_spread_ms: number;
  };
}

export interface Chart {
  schema_version: 1;
  time_unit: 'seconds';
  track: TrackSpec;
  lanes: number;
  keys: string[];
  notes: Note[];
  metadata: ChartMetadata;
}

export interface GameConfig {
  audioOffsetMs: number;
  visualOffsetMs: number;
  calibrated: boolean;
  volume: number;
  muted: boolean;
  scrollSeconds: number;
  visualMode: VisualMode;
  orientation: Orientation;
  inputMode: InputMode;
  cameraMode: CameraMode;
  holdThresholdMs: number;
  hitSoundEnabled: boolean;
  karaokeOctaveFree?: boolean;
  karaokeTranspose?: number;
  playbackRate?: number;
  karaokeVocalCut?: boolean;
  karaokeGuideVolume?: number;
  micNoiseGate?: number;
  micOffsetMs?: number;
  onlyActiveTrackFilter?: boolean;
}

export type JudgmentGrade = 'Perfect' | 'Great' | 'Good' | 'Miss';
export type JudgmentLabel = JudgmentGrade | 'Empty' | 'Ready';

export interface Judgment {
  label: JudgmentLabel;
  deltaMs: number | null;
  noteIndex: number | null;
  phase: 'tap' | 'hold start' | 'hold end';
}

export interface ErrorStats {
  count: number;
  meanErrorMs: number | null;
  stdErrorMs: number | null;
  unstableRate: number | null;
  histogram: number[];
}

export interface RhythmRadarData {
  rms: Float32Array;
  peaks: Float32Array;
  step: number;
  duration: number;
}

export interface SnapGrid {
  trackId: string;
  duration: number;
  onsets: number[];
  beats: number[];
  tempoBpm: number | null;
}

export interface SnapChange {
  noteIndex: number;
  lane: number;
  beforeTime: number;
  afterTime: number;
}

export interface SnapResult {
  chart: Chart;
  grid: SnapGrid;
  changes: SnapChange[];
  maxShiftMs: number;
  blockedNotes: number;
}

export interface ConsensusOptions {
  mergeWindowMs?: number;
  minAgreement?: number;
  holdThresholdMs?: number;
  targetKeys?: string[];
}

export interface ConsensusResult {
  chart: Chart;
  inputCount: number;
  totalRawNotes: number;
  clusterCount: number;
  keptNotes: number;
  consensusRatio: number;
  avgTimingSpreadMs: number;
  holdCount: number;
}

export interface NeuralEpochMetric {
  epoch: number;
  phase: 'bootstrap' | 'finetune';
  trainLoss: number;
  valLoss: number;
  onsetF1: number;
  precision: number;
  recall: number;
  holdMaeMs: number;
  learningRate: number;
}

export interface RunSummary {
  chartName: string;
  trackName: string;
  lanes: number;
  score: number;
  accuracy: number;
  maxCombo: number;
  counts: Record<JudgmentGrade, number>;
  ghosts: number;
  stats: ErrorStats;
  letterGrade: 'S+' | 'S' | 'A' | 'B' | 'C' | 'D';
  isNewBest: boolean;
  mode?: 'rhythm' | 'karaoke';
  playbackRate?: number;
}

export interface KaraokeNote {
  time: number;
  duration: number;
  midi: number;
  lyric: string;
  isGolden?: boolean;
}

export interface KaraokeChartMetadata {
  generated_by?: string;
  created_utc?: string;
  octave_free?: boolean;
  transpose_semitones?: number;
  note?: string;
  consensus?: {
    source_count: number;
    merge_window_ms: number;
    min_agreement: number;
    consensus_ratio: number;
    avg_spread_ms: number;
  };
}

export interface KaraokeChart {
  schema_version: 1;
  kind: 'karaoke';
  time_unit: 'seconds';
  track: TrackSpec;
  notes: KaraokeNote[];
  metadata: KaraokeChartMetadata;
}

export interface VocalRadarData {
  times: Float32Array;
  rms: Float32Array;
  midi: Float32Array;
  confidence: Float32Array;
  flux: Float32Array;
  step: number;
  duration: number;
}

export interface KaraokeDifficulty {
  stars: number;
  tier: DifficultyTier;
  tierColor: string;
  phraseCount: number;
  goldenCount: number;
  avgDurationSec: number;
  minMidi: number;
  maxMidi: number;
  notesPerMin: number;
}

export interface KaraokeConsensusResult {
  chart: KaraokeChart;
  inputCount: number;
  totalRawNotes: number;
  clusterCount: number;
  keptNotes: number;
  consensusRatio: number;
  avgTimingSpreadMs: number;
}
