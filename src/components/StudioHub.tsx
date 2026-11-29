import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Download,
  FileUp,
  Gauge,
  Mic,
  Music,
  Play,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { BUILTIN_TRACKS, WebAudioTransport, type LoadedAudioTrack } from '../game/audioEngine';
import { DEFAULT_LAYOUTS, eventToKeyName, keyLabel, parseChartJson, validateKeys } from '../game/chart';
import { downloadChartJson, type BestScoreRecord, type SavedChartRecord } from '../game/storage';
import type { Chart, GameConfig, TrackSpec } from '../game/types';
import { TempuraEmblem } from './TempuraEmblem';

interface StudioHubProps {
  activeTrack: LoadedAudioTrack;
  savedCharts: SavedChartRecord[];
  bestScores: Record<string, BestScoreRecord>;
  config: GameConfig;
  onSelectBuiltinTrack: (spec: TrackSpec) => void;
  onUploadAudio: (file: File) => void;
  onPlayDemo: (lanes: number) => void;
  onPlaySavedChart: (chart: Chart, title: string, bestKey: string) => void;
  onStartLiveMapper: (keys: string[]) => void;
  onOpenBeatSnap: () => void;
  onOpenCalibration: () => void;
  onImportChart: (chart: Chart, name: string) => void;
  onDeleteChart: (id: string) => void;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onBackToTitle: () => void;
  uploadError?: string;
}

