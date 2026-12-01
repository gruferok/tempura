import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpDown,
  Brain,
  Check,
  Copy,
  Download,
  Edit3,
  FileUp,
  Filter,
  FolderArchive,
  Gauge,
  GitMerge,
  HardDrive,
  Mic,
  Mic2,
  Music,
  Pause,
  Pencil,
  Play,
  Save,
  Search,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { BUILTIN_TRACKS, WebAudioTransport, type LoadedAudioTrack } from '../game/audioEngine';
import { AUDIO_FILE_ACCEPT, AUDIO_FORMATS_LABEL, isSupportedAudioFile } from '../game/audioFormats';
import {
  DEFAULT_LAYOUTS,
  eventToKeyName,
  generateDemoChart,
  keyLabel,
  parseChartJson,
  validateKeys,
} from '../game/chart';
import { computeChartDifficulty } from '../game/difficulty';
import { getTrackVocalRadar } from '../game/karaokeCache';
import { autoGenerateKaraokeChart } from '../game/karaokePitch';
import {
  downloadChartJson,
  downloadLibraryBackup,
  type BestScoreRecord,
  type SavedChartRecord,
  type SavedKaraokeRecord,
} from '../game/storage';
import type {
  Chart,
  DifficultyRating,
  GameConfig,
  HubSection,
  HubWorkspace,
  KaraokeChart,
  TrackSpec,
} from '../game/types';
import { BeatSnapStage } from './BeatSnapStage';
import { ChartTimelineEditor } from './ChartTimelineEditor';
import { FullscreenButton } from './FullscreenButton';
import { KaraokeStudioPanel } from './KaraokeStudioPanel';
import { NeuralLabPanel } from './NeuralLabPanel';
import { TempuraEmblem } from './TempuraEmblem';

export interface StoredUserTrackMeta {
  trackId: string;
  name: string;
  spec: TrackSpec;
  savedAt: string;
}

interface StudioHubProps {
  activeTrack: LoadedAudioTrack;
  storedUserTracks: StoredUserTrackMeta[];
  restoringTrack?: boolean;
  savedCharts: SavedChartRecord[];
  bestScores: Record<string, BestScoreRecord>;
  config: GameConfig;
  quotaWarning?: boolean;
  onDismissQuotaWarning?: () => void;
  onSelectBuiltinTrack: (spec: TrackSpec) => void;
  onSelectStoredUserTrack: (trackId: string) => void;
  onUploadAudio: (file: File) => void;
  onPlayDemo: (lanes: number) => void;
  onPlaySavedChart: (chart: Chart, title: string, bestKey: string) => void;
  onStartLiveMapper: (
    keys: string[],
    options?: { initialLane?: number | null; existingChart?: Chart; title?: string }
  ) => void;
  onOpenCalibration: () => void;
  onImportChart: (chart: Chart, name: string) => void;
  onUpdateChart: (id: string, chart: Chart, name?: string) => void;
  onRenameChart: (id: string, nextName: string) => void;
  onDuplicateChart: (id: string) => void;
  onDeleteChart: (id: string) => void;
  savedKaraokeCharts: SavedKaraokeRecord[];
  onPlayKaraoke: (chart: KaraokeChart, title: string, bestKey: string) => void;
  onStartLiveKaraoke: (chart: KaraokeChart, title: string) => void;
  onSaveKaraoke: (name: string, chart: KaraokeChart) => void;
  onUpdateKaraoke: (id: string, chart: KaraokeChart, name?: string) => void;
  onRenameKaraoke: (id: string, nextName: string) => void;
  onDuplicateKaraoke: (id: string) => void;
  onDeleteKaraoke: (id: string) => void;
  onRestoreLibraryBackup?: (rawJson: string) => { addedCharts: number; addedKaraoke: number };
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onBackToTitle: () => void;
  uploadError?: string;
}

interface CarouselEntry {
  id: string;
  kind: 'demo' | 'saved';
  title: string;
  subtitle: string;
  chart: Chart;
  difficulty: DifficultyRating;
  bestKey: string;
  savedId?: string;
  matchesTrack: boolean;
}

const SECTION_TABS: Array<{ id: HubSection; label: string; icon: typeof Music }> = [
  { id: 'select', label: 'Выбор карты', icon: Music },
  { id: 'consensus', label: 'Auto-Chart и Консенсус', icon: GitMerge },
  { id: 'neural', label: 'Нейросеть', icon: Brain },
  { id: 'editor', label: 'Редактор карты', icon: Edit3 },
];