export function StudioHub({
  activeTrack,
  savedCharts,
  bestScores,
  config,
  onSelectBuiltinTrack,
  onUploadAudio,
  onPlayDemo,
  onPlaySavedChart,
  onStartLiveMapper,
  onOpenBeatSnap,
  onOpenCalibration,
  onImportChart,
  onDeleteChart,
  onUpdateConfig,
  onBackToTitle,
  uploadError,
}: StudioHubProps) {
  const [selectedLanes, setSelectedLanes] = useState<number>(4);
  const [customRecordingKeys, setCustomRecordingKeys] = useState<string[] | null>(null);
  const [customKeyError, setCustomKeyError] = useState('');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [importError, setImportError] = useState('');

  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const chartInputRef = useRef<HTMLInputElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewTransportRef = useRef<WebAudioTransport | null>(null);

  // Stop audio preview on track change or unmount
  useEffect(() => {
    previewTransportRef.current?.dispose();
    previewTransportRef.current = null;
    setPreviewPlaying(false);
    return () => {
      previewTransportRef.current?.dispose();
    };
  }, [activeTrack]);

  // Render track Rhythm Radar waveform preview
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0A0E19';
    ctx.fillRect(0, 0, w, h);

    const { rms, peaks } = activeTrack.radar;
    const midY = h / 2;
    for (let x = 0; x < w; x++) {
      const idx = Math.min(rms.length - 1, Math.floor((x / w) * rms.length));
      const amp = rms[idx] * (h * 0.42);
      ctx.strokeStyle = '#51DED1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, midY - amp);
      ctx.lineTo(x, midY + amp);
      ctx.stroke();

      if (peaks[idx] > 0.28) {
        ctx.strokeStyle = 'rgba(255, 205, 111, 0.42)';
        ctx.beginPath();
        ctx.moveTo(x, 6);
        ctx.lineTo(x, h - 6);
        ctx.stroke();
      }
    }
  }, [activeTrack]);

  // Custom key layout binder listener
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
      previewTransportRef.current?.pause();
      setPreviewPlaying(false);
    } else {
      if (!previewTransportRef.current) {
        previewTransportRef.current = new WebAudioTransport(
          activeTrack.buffer,
          activeTrack.spec.duration,
          config.volume,
          config.muted
        );
      }
      previewTransportRef.current.play();
      setPreviewPlaying(true);
    }
  };

  const trackCharts = savedCharts.filter((c) => c.chart.track.id === activeTrack.spec.id);
  const demoBestKey = `demo_${activeTrack.spec.id}_${selectedLanes}K`;
  const demoBest = bestScores[demoBestKey];

  return (
    <div className="min-h-dvh w-full bg-[#0B0F1A] px-6 py-6 md:px-12 md:py-8">
      <div className="mx-auto max-w-6xl space-y-8">
        {/* Compact Studio Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2A45] pb-5">
          <div className="flex items-center gap-3.5">
            <button
              type="button"
              onClick={onBackToTitle}
              aria-label="На экран приветствия"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#131B2E] text-[#EBF1FD] hover:border-[#51DED1]/60"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <TempuraEmblem size={38} />
            <div>
              <h1 className="font-display text-xl font-bold text-[#EBF1FD]">
                Tempura · Студия ритма
              </h1>
              <p className="text-xs text-[#92A1BD]">
                Выбор трека · Плейтест · Live-разметка · Beat-Snap · Калибровка
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onUpdateConfig({ muted: !config.muted })}
              aria-label={config.muted ? 'Включить звук' : 'Выключить звук'}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-3.5 text-xs font-medium text-[#EBF1FD] hover:border-[#51DED1]/60"
            >
              {config.muted ? (
                <VolumeX className="h-4 w-4 text-[#FF718B]" />
              ) : (
                <Volume2 className="h-4 w-4 text-[#51DED1]" />
              )}
              {config.muted ? 'Без звука' : `${Math.round(config.volume * 100)}%`}
            </button>
            <button
              type="button"
              onClick={onOpenCalibration}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 text-xs font-semibold text-[#EBF1FD] hover:border-[#A88DFF]/70"
            >
              <Gauge className="h-4 w-4 text-[#A88DFF]" />
              Калибровка ({config.audioOffsetMs >= 0 ? '+' : ''}
              {config.audioOffsetMs.toFixed(0)}ms)
            </button>
          </div>
        </div>

        <div className="grid gap-8 lg:grid-cols-12">
          {/* Left Column: Audio Track & Settings */}
          <div className="space-y-6 lg:col-span-5">
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-[#EBF1FD]">
                  01. Аудиоисточник
                </h2>
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-1.5 text-xs font-semibold text-[#FFCD6F] hover:border-[#FFCD6F]/60 whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Загрузить MP3/WAV
                </button>
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUploadAudio(file);
                    e.target.value = '';
                  }}
                />
              </div>

              {uploadError && <p className="text-xs text-[#FF718B]">{uploadError}</p>}

              <div className="space-y-2">
                {BUILTIN_TRACKS.map((spec) => {
                  const selected = activeTrack.spec.id === spec.id;
                  return (
                    <button
                      key={spec.id}
                      type="button"
                      onClick={() => onSelectBuiltinTrack(spec)}
                      className={`flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-colors ${
                        selected
                          ? 'border-[#51DED1] bg-[#16233A]'
                          : 'border-[#23304C] bg-[#0C111E] hover:border-[#394D78]'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <Music
                          className={`h-4 w-4 ${selected ? 'text-[#51DED1]' : 'text-[#7E8EAC]'}`}
                        />
                        <div>
                          <div className="text-sm font-semibold text-[#EBF1FD]">{spec.name}</div>
                          <div className="font-mono-tabular text-xs text-[#8E9EBA]">
                            {spec.duration.toFixed(0)}s · {spec.bpm} BPM · Синтетический
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <span className="font-mono-tabular text-xs font-semibold text-[#51DED1]">
                          Активен
                        </span>
                      )}
                    </button>
                  );
                })}

                {activeTrack.spec.kind === 'file' && (
                  <div className="flex items-center justify-between rounded-xl border border-[#FFCD6F] bg-[#1C2133] px-4 py-3">
                    <div>
                      <div className="text-sm font-semibold text-[#EBF1FD]">
                        {activeTrack.spec.name}
                      </div>
                      <div className="font-mono-tabular text-xs text-[#CBD5E1]">
                        {activeTrack.spec.duration.toFixed(1)}s · {activeTrack.spec.bpm} BPM · Пользовательский файл
                      </div>
                    </div>
                    <span className="font-mono-tabular text-xs font-semibold text-[#FFCD6F]">
                      Активен
                    </span>
                  </div>
                )}
              </div>

              {/* Waveform Preview + Listen */}
              <div className="space-y-2 pt-1">
                <div className="overflow-hidden rounded-xl border border-[#23304C]">
                  <canvas ref={waveCanvasRef} width={440} height={74} className="h-[74px] w-full" />
                </div>
                <div className="flex items-center justify-between text-xs text-[#92A1BD]">
                  <span className="font-mono-tabular">
                    Атак: {activeTrack.grid.onsets.length} · Темп:{' '}
                    {activeTrack.grid.tempoBpm ?? activeTrack.spec.bpm} BPM
                  </span>
                  <button
                    type="button"
                    onClick={togglePreview}
                    className="inline-flex items-center gap-1.5 font-semibold text-[#51DED1] hover:underline"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {previewPlaying ? 'Остановить' : 'Прослушать'}
                  </button>
                </div>
              </div>
            </section>

            {/* Playback & Sync Preferences */}
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-bold text-[#EBF1FD]">
                  02. Управление и синхронизация
                </h2>
                <Sliders className="h-4 w-4 text-[#92A1BD]" />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <div className="mb-1.5 text-xs text-[#92A1BD]">Вид игры</div>
                  <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ visualMode: '3d' })}
                      className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        config.visualMode === '3d'
                          ? 'bg-[#1D2A45] text-[#51DED1]'
                          : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                      }`}
                    >
                      3D Трасса (Бегун)
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ visualMode: 'classic_2d' })}
                      className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        config.visualMode === 'classic_2d'
                          ? 'bg-[#1D2A45] text-[#69B2FF]'
                          : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                      }`}
                    >
                      Классика 2D (Дорожки)
                    </button>
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <div className="mb-1.5 text-xs text-[#92A1BD]">Режим нажатий</div>
                  <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ inputMode: 'any_key' })}
                      className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        config.inputMode === 'any_key'
                          ? 'bg-[#1D2A45] text-[#51DED1]'
                          : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                      }`}
                    >
                      Любая клавиша
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ inputMode: 'strict_lanes' })}
                      className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                        config.inputMode === 'strict_lanes'
                          ? 'bg-[#1D2A45] text-[#51DED1]'
                          : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                      }`}
                    >
                      По линиям
                    </button>
                  </div>
                </div>

                {config.visualMode === '3d' ? (
                  <div className="sm:col-span-2">
                    <div className="mb-1.5 text-xs text-[#92A1BD]">Камера 3D-трассы</div>
                    <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ cameraMode: 'chase' })}
                        className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                          config.cameraMode === 'chase'
                            ? 'bg-[#1D2A45] text-[#A88DFF]'
                            : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Погоня
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ cameraMode: 'cinematic' })}
                        className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                          config.cameraMode === 'cinematic'
                            ? 'bg-[#1D2A45] text-[#A88DFF]'
                            : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Панорама
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="sm:col-span-2">
                    <div className="mb-1.5 text-xs text-[#92A1BD]">Ориентация 2D-дорожек</div>
                    <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ orientation: 'vertical' })}
                        className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                          config.orientation === 'vertical'
                            ? 'bg-[#1D2A45] text-[#69B2FF]'
                            : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Вертикально
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateConfig({ orientation: 'horizontal' })}
                        className={`flex-1 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                          config.orientation === 'horizontal'
                            ? 'bg-[#1D2A45] text-[#69B2FF]'
                            : 'text-[#8E9EBA] hover:text-[#CBD5E1]'
                        }`}
                      >
                        Горизонтально
                      </button>
                    </div>
                  </div>
                )}

                <div className="sm:col-span-2">
                  <div className="mb-1.5 flex justify-between text-xs text-[#92A1BD]">
                    <span>Скорость / горизонт нот (scroll)</span>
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
                    className="mt-1 w-full accent-[#51DED1]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1E2A45] pt-3 text-xs">
                <label className="flex items-center gap-2 text-[#CBD5E1]">
                  <input
                    type="checkbox"
                    checked={config.hitSoundEnabled}
                    onChange={(e) => onUpdateConfig({ hitSoundEnabled: e.target.checked })}
                    className="accent-[#51DED1]"
                  />
                  Звук нажатия (hit-sound)
                </label>

                <span className="font-mono-tabular text-[#8E9EBA]">
                  Audio {config.audioOffsetMs >= 0 ? '+' : ''}
                  {config.audioOffsetMs.toFixed(0)}ms · Visual {config.visualOffsetMs >= 0 ? '+' : ''}
                  {config.visualOffsetMs.toFixed(0)}ms
                </span>
              </div>
            </section>
          </div>

          {/* Right Column: Modes & Charts */}
          <div className="space-y-6 lg:col-span-7">
            {/* Primary Action Grid */}
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#EBF1FD]">
                    03. Режимы игры и разметки
                  </h2>
                  <p className="text-xs text-[#92A1BD]">
                    {config.inputMode === 'any_key'
                      ? 'Свободный ритм: любая клавиша в такт Ударным и Мелодии'
                      : `По линиям ${selectedLanes}K (${(DEFAULT_LAYOUTS[selectedLanes] ?? []).map(keyLabel).join(' ')})`}
                  </p>
                </div>

                <div className="flex items-center gap-1 rounded-xl bg-[#0C111E] p-1">
                  {[1, 2, 4, 6, 8].map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setSelectedLanes(count)}
                      className={`rounded-lg px-3 py-1.5 font-mono-tabular text-xs font-semibold transition-colors ${
                        selectedLanes === count
                          ? 'bg-[#51DED1] text-[#080B13]'
                          : 'text-[#92A1BD] hover:text-[#EBF1FD]'
                      }`}
                    >
                      {count}K
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                {/* Playtest Demo */}
                <button
                  type="button"
                  data-start="true"
                  onClick={() => onPlayDemo(selectedLanes)}
                  className="group flex flex-col justify-between rounded-xl border border-[#51DED1]/50 bg-[#132238] p-4 text-left transition-transform hover:scale-[1.01]"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#51DED1] text-[#080B13]">
                      <Play className="h-4 w-4 fill-current" />
                    </span>
                    {demoBest && (
                      <span className="font-mono-tabular text-xs font-semibold text-[#FFCD6F]">
                        {demoBest.grade} · {demoBest.accuracy.toFixed(1)}%
                      </span>
                    )}
                  </div>
                  <div className="mt-4">
                    <div className="font-display text-base font-bold text-[#EBF1FD]">
                      {config.visualMode === '3d'
                        ? `Запустить 3D-забег (${selectedLanes}K)`
                        : `Запустить Классику 2D (${selectedLanes}K)`}
                    </div>
                    <div className="mt-0.5 text-xs text-[#A7B5D1]">
                      {config.visualMode === '3d'
                        ? 'Нелинейная 3D-трасса под два инструмента (Ударные + Мелодия) и удержания'
                        : 'Классические 2D-дорожки пианино с поддержкой обоих ритмов и удержаний'}
                    </div>
                  </div>
                </button>

                {/* Beat-Snap & Auto-Chart */}
                <button
                  type="button"
                  onClick={onOpenBeatSnap}
                  className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-4 text-left transition-colors hover:border-[#A88DFF]"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#A88DFF]/20 text-[#A88DFF]">
                      <Sparkles className="h-4 w-4" />
                    </span>
                    <span className="font-mono-tabular text-xs text-[#A88DFF]">
                      {activeTrack.grid.onsets.length} атак
                    </span>
                  </div>
                  <div className="mt-4">
                    <div className="font-display text-base font-bold text-[#EBF1FD]">
                      Auto-Chart и Beat-Snap
                    </div>
                    <div className="mt-0.5 text-xs text-[#92A1BD]">
                      Генерация 1–8K по спектру и выравнивание нот к атакам
                    </div>
                  </div>
                </button>

                {/* Live Mapper */}
                <button
                  type="button"
                  onClick={() =>
                    onStartLiveMapper(DEFAULT_LAYOUTS[selectedLanes] ?? DEFAULT_LAYOUTS[4])
                  }
                  className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-4 text-left transition-colors hover:border-[#FFCD6F]"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#FFCD6F]/20 text-[#FFCD6F]">
                      <Mic className="h-4 w-4" />
                    </span>
                    <span className="font-mono-tabular text-xs text-[#92A1BD]">Rhythm Radar</span>
                  </div>
                  <div className="mt-4">
                    <div className="font-display text-base font-bold text-[#EBF1FD]">
                      Live-разметка ({selectedLanes}K)
                    </div>
                    <div className="mt-0.5 text-xs text-[#92A1BD]">
                      Запись карты в реальном времени с откатом на 5с (F2)
                    </div>
                  </div>
                </button>

                {/* Custom Key Mapper */}
                <button
                  type="button"
                  onClick={() => {
                    setCustomKeyError('');
                    setCustomRecordingKeys([]);
                  }}
                  className="flex flex-col justify-between rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-4 text-left transition-colors hover:border-[#69B2FF]"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#69B2FF]/20 text-[#69B2FF]">
                      <Activity className="h-4 w-4" />
                    </span>
                    <span className="font-mono-tabular text-xs text-[#92A1BD]">1–8 клавиш</span>
                  </div>
                  <div className="mt-4">
                    <div className="font-display text-base font-bold text-[#EBF1FD]">
                      Своя раскладка для записи
                    </div>
                    <div className="mt-0.5 text-xs text-[#92A1BD]">
                      Назначьте собственные клавиши слева направо
                    </div>
                  </div>
                </button>
              </div>

              {customRecordingKeys !== null && (
                <div className="rounded-xl border border-[#69B2FF] bg-[#0C111E] p-4 space-y-2">
                  <div className="text-xs font-semibold text-[#69B2FF]">
                    Нажимайте от 1 до 8 клавиш слева направо · Enter — начать · Backspace — удалить · Esc — отмена
                  </div>
                  <div className="font-mono-tabular text-lg font-bold text-[#EBF1FD]">
                    {customRecordingKeys.length > 0
                      ? customRecordingKeys.map(keyLabel).join(' · ')
                      : 'Ожидание клавиш…'}
                  </div>
                  {customKeyError && <div className="text-xs text-[#FF718B]">{customKeyError}</div>}
                </div>
              )}
            </section>

            {/* Saved Charts Library */}
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#EBF1FD]">
                    04. Сохранённые карты ({trackCharts.length} для трека · всего {savedCharts.length})
                  </h2>
                  <p className="text-xs text-[#92A1BD]">
                    Совместимо с форматом schema_version=1 из gruferok/tempura
                  </p>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => chartInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-1.5 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                  >
                    <FileUp className="h-3.5 w-3.5 text-[#51DED1]" />
                    Импорт JSON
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

              {savedCharts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#24314E] py-6 text-center text-xs text-[#7E8EAC]">
                  Пока нет сохранённых пользовательских карт. Создайте карту через Live-разметку или Auto-Chart.
                </div>
              ) : (
                <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {savedCharts.map((rec) => {
                    const best = bestScores[rec.id];
                    const matchesTrack = rec.chart.track.id === activeTrack.spec.id;
                    return (
                      <div
                        key={rec.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#222F4D] bg-[#0C111E] px-4 py-3"
                      >
                        <div>
                          <div className="flex items-center gap-2 text-sm font-semibold text-[#EBF1FD]">
                            {rec.name}
                            {!matchesTrack && (
                              <span className="text-xs font-normal text-[#7E8EAC]">
                                · {rec.chart.track.name}
                              </span>
                            )}
                          </div>
                          <div className="font-mono-tabular text-xs text-[#8E9EBA]">
                            {rec.chart.lanes}K · {rec.chart.notes.length} нот ·{' '}
                            {rec.chart.keys.map(keyLabel).join(' ')}
                            {best ? ` · Лучшее: ${best.grade} (${best.accuracy.toFixed(1)}%)` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onPlaySavedChart(rec.chart, rec.name, rec.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#51DED1] px-3 py-1.5 text-xs font-bold text-[#080B13]"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            Играть
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadChartJson(rec.chart, rec.name)}
                            aria-label={`Экспортировать ${rec.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#EBF1FD]"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteChart(rec.id)}
                            aria-label={`Удалить ${rec.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#FF718B]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