export function StudioHub({
  activeTrack,
  storedUserTracks,
  restoringTrack = false,
  savedCharts,
  bestScores,
  config,
  quotaWarning = false,
  onDismissQuotaWarning,
  onSelectBuiltinTrack,
  onSelectStoredUserTrack,
  onUploadAudio,
  onPlayDemo,
  onPlaySavedChart,
  onStartLiveMapper,
  onOpenCalibration,
  onImportChart,
  onUpdateChart,
  onRenameChart,
  onDuplicateChart,
  onDeleteChart,
  savedKaraokeCharts,
  onPlayKaraoke,
  onStartLiveKaraoke,
  onSaveKaraoke,
  onUpdateKaraoke,
  onRenameKaraoke,
  onDuplicateKaraoke,
  onDeleteKaraoke,
  onRestoreLibraryBackup,
  onUpdateConfig,
  onBackToTitle,
  uploadError,
}: StudioHubProps) {
  const [workspace, setWorkspace] = useState<HubWorkspace>('rhythm');
  const [section, setSection] = useState<HubSection>('select');

  const [selectedLanes, setSelectedLanes] = useState<number>(4);
  const [selectedCardId, setSelectedCardId] = useState<string>('demo-4');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'stars' | 'bpm' | 'name'>('stars');
  const [customRecordingKeys, setCustomRecordingKeys] = useState<string[] | null>(null);
  const [customKeyError, setCustomKeyError] = useState('');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [importError, setImportError] = useState('');
  const [dragAudio, setDragAudio] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [backupStatus, setBackupStatus] = useState('');

  const [editingRhythm, setEditingRhythm] = useState<{
    chart: Chart;
    title: string;
    savedId?: string;
  } | null>(null);
  const [editingKaraoke, setEditingKaraoke] = useState<{
    chart: KaraokeChart;
    title: string;
    savedId?: string;
  } | null>(null);

  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const chartInputRef = useRef<HTMLInputElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewTransportRef = useRef<WebAudioTransport | null>(null);

  const playbackRate = config.playbackRate ?? 1.0;
  const onlyActiveTrack = Boolean(config.onlyActiveTrackFilter);

  useEffect(() => {
    previewTransportRef.current?.setVolume(config.volume, config.muted);
  }, [config.volume, config.muted]);

  useEffect(() => {
    previewTransportRef.current?.setPlaybackRate(playbackRate);
  }, [playbackRate]);

  useEffect(() => {
    const oldTransport = previewTransportRef.current;
    previewTransportRef.current = null;
    if (oldTransport) {
      oldTransport.fadeOutAndDispose(0.22);
    }
    setPreviewPlaying(false);
    setPreviewProgress(0);

    return () => {
      previewTransportRef.current?.fadeOutAndDispose(0.18);
      previewTransportRef.current = null;
    };
  }, [activeTrack]);

  useEffect(() => {
    if (!previewPlaying) return;
    const id = window.setInterval(() => {
      const t = previewTransportRef.current;
      if (!t) return;
      const snap = t.snapshot();
      const pct = Math.max(0, Math.min(1, snap.songTime / Math.max(0.1, activeTrack.spec.duration)));
      setPreviewProgress(pct);
      if (snap.state === 'finished') {
        setPreviewPlaying(false);
        setPreviewProgress(0);
      }
    }, 60);
    return () => window.clearInterval(id);
  }, [previewPlaying, activeTrack.spec.duration]);

  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090E1B';
    ctx.fillRect(0, 0, w, h);

    const { rms, peaks } = activeTrack.radar;
    const midY = h / 2;
    const playedX = previewProgress * w;

    for (let x = 0; x < w; x += 2) {
      const idx = Math.min(rms.length - 1, Math.floor((x / w) * rms.length));
      const amp = rms[idx] * (h * 0.42);
      ctx.strokeStyle = x <= playedX ? '#51DED1' : 'rgba(81, 222, 209, 0.36)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, midY - amp);
      ctx.lineTo(x, midY + amp);
      ctx.stroke();

      if (peaks[idx] > 0.28) {
        ctx.strokeStyle = x <= playedX ? '#FFCD6F' : 'rgba(255, 205, 111, 0.26)';
        ctx.beginPath();
        ctx.moveTo(x, 6);
        ctx.lineTo(x, h - 6);
        ctx.stroke();
      }
    }

    if (previewProgress > 0) {
      ctx.fillStyle = '#EBF1FD';
      ctx.fillRect(playedX - 1, 0, 2, h);
    }
  }, [activeTrack, previewProgress, workspace, section]);

  useEffect(() => {
    if (customRecordingKeys === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === 'Escape') {
        setCustomRecordingKeys(null);
        setCustomKeyError('');
        return;
      }
      if (e.key === 'Backspace') {
        setCustomRecordingKeys((prev) => (prev ? prev.slice(0, -1) : null));
        return;
      }
      if (e.key === 'Enter') {
        try {
          validateKeys(customRecordingKeys);
          setCustomKeyError('');
          const chosen = [...customRecordingKeys];
          setCustomRecordingKeys(null);
          onStartLiveMapper(chosen);
        } catch (err) {
          setCustomKeyError(err instanceof Error ? err.message : 'Неверные клавиши');
        }
        return;
      }
      const norm = eventToKeyName(e);
      if (customRecordingKeys.length < 8 && !customRecordingKeys.includes(norm)) {
        setCustomRecordingKeys((prev) => (prev ? [...prev, norm] : [norm]));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [customRecordingKeys, onStartLiveMapper]);

  const togglePreview = () => {
    if (previewPlaying) {
      previewTransportRef.current?.fadeOutAndPause(0.24);
      setPreviewPlaying(false);
    } else {
      if (!previewTransportRef.current) {
        previewTransportRef.current = new WebAudioTransport(
          activeTrack.buffer,
          activeTrack.spec.duration,
          config.volume,
          config.muted,
          playbackRate
        );
      } else {
        previewTransportRef.current.setVolume(config.volume, config.muted);
        previewTransportRef.current.setPlaybackRate(playbackRate);
      }
      previewTransportRef.current.play(0.28);
      setPreviewPlaying(true);
    }
  };

  const handleWaveformSeek = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const targetSec = frac * activeTrack.spec.duration;
    if (!previewTransportRef.current) {
      previewTransportRef.current = new WebAudioTransport(
        activeTrack.buffer,
        activeTrack.spec.duration,
        config.volume,
        config.muted,
        playbackRate
      );
    }
    previewTransportRef.current.setVolume(config.volume, config.muted);
    previewTransportRef.current.setPlaybackRate(playbackRate);
    previewTransportRef.current.seek(targetSec);
    if (!previewPlaying) {
      previewTransportRef.current.play(0.22);
      setPreviewPlaying(true);
    }
    setPreviewProgress(frac);
  };

  const carouselEntries = useMemo<CarouselEntry[]>(() => {
    const demoEntries: CarouselEntry[] = [1, 2, 4, 6, 8].map((lanes) => {
      const chart = generateDemoChart(activeTrack.spec, lanes);
      const diff = computeChartDifficulty(chart);
      return {
        id: `demo-${lanes}`,
        kind: 'demo',
        title: `${activeTrack.spec.name} · ${lanes}K ${diff.tier}`,
        subtitle: `${lanes}K · ${chart.notes.length} нот · ${(chart.keys || []).map(keyLabel).join(' ')}`,
        chart,
        difficulty: diff,
        bestKey: `demo_${activeTrack.spec.id}_${lanes}K`,
        matchesTrack: true,
      };
    });

    const savedEntries: CarouselEntry[] = savedCharts.map((rec) => {
      const diff = computeChartDifficulty(rec.chart);
      return {
        id: `saved-${rec.id}`,
        kind: 'saved',
        title: rec.name,
        subtitle: `${rec.chart.lanes}K · ${rec.chart.notes.length} нот · ${rec.chart.keys.map(keyLabel).join(' ')}`,
        chart: rec.chart,
        difficulty: diff,
        bestKey: rec.id,
        savedId: rec.id,
        matchesTrack: rec.chart.track.id === activeTrack.spec.id,
      };
    });

    const q = searchQuery.trim().toLowerCase();
    const all = [...savedEntries, ...demoEntries].filter((item) => {
      if (onlyActiveTrack && !item.matchesTrack) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.chart.track.name.toLowerCase().includes(q) ||
        item.difficulty.tier.toLowerCase().includes(q)
      );
    });

    all.sort((a, b) => {
      if (a.matchesTrack !== b.matchesTrack) return a.matchesTrack ? -1 : 1;
      if (sortBy === 'stars') return a.difficulty.stars - b.difficulty.stars;
      if (sortBy === 'bpm') return b.chart.track.bpm - a.chart.track.bpm;
      return a.title.localeCompare(b.title);
    });

    return all;
  }, [activeTrack.spec, savedCharts, searchQuery, sortBy, onlyActiveTrack]);

  const activeEntry =
    carouselEntries.find((e) => e.id === selectedCardId) ??
    carouselEntries.find((e) => e.id === `demo-${selectedLanes}`) ??
    carouselEntries[0] ??
    null;

  const launchEntry = (entry: CarouselEntry) => {
    if (entry.kind === 'demo') {
      onPlayDemo(entry.chart.lanes);
    } else {
      onPlaySavedChart(entry.chart, entry.title, entry.bestKey);
    }
  };

  // Lazy karaoke fallback chart ONLY computed when Timeline Editor is opened in Karaoke workspace
  const fallbackKaraokeForEditor = useMemo<KaraokeChart | null>(() => {
    if (workspace !== 'karaoke' || section !== 'editor') return null;
    if (editingKaraoke) return editingKaraoke.chart;
    const saved = savedKaraokeCharts.find((r) => r.chart.track.id === activeTrack.spec.id) ?? savedKaraokeCharts[0];
    if (saved) return saved.chart;
    const radar = getTrackVocalRadar(activeTrack);
    return autoGenerateKaraokeChart(activeTrack.spec, radar, 0.58);
  }, [workspace, section, editingKaraoke, savedKaraokeCharts, activeTrack]);

  const rhythmChartForEditor =
    editingRhythm?.chart ?? activeEntry?.chart ?? generateDemoChart(activeTrack.spec, selectedLanes);
  const rhythmTitleForEditor =
    editingRhythm?.title ?? activeEntry?.title ?? `${activeTrack.spec.name} · ${selectedLanes}K`;

  const karaokeChartForEditor =
    editingKaraoke?.chart ??
    fallbackKaraokeForEditor ?? {
      schema_version: 1,
      kind: 'karaoke',
      time_unit: 'seconds',
      track: activeTrack.spec,
      notes: [],
      metadata: {},
    };
  const karaokeTitleForEditor =
    editingKaraoke?.title ??
    savedKaraokeCharts.find((r) => r.chart.track.id === activeTrack.spec.id)?.name ??
    `${activeTrack.spec.name} · Вокал`;

  const openRhythmEditor = (chart: Chart, title: string, savedId?: string) => {
    setEditingRhythm({ chart, title, savedId });
    setWorkspace('rhythm');
    setSection('editor');
  };

  const openKaraokeEditor = (chart: KaraokeChart, title: string, savedId?: string) => {
    setEditingKaraoke({ chart, title, savedId });
    setWorkspace('karaoke');
    setSection('editor');
  };

  return (
    <div className="min-h-dvh w-full overflow-x-hidden bg-[#0B0F1A] px-4 py-5 sm:px-5 sm:py-6 md:px-10 xl:px-14 xl:py-8">
      <div className="mx-auto max-w-[1640px] space-y-5">
        {/* Symmetrical 2-Level Header: Workspace Toggle + Controls */}
        <header className="space-y-3 border-b border-[#1E2A45] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={onBackToTitle}
                aria-label="На экран приветствия"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#131B2E] text-[#EBF1FD] transition-colors hover:border-[#51DED1]/60"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <TempuraEmblem size={40} />
              <div>
                <h1 className="font-display text-xl font-bold text-[#EBF1FD]">
                  Tempura · Единая студия
                </h1>
                <p className="text-xs text-[#92A1BD]">
                  {workspace === 'rhythm'
                    ? 'Ритм-режим · Beat-Snap · CRNN-lite · Piano-Roll 3D/2D'
                    : 'Вокальный режим · YIN f0 · Vocal Cut · Piano-Roll Караоке'}
                </p>
              </div>
            </div>

            {/* Level 1: Workspace Switcher (Ритм | Караоке) */}
            <div
              role="tablist"
              aria-label="Рабочее пространство"
              className="flex items-center gap-1 rounded-xl border border-[#23304C] bg-[#131B2E] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={workspace === 'rhythm'}
                data-testid="workspace-rhythm"
                onClick={() => setWorkspace('rhythm')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition-colors ${
                  workspace === 'rhythm'
                    ? 'bg-[#51DED1] text-[#080B13]'
                    : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
                }`}
              >
                <Music className="h-3.5 w-3.5" />
                Ритм
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workspace === 'karaoke'}
                data-testid="workspace-karaoke"
                onClick={() => setWorkspace('karaoke')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition-colors ${
                  workspace === 'karaoke'
                    ? 'bg-[#FF9EB4] text-[#080B13]'
                    : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
                }`}
              >
                <Mic2 className="h-3.5 w-3.5" />
                Караоке
              </button>
            </div>

            {/* Volume, Backup, Calibration, Fullscreen */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-10 items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-2.5">
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ muted: !config.muted })}
                  aria-label={config.muted ? 'Включить звук' : 'Выключить звук'}
                  className="text-[#EBF1FD] hover:text-[#51DED1]"
                >
                  {config.muted || config.volume === 0 ? (
                    <VolumeX className="h-4 w-4 text-[#FF718B]" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-[#51DED1]" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={config.muted ? 0 : Math.round(config.volume * 100)}
                  onChange={(e) => {
                    const pct = Number(e.target.value);
                    onUpdateConfig({
                      volume: Math.max(0, Math.min(1, pct / 100)),
                      muted: pct === 0,
                    });
                  }}
                  aria-label="Громкость музыки"
                  data-testid="hub-volume-slider"
                  className="w-16 accent-[#51DED1] cursor-pointer"
                />
                <span
                  data-testid="hub-volume-value"
                  className="w-8 text-right font-mono-tabular text-xs font-semibold text-[#CBD5E1]"
                >
                  {config.muted ? '0%' : `${Math.round(config.volume * 100)}%`}
                </span>
              </div>

              <button
                type="button"
                onClick={() => downloadLibraryBackup()}
                title="Скачать полную резервную копию карт, рекордов и нейро-пресетов"
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-2.5 text-xs font-semibold text-[#CBD5E1] hover:border-[#51DED1]/50 whitespace-nowrap"
              >
                <FolderArchive className="h-4 w-4 text-[#51DED1]" />
                Бэкап
              </button>
              {onRestoreLibraryBackup && (
                <>
                  <button
                    type="button"
                    onClick={() => backupInputRef.current?.click()}
                    title="Восстановить библиотеку из JSON-бэкапа"
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-2.5 text-xs font-semibold text-[#CBD5E1] hover:border-[#FFCD6F]/50 whitespace-nowrap"
                  >
                    <FileUp className="h-4 w-4 text-[#FFCD6F]" />
                    Восст.
                  </button>
                  <input
                    ref={backupInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      try {
                        const text = await file.text();
                        const res = onRestoreLibraryBackup(text);
                        setBackupStatus(
                          `Восстановлено: +${res.addedCharts} ритм-карт, +${res.addedKaraoke} караоке-карт`
                        );
                        window.setTimeout(() => setBackupStatus(''), 4000);
                      } catch (err) {
                        setBackupStatus(
                          err instanceof Error ? err.message : 'Ошибка восстановления бэкапа'
                        );
                      }
                    }}
                  />
                </>
              )}

              <button
                type="button"
                onClick={onOpenCalibration}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-3 text-xs font-semibold text-[#EBF1FD] hover:border-[#A88DFF]/70 whitespace-nowrap"
              >
                <Gauge className="h-4 w-4 text-[#A88DFF]" />
                Калибровка ({config.audioOffsetMs >= 0 ? '+' : ''}
                {config.audioOffsetMs.toFixed(0)}ms)
              </button>

              <FullscreenButton compact />
            </div>
          </div>

          {/* Level 2: Symmetrical 4-Tab Bar shared by Rhythm and Karaoke */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav
              aria-label="Подразделы рабочего пространства"
              className="flex flex-wrap items-center gap-1 rounded-xl bg-[#131B2E] p-1"
            >
              {SECTION_TABS.map((t) => {
                const Icon = t.icon;
                const active = section === t.id;
                const activeCls =
                  workspace === 'rhythm'
                    ? 'bg-[#1D2A45] text-[#51DED1] border border-[#51DED1]/40'
                    : 'bg-[#26192C] text-[#FF9EB4] border border-[#FF9EB4]/40';
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`section-tab-${t.id}`}
                    onClick={() => setSection(t.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                      active ? activeCls : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </nav>

            {/* Quick Active Audio Indicator + Switcher when outside Rhythm-Select */}
            {(workspace === 'karaoke' || section !== 'select') && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono-tabular text-[#8E9EBA]">Трек:</span>
                <select
                  aria-label="Быстрый выбор активного трека"
                  value={activeTrack.spec.id}
                  onChange={(e) => {
                    const id = e.target.value;
                    const b = BUILTIN_TRACKS.find((t) => t.id === id);
                    if (b) {
                      onSelectBuiltinTrack(b);
                      return;
                    }
                    const u = storedUserTracks.find((t) => t.trackId === id);
                    if (u) onSelectStoredUserTrack(u.trackId);
                  }}
                  className="max-w-[230px] rounded-lg border border-[#2B3B5C] bg-[#131B2E] px-2.5 py-1.5 text-xs font-semibold text-[#EBF1FD] focus:border-[#51DED1] focus:outline-none"
                >
                  {BUILTIN_TRACKS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                  {storedUserTracks.map((u) => (
                    <option key={u.trackId} value={u.trackId}>
                      [Аудио] {u.name}
                    </option>
                  ))}
                  {activeTrack.spec.kind === 'file' &&
                    !storedUserTracks.some((u) => u.trackId === activeTrack.spec.id) && (
                      <option value={activeTrack.spec.id}>[Файл] {activeTrack.spec.name}</option>
                    )}
                </select>
                {restoringTrack && (
                  <span className="font-mono-tabular text-[11px] text-[#FFCD6F]">
                    Загрузка аудио…
                  </span>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Global Storage Quota Warning or Backup Toast */}
        {quotaWarning && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FF718B]/50 bg-[#26131D] px-4 py-2.5 text-xs text-[#FF9EB4]">
            <span>
              Память браузера (localStorage) близка к лимиту. Сделайте резервную копию и удалите лишние старые карты.
            </span>
            {onDismissQuotaWarning && (
              <button
                type="button"
                onClick={onDismissQuotaWarning}
                className="rounded px-2 py-0.5 font-semibold text-[#EBF1FD] hover:bg-[#3A1E2E]"
              >
                Скрыть
              </button>
            )}
          </div>
        )}
        {backupStatus && (
          <div className="rounded-xl border border-[#51DED1]/40 bg-[#102231] px-4 py-2 text-xs font-semibold text-[#51DED1]">
            {backupStatus}
          </div>
        )}

        {/* MAIN CONTENT AREA BY WORKSPACE + SECTION */}
        {section === 'editor' ? (
          <ChartTimelineEditor
            workspace={workspace}
            activeTrack={activeTrack}
            config={config}
            rhythmChart={rhythmChartForEditor}
            rhythmTitle={rhythmTitleForEditor}
            rhythmSavedId={editingRhythm?.savedId}
            karaokeChart={karaokeChartForEditor}
            karaokeTitle={karaokeTitleForEditor}
            karaokeSavedId={editingKaraoke?.savedId}
            onSaveRhythm={(chart, name, replaceId) => {
              if (replaceId) {
                onUpdateChart(replaceId, chart, name);
              } else {
                onImportChart(chart, name);
              }
            }}
            onSaveKaraoke={(chart, name, replaceId) => {
              if (replaceId) {
                onUpdateKaraoke(replaceId, chart, name);
              } else {
                onSaveKaraoke(name, chart);
              }
            }}
            onPlayRhythm={(chart, title) =>
              onPlaySavedChart(chart, title, `editor_${chart.track.id}_${chart.lanes}K`)
            }
            onPlayKaraoke={(chart, title) =>
              onPlayKaraoke(chart, title, `karaoke_editor_${chart.track.id}`)
            }
          />
        ) : workspace === 'karaoke' ? (
          <KaraokeStudioPanel
            section={section}
            onChangeSection={setSection}
            activeTrack={activeTrack}
            savedKaraokeCharts={savedKaraokeCharts}
            bestScores={bestScores}
            config={config}
            onUpdateConfig={onUpdateConfig}
            onPlayKaraoke={onPlayKaraoke}
            onStartLiveKaraoke={onStartLiveKaraoke}
            onSaveKaraoke={onSaveKaraoke}
            onRenameKaraoke={onRenameKaraoke}
            onDuplicateKaraoke={onDuplicateKaraoke}
            onDeleteKaraoke={onDeleteKaraoke}
            onOpenEditor={openKaraokeEditor}
          />
        ) : section === 'consensus' ? (
          <BeatSnapStage
            embedded
            track={activeTrack}
            savedCharts={savedCharts}
            onPlayChart={(chart, title) =>
              onPlaySavedChart(chart, title, `snap_${chart.track.id}_${chart.lanes}K`)
            }
            onSaveChart={(name, chart) => onImportChart(chart, name)}
          />
        ) : section === 'neural' ? (
          /* NOTE: Do NOT pass key={activeTrack.spec.id} so active neural weights persist across track switches! */
          <NeuralLabPanel
            activeTrack={activeTrack}
            savedCharts={savedCharts}
            onPlayChart={onPlaySavedChart}
            onSaveChart={(name, chart) => onImportChart(chart, name)}
          />
        ) : (
          /* RHYTHM -> SELECT */
          <div className="grid gap-6 lg:grid-cols-12">
            {/* LEFT STAGE (5 cols): Active Map Details + Audio Preview + Controls */}
            <div className="min-w-0 space-y-5 lg:col-span-5">
              {activeEntry && (
                <section
                  className="relative overflow-hidden rounded-2xl border bg-[#111728] p-5 shadow-xl transition-colors"
                  style={{
                    borderColor: `${activeEntry.difficulty.tierColor}66`,
                    boxShadow: `0 0 36px -12px ${activeEntry.difficulty.tierColor}40`,
                  }}
                >
                  <div
                    className="absolute inset-y-0 left-0 w-1.5"
                    style={{ backgroundColor: activeEntry.difficulty.tierColor }}
                  />
                  <div className="pl-2 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="font-mono-tabular rounded-md px-2 py-0.5 text-[11px] font-bold uppercase text-[#080B13]"
                            style={{ backgroundColor: activeEntry.difficulty.tierColor }}
                          >
                            {activeEntry.difficulty.tier}
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono-tabular text-sm font-bold text-[#FFCD6F]">
                            <Star className="h-3.5 w-3.5 fill-current" />
                            {activeEntry.difficulty.stars.toFixed(2)}★
                          </span>
                          <span className="font-mono-tabular text-xs text-[#92A1BD]">
                            {activeEntry.chart.lanes}K
                          </span>
                        </div>
                        <h2
                          data-testid="selected-map-title"
                          className="mt-1.5 break-words font-display text-lg font-bold text-[#EBF1FD] sm:text-xl"
                        >
                          {activeEntry.title}
                        </h2>
                        <p className="font-mono-tabular text-xs text-[#92A1BD]">
                          {activeEntry.chart.track.bpm} BPM · {activeEntry.chart.track.duration.toFixed(0)}s ·{' '}
                          {activeEntry.chart.notes.length} нот
                        </p>
                      </div>

                      {bestScores[activeEntry.bestKey] && (
                        <div className="text-right font-mono-tabular">
                          <div className="text-lg font-extrabold text-[#FFCD6F]">
                            {bestScores[activeEntry.bestKey].grade}
                          </div>
                          <div className="text-xs text-[#CBD5E1]">
                            {bestScores[activeEntry.bestKey].accuracy.toFixed(1)}%
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-center font-mono-tabular text-xs sm:grid-cols-4">
                      <div className="rounded-lg bg-[#0B101E] p-2">
                        <div className="text-[10px] text-[#7E8EAC]">Ср. NPS</div>
                        <div className="font-bold text-[#51DED1]">
                          {activeEntry.difficulty.nps.toFixed(1)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#0B101E] p-2">
                        <div className="text-[10px] text-[#7E8EAC]">Пик NPS</div>
                        <div className="font-bold text-[#FFCD6F]">
                          {activeEntry.difficulty.peakNps.toFixed(1)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#0B101E] p-2">
                        <div className="text-[10px] text-[#7E8EAC]">Hold %</div>
                        <div className="font-bold text-[#A88DFF]">
                          {Math.round(activeEntry.difficulty.holdRatio * 100)}%
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#0B101E] p-2">
                        <div className="text-[10px] text-[#7E8EAC]">Макс Hold</div>
                        <div className="font-bold text-[#69B2FF]">
                          {activeEntry.difficulty.longestHoldSec.toFixed(2)}s
                        </div>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        data-start="true"
                        onClick={() => launchEntry(activeEntry)}
                        className="inline-flex flex-1 items-center justify-center gap-2.5 rounded-xl bg-[#51DED1] px-5 py-3 text-sm font-bold text-[#080B13] shadow-lg transition-transform hover:scale-[1.01] active:scale-[0.99]"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        {config.visualMode === '3d'
                          ? `Запустить 3D (${activeEntry.chart.lanes}K)`
                          : `Запустить 2D (${activeEntry.chart.lanes}K)`}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openRhythmEditor(
                            activeEntry.chart,
                            activeEntry.title,
                            activeEntry.savedId
                          )
                        }
                        title="Редактировать на визуальном таймлайне"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-3.5 py-3 text-xs font-semibold text-[#A88DFF] hover:border-[#A88DFF]"
                      >
                        <Edit3 className="h-4 w-4" />
                        Редактор
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {/* Audio Track & Waveform Preview (Built-in + Persisted IndexedDB User Tracks) */}
              <section
                onDragOver={(e) => {
                  if (e.dataTransfer?.types.includes('Files')) {
                    e.preventDefault();
                    setDragAudio(true);
                  }
                }}
                onDragLeave={() => setDragAudio(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragAudio(false);
                  const file = e.dataTransfer?.files?.[0];
                  if (file && isSupportedAudioFile(file.name, file.type)) {
                    onUploadAudio(file);
                  }
                }}
                className={`rounded-2xl border p-5 space-y-3.5 transition-colors ${
                  dragAudio
                    ? 'border-[#51DED1] bg-[#142238]'
                    : 'border-[#24314E] bg-[#111728]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[#92A1BD]">
                      Аудиоисточник и предпрослушивание
                    </h2>
                    <p className="mt-0.5 font-mono-tabular text-[10px] text-[#7E8EAC]">
                      {AUDIO_FORMATS_LABEL} · автосохранение в IndexedDB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => audioInputRef.current?.click()}
                    title={`Поддерживаются: ${AUDIO_FORMATS_LABEL}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-1.5 text-xs font-semibold text-[#FFCD6F] hover:border-[#FFCD6F]/60 whitespace-nowrap shrink-0"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Загрузить аудио
                  </button>
                  <input
                    ref={audioInputRef}
                    type="file"
                    accept={AUDIO_FILE_ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) onUploadAudio(file);
                      e.target.value = '';
                    }}
                  />
                </div>

                {uploadError && <p className="text-xs text-[#FF718B]">{uploadError}</p>}

                <div className="grid gap-2 sm:grid-cols-3">
                  {BUILTIN_TRACKS.map((spec) => {
                    const selected = activeTrack.spec.id === spec.id;
                    return (
                      <button
                        key={spec.id}
                        type="button"
                        onClick={() => onSelectBuiltinTrack(spec)}
                        className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                          selected
                            ? 'border-[#51DED1] bg-[#16233A] shadow-[0_0_20px_-6px_rgba(81,222,209,0.45)]'
                            : 'border-[#23304C] bg-[#0C111E] hover:border-[#394D78]'
                        }`}
                      >
                        <div className="truncate text-xs font-bold text-[#EBF1FD]">{spec.name}</div>
                        <div className="font-mono-tabular text-[11px] text-[#8E9EBA]">
                          {spec.bpm} BPM · {spec.duration.toFixed(0)}s
                        </div>
                      </button>
                    );
                  })}
                </div>

                {storedUserTracks.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#92A1BD]">
                      <HardDrive className="h-3.5 w-3.5 text-[#FFCD6F]" />
                      Сохранённые аудиофайлы ({storedUserTracks.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {storedUserTracks.map((t) => {
                        const selected = activeTrack.spec.id === t.trackId;
                        return (
                          <button
                            key={t.trackId}
                            type="button"
                            onClick={() => onSelectStoredUserTrack(t.trackId)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                              selected
                                ? 'border-[#FFCD6F] bg-[#221D16] text-[#FFCD6F]'
                                : 'border-[#23304C] bg-[#0C111E] text-[#CBD5E1] hover:border-[#FFCD6F]/50'
                            }`}
                          >
                            <span className="max-w-[160px] truncate">{t.name}</span>
                            <span className="font-mono-tabular text-[10px] opacity-75">
                              {t.spec.bpm} BPM
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {activeTrack.spec.kind === 'file' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FFCD6F] bg-[#1C2133] px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="rounded bg-[#FFCD6F]/20 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-[#FFCD6F]">
                        {activeTrack.spec.formatLabel ?? 'Audio'}
                      </span>
                      <span className="truncate font-semibold text-[#EBF1FD]">
                        {activeTrack.spec.name}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-[#FFCD6F]">
                      {activeTrack.spec.duration.toFixed(1)}s · {activeTrack.spec.bpm} BPM ·{' '}
                      {(activeTrack.spec.sampleRate / 1000).toFixed(1)} kHz
                    </span>
                  </div>
                )}

                <div className="overflow-hidden rounded-xl border border-[#23304C]">
                  <canvas
                    ref={waveCanvasRef}
                    width={520}
                    height={64}
                    onClick={handleWaveformSeek}
                    title="Кликните для перемотки"
                    className="block h-[64px] w-full max-w-full cursor-pointer"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#92A1BD]">
                  <span className="font-mono-tabular">
                    Атак: {activeTrack.grid.onsets.length} ·{' '}
                    {activeTrack.grid.tempoBpm ?? activeTrack.spec.bpm} BPM
                  </span>
                  <button
                    type="button"
                    onClick={togglePreview}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition-colors ${
                      previewPlaying
                        ? 'bg-[#FF718B]/20 text-[#FF718B]'
                        : 'bg-[#51DED1]/15 text-[#51DED1] hover:bg-[#51DED1]/25'
                    }`}
                  >
                    {previewPlaying ? (
                      <>
                        <Pause className="h-3.5 w-3.5" />
                        Пауза (fade-out)
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 fill-current" />
                        Прослушать (fade-in)
                      </>
                    )}
                  </button>
                </div>
              </section>

              {/* Gameplay & Sync Settings */}
              <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[#92A1BD]">
                    Режим игры и синхронизация
                  </h2>
                  <Sliders className="h-4 w-4 text-[#92A1BD]" />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1 text-xs text-[#92A1BD]">Вид игры</div>
                    <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ visualMode: '3d' })}
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          config.visualMode === '3d' ? 'bg-[#1D2A45] text-[#51DED1]' : 'text-[#8E9EBA]'
                        }`}
                      >
                        3D Трасса
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ visualMode: 'classic_2d' })}
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          config.visualMode === 'classic_2d'
                            ? 'bg-[#1D2A45] text-[#69B2FF]'
                            : 'text-[#8E9EBA]'
                        }`}
                      >
                        Классика 2D
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 text-xs text-[#92A1BD]">Режим нажатий</div>
                    <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ inputMode: 'any_key' })}
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          config.inputMode === 'any_key' ? 'bg-[#1D2A45] text-[#51DED1]' : 'text-[#8E9EBA]'
                        }`}
                      >
                        Любая клавиша
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ inputMode: 'strict_lanes' })}
                        className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                          config.inputMode === 'strict_lanes'
                            ? 'bg-[#1D2A45] text-[#51DED1]'
                            : 'text-[#8E9EBA]'
                        }`}
                      >
                        По линиям
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 text-xs text-[#92A1BD]">
                      {config.visualMode === '3d' ? '3D Камера' : 'Ориентация 2D'}
                    </div>
                    {config.visualMode === '3d' ? (
                      <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ cameraMode: 'chase' })}
                          className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                            config.cameraMode === 'chase' ? 'bg-[#1D2A45] text-[#A88DFF]' : 'text-[#8E9EBA]'
                          }`}
                        >
                          Погоня
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ cameraMode: 'cinematic' })}
                          className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                            config.cameraMode === 'cinematic'
                              ? 'bg-[#1D2A45] text-[#A88DFF]'
                              : 'text-[#8E9EBA]'
                          }`}
                        >
                          Панорама
                        </button>
                      </div>
                    ) : (
                      <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ orientation: 'vertical' })}
                          className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                            config.orientation === 'vertical'
                              ? 'bg-[#1D2A45] text-[#69B2FF]'
                              : 'text-[#8E9EBA]'
                          }`}
                        >
                          Вертикально
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ orientation: 'horizontal' })}
                          className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                            config.orientation === 'horizontal'
                              ? 'bg-[#1D2A45] text-[#69B2FF]'
                              : 'text-[#8E9EBA]'
                          }`}
                        >
                          Горизонтально
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                      <span>Скорость нот</span>
                      <span className="font-mono-tabular text-[#EBF1FD]">
                        {config.scrollSeconds.toFixed(2)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={3.5}
                      step={0.1}
                      value={config.scrollSeconds}
                      onChange={(e) => onUpdateConfig({ scrollSeconds: Number(e.target.value) })}
                      aria-label="Скорость нот"
                      className="mt-2 w-full accent-[#51DED1]"
                    />
                  </div>
                </div>

                {/* Practice Speed Rate 0.75x / 1.0x / 1.25x */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2 text-xs">
                  <span className="font-semibold text-[#CBD5E1]">Темп трека (Практика)</span>
                  <div className="flex gap-1">
                    {[0.75, 1.0, 1.25].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => onUpdateConfig({ playbackRate: r })}
                        className={`rounded-md px-2.5 py-1 font-mono-tabular text-[11px] font-bold ${
                          Math.abs(playbackRate - r) < 0.02
                            ? 'bg-[#A88DFF] text-[#080B13]'
                            : 'bg-[#161F36] text-[#92A1BD]'
                        }`}
                      >
                        {r === 1 ? '1.0x' : `${r}x`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[#1E2A45] pt-3 text-xs">
                  <label className="flex items-center gap-2 text-[#CBD5E1]">
                    <input
                      type="checkbox"
                      checked={config.hitSoundEnabled}
                      onChange={(e) => onUpdateConfig({ hitSoundEnabled: e.target.checked })}
                      className="accent-[#51DED1]"
                    />
                    Звук нажатия (hit-sound)
                  </label>
                  <span className="font-mono-tabular text-[#7E8EAC]">
                    Audio {config.audioOffsetMs >= 0 ? '+' : ''}
                    {config.audioOffsetMs.toFixed(0)}ms · Visual {config.visualOffsetMs >= 0 ? '+' : ''}
                    {config.visualOffsetMs.toFixed(0)}ms
                  </span>
                </div>
              </section>
            </div>

            {/* RIGHT STAGE (7 cols): osu!-style Beatmap Carousel + Creation Tools */}
            <div className="min-w-0 space-y-5 lg:col-span-7">
              <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#EBF1FD]">
                      Навигатор карт · Star Rating (★)
                    </h2>
                    <p className="text-xs text-[#92A1BD]">
                      Нажмите на карту для подсветки, дважды — для старта, или откройте в редакторе
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[#7E8EAC]" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Поиск карты..."
                        aria-label="Поиск карты"
                        className="h-9 w-36 rounded-lg border border-[#2B3B5C] bg-[#0B101E] pr-2.5 pl-8 text-xs text-[#EBF1FD] placeholder-[#64748B] focus:border-[#51DED1] focus:outline-none"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ onlyActiveTrackFilter: !onlyActiveTrack })}
                      title="Показать карты только для активного трека"
                      className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold ${
                        onlyActiveTrack
                          ? 'border-[#51DED1] bg-[#122638] text-[#51DED1]'
                          : 'border-[#2B3B5C] bg-[#0B101E] text-[#CBD5E1]'
                      }`}
                    >
                      <Filter className="h-3.5 w-3.5" />
                      Этот трек
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setSortBy((prev) => (prev === 'stars' ? 'bpm' : prev === 'bpm' ? 'name' : 'stars'))
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#0B101E] px-2.5 text-xs font-semibold text-[#CBD5E1] hover:border-[#51DED1]/50"
                    >
                      <ArrowUpDown className="h-3.5 w-3.5 text-[#51DED1]" />
                      {sortBy === 'stars' ? 'По ★' : sortBy === 'bpm' ? 'По BPM' : 'По имени'}
                    </button>

                    <button
                      type="button"
                      onClick={() => chartInputRef.current?.click()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                    >
                      <FileUp className="h-3.5 w-3.5 text-[#51DED1]" />
                      JSON
                    </button>
                    <input
                      ref={chartInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        try {
                          const text = await file.text();
                          const parsed = parseChartJson(JSON.parse(text));
                          onImportChart(parsed, file.name.replace(/\.json$/i, ''));
                          setImportError('');
                        } catch (err) {
                          setImportError(err instanceof Error ? err.message : 'Ошибка импорта JSON');
                        }
                      }}
                    />
                  </div>
                </div>

                {importError && <p className="text-xs text-[#FF718B]">{importError}</p>}

                <div className="max-h-[440px] space-y-2.5 overflow-y-auto pr-1.5">
                  {carouselEntries.map((entry) => {
                    const isSelected = activeEntry?.id === entry.id;
                    const best = bestScores[entry.bestKey];
                    const tierColor = entry.difficulty.tierColor;
                    const isRenaming = entry.savedId && renamingId === entry.savedId;
                    return (
                      <div
                        key={entry.id}
                        className={`group relative flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-all duration-150 ${
                          isSelected
                            ? 'bg-[#16223A] ring-1 ring-inset ring-white/15'
                            : 'border-[#222F4D] bg-[#0C111E] hover:border-[#3A4E7A] hover:bg-[#11192D]'
                        }`}
                        style={
                          isSelected
                            ? {
                                borderColor: tierColor,
                                boxShadow: `0 0 24px -10px ${tierColor}88`,
                              }
                            : undefined
                        }
                      >
                        {isRenaming ? (
                          <div className="flex flex-1 items-center gap-2">
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && entry.savedId) {
                                  onRenameChart(entry.savedId, renameDraft);
                                  setRenamingId(null);
                                } else if (e.key === 'Escape') {
                                  setRenamingId(null);
                                }
                              }}
                              className="flex-1 rounded-lg border border-[#51DED1] bg-[#0B101E] px-2.5 py-1 text-xs font-bold text-[#EBF1FD] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                if (entry.savedId) onRenameChart(entry.savedId, renameDraft);
                                setRenamingId(null);
                              }}
                              aria-label="Подтвердить переименование"
                              className="rounded-lg bg-[#51DED1] p-1.5 text-[#080B13]"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              aria-label="Отменить переименование"
                              className="rounded-lg border border-[#2B3B5C] p-1.5 text-[#92A1BD]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCardId(entry.id);
                              if (entry.kind === 'demo') {
                                setSelectedLanes(entry.chart.lanes);
                              }
                            }}
                            onDoubleClick={() => launchEntry(entry)}
                            className="flex flex-1 items-center gap-3.5 text-left"
                          >
                            <div
                              className="flex h-11 w-14 shrink-0 flex-col items-center justify-center rounded-lg font-mono-tabular"
                              style={{
                                backgroundColor: `${tierColor}20`,
                                border: `1px solid ${tierColor}66`,
                              }}
                            >
                              <span className="text-xs font-extrabold" style={{ color: tierColor }}>
                                ★ {entry.difficulty.stars.toFixed(1)}
                              </span>
                              <span className="text-[10px] font-semibold text-[#CBD5E1]">
                                {entry.chart.lanes}K
                              </span>
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-bold text-[#EBF1FD]">
                                  {entry.title}
                                </span>
                                {!entry.matchesTrack && (
                                  <span className="text-[11px] text-[#7E8EAC]">
                                    · {entry.chart.track.name}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono-tabular text-xs text-[#8E9EBA]">
                                {entry.subtitle} · {entry.difficulty.nps.toFixed(1)} NPS
                              </div>
                            </div>
                          </button>
                        )}

                        <div className="flex items-center gap-1.5">
                          {best && (
                            <span className="font-mono-tabular rounded-md bg-[#182238] px-2 py-1 text-xs font-bold text-[#FFCD6F]">
                              {best.grade} · {best.accuracy.toFixed(0)}%
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => launchEntry(entry)}
                            aria-label={`Играть ${entry.title}`}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#51DED1] px-2.5 text-xs font-bold text-[#080B13] hover:brightness-110"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            Старт
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              openRhythmEditor(entry.chart, entry.title, entry.savedId)
                            }
                            title="Открыть в редакторе таймлайна"
                            aria-label={`Редактировать ${entry.title}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A88DFF] hover:border-[#A88DFF]"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>

                          {entry.kind === 'saved' && entry.savedId && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  onStartLiveMapper(entry.chart.keys, {
                                    initialLane: entry.chart.lanes > 1 ? 0 : null,
                                    existingChart: entry.chart,
                                    title: entry.title,
                                  })
                                }
                                title="Дописать или перезаписать кнопки в Live"
                                aria-label={`Дописать по кнопкам ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#FFCD6F] hover:border-[#FFCD6F]/60"
                              >
                                <Mic className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingId(entry.savedId!);
                                  setRenameDraft(entry.title);
                                }}
                                title="Переименовать"
                                aria-label={`Переименовать ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#EBF1FD]"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDuplicateChart(entry.savedId!)}
                                title="Дублировать карту"
                                aria-label={`Дублировать ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#51DED1]"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => downloadChartJson(entry.chart, entry.title)}
                                title="Скачать JSON"
                                aria-label={`Экспортировать ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#EBF1FD]"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteChart(entry.savedId!)}
                                title="Удалить"
                                aria-label={`Удалить ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#FF718B]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Mapping & Creation Quick Strip */}
              <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[#92A1BD]">
                    Инструменты создания и усреднения карт
                  </h2>
                  <div className="flex items-center gap-1 rounded-lg bg-[#0C111E] p-1">
                    {[1, 2, 4, 6, 8].map((count) => (
                      <button
                        key={count}
                        type="button"
                        onClick={() => setSelectedLanes(count)}
                        className={`rounded-md px-2.5 py-1 font-mono-tabular text-xs font-semibold ${
                          selectedLanes === count ? 'bg-[#51DED1] text-[#080B13]' : 'text-[#92A1BD]'
                        }`}
                      >
                        {count}K
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <button
                    type="button"
                    onClick={() => setSection('consensus')}
                    className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-3.5 text-left transition-colors hover:border-[#A88DFF]"
                  >
                    <Sparkles className="h-4 w-4 text-[#A88DFF]" />
                    <div className="mt-2.5">
                      <div className="text-sm font-bold text-[#EBF1FD]">Auto-Chart и Консенсус</div>
                      <div className="text-[11px] text-[#92A1BD]">
                        Усреднение нескольких разметок + Beat-Snap
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onStartLiveMapper(DEFAULT_LAYOUTS[selectedLanes] ?? DEFAULT_LAYOUTS[4], {
                        initialLane: 0,
                      })
                    }
                    className="flex flex-col justify-between rounded-xl border border-[#FFCD6F]/50 bg-[#151A2B] p-3.5 text-left transition-colors hover:border-[#FFCD6F]"
                  >
                    <Mic className="h-4 w-4 text-[#FFCD6F]" />
                    <div className="mt-2.5">
                      <div className="text-sm font-bold text-[#EBF1FD]">
                        По кнопкам ({selectedLanes}K проходами)
                      </div>
                      <div className="text-[11px] text-[#CBD5E1]">
                        1-й проход — кнопка 1, 2-й — кнопка 2 и т.д.
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onStartLiveMapper(DEFAULT_LAYOUTS[selectedLanes] ?? DEFAULT_LAYOUTS[4], {
                        initialLane: null,
                      })
                    }
                    className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-3.5 text-left transition-colors hover:border-[#51DED1]"
                  >
                    <Mic className="h-4 w-4 text-[#51DED1]" />
                    <div className="mt-2.5">
                      <div className="text-sm font-bold text-[#EBF1FD]">Live: Все сразу ({selectedLanes}K)</div>
                      <div className="text-[11px] text-[#92A1BD]">
                        Одновременная запись всех дорожек
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setCustomKeyError('');
                      setCustomRecordingKeys([]);
                    }}
                    className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-3.5 text-left transition-colors hover:border-[#69B2FF]"
                  >
                    <Activity className="h-4 w-4 text-[#69B2FF]" />
                    <div className="mt-2.5">
                      <div className="text-sm font-bold text-[#EBF1FD]">Своя раскладка</div>
                      <div className="text-[11px] text-[#92A1BD]">
                        Назначить 1–8 собственных клавиш
                      </div>
                    </div>
                  </button>
                </div>

                {customRecordingKeys !== null && (
                  <div className="rounded-xl border border-[#69B2FF] bg-[#0C111E] p-4 space-y-3">
                    <div className="text-xs font-semibold text-[#69B2FF]">
                      Нажимайте от 1 до 8 клавиш слева направо · Enter — начать · Backspace — удалить · Esc — отмена
                    </div>
                    <div className="font-mono-tabular text-lg font-bold text-[#EBF1FD]">
                      {customRecordingKeys.length > 0
                        ? customRecordingKeys.map(keyLabel).join(' · ')
                        : 'Ожидание клавиш…'}
                    </div>
                    {customKeyError && <div className="text-xs text-[#FF718B]">{customKeyError}</div>}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            validateKeys(customRecordingKeys);
                            setCustomKeyError('');
                            const chosen = [...customRecordingKeys];
                            setCustomRecordingKeys(null);
                            onStartLiveMapper(chosen, { initialLane: chosen.length > 1 ? 0 : null });
                          } catch (err) {
                            setCustomKeyError(err instanceof Error ? err.message : 'Неверные клавиши');
                          }
                        }}
                        className="rounded-lg bg-[#51DED1] px-3 py-1.5 text-xs font-bold text-[#080B13]"
                      >
                        Записать по кнопкам
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            validateKeys(customRecordingKeys);
                            setCustomKeyError('');
                            const chosen = [...customRecordingKeys];
                            setCustomRecordingKeys(null);
                            onStartLiveMapper(chosen, { initialLane: null });
                          } catch (err) {
                            setCustomKeyError(err instanceof Error ? err.message : 'Неверные клавиши');
                          }
                        }}
                        className="rounded-lg border border-[#2B3B5C] bg-[#131B2E] px-3 py-1.5 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                      >
                        Все сразу
                      </button>
                      {customRecordingKeys.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCustomRecordingKeys((prev) => (prev ? prev.slice(0, -1) : null))}
                          className="rounded-lg border border-[#2B3B5C] bg-[#131B2E] px-3 py-1.5 text-xs font-medium text-[#CBD5E1]"
                        >
                          Стереть последнюю
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setCustomRecordingKeys(null);
                          setCustomKeyError('');
                        }}
                        className="rounded-lg border border-transparent px-3 py-1.5 text-xs font-medium text-[#92A1BD] hover:text-[#EBF1FD]"
                      >
                        Отмена
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
