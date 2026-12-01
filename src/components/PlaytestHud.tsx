import type { RefObject } from 'react';
import {
  Box,
  Camera,
  ChevronRight,
  Gauge,
  HelpCircle,
  Keyboard,
  Layers,
  Minus,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { LANE_COLORS, keyLabel } from '../game/chart';
import type { Chart, GameConfig, JudgmentLabel } from '../game/types';
import { FullscreenButton } from './FullscreenButton';

export interface PlaytestHudSnapshot {
  score: number;
  accuracy: number;
  combo: number;
  maxCombo: number;
  lastLabel: JudgmentLabel;
  lastTimingText: string;
  lastKey: number;
  recordedCount: number;
  rewindCount: number;
  punchActive: boolean;
  punchCount: number;
}

interface PlaytestHudProps {
  mode: 'play' | 'record';
  chart: Chart;
  chartTitle: string;
  durationSec: number;
  config: GameConfig;
  hud: PlaytestHudSnapshot;
  paused: boolean;
  showRadar: boolean;
  activeRecordLane: number | null;
  laneCounts: number[];
  toast: string;
  radarCanvasRef: RefObject<HTMLCanvasElement | null>;
  progressBarRef: RefObject<HTMLDivElement | null>;
  timeTextRef: RefObject<HTMLSpanElement | null>;
  fpsTextRef: RefObject<HTMLSpanElement | null>;
  msTextRef: RefObject<HTMLSpanElement | null>;
  perfDotRef: RefObject<HTMLSpanElement | null>;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onShowToast: (msg: string) => void;
  onTogglePause: () => void;
  onOpenHelp: () => void;
  onSeekToFraction: (fraction: number) => void;
  onSwitchRecordLane: (lane: number | null) => void;
  onSeekPassToStart: (lane?: number | null) => void;
  onClearActiveLane: () => void;
  onRewind5s: () => void;
  onUndoLast: () => void;
  onSaveRecording: () => void;
  onTogglePunchIn: () => void;
}

const SPEED_RATES = [0.75, 1.0, 1.25] as const;

export function PlaytestHud({
  mode,
  chart,
  chartTitle,
  durationSec,
  config,
  hud,
  showRadar,
  activeRecordLane,
  laneCounts,
  toast,
  radarCanvasRef,
  progressBarRef,
  timeTextRef,
  fpsTextRef,
  msTextRef,
  perfDotRef,
  onUpdateConfig,
  onShowToast,
  onTogglePause,
  onOpenHelp,
  onSeekToFraction,
  onSwitchRecordLane,
  onSeekPassToStart,
  onClearActiveLane,
  onRewind5s,
  onUndoLast,
  onSaveRecording,
  onTogglePunchIn,
}: PlaytestHudProps) {
  const playbackRate = config.playbackRate ?? 1.0;

  const judgmentColor =
    hud.lastLabel === 'Perfect'
      ? '#51DED1'
      : hud.lastLabel === 'Great'
        ? '#69B2FF'
        : hud.lastLabel === 'Good'
          ? '#FFCD6F'
          : hud.lastLabel === 'Miss'
            ? '#FF718B'
            : '#92A1BD';

  const cycleRate = () => {
    const idx = SPEED_RATES.findIndex((r) => Math.abs(r - playbackRate) < 0.05);
    const nextRate = SPEED_RATES[(idx + 1) % SPEED_RATES.length];
    onUpdateConfig({ playbackRate: nextRate });
    onShowToast(`Темп: ${nextRate.toFixed(2).replace(/\.00$/, '.0')}x`);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-3 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        {/* Top-Left Cluster */}
        <div className="space-y-2">
          <div className="rounded-xl border border-[#24314E] bg-[#0D1324]/92 px-3.5 py-2.5 shadow-lg sm:px-4 sm:py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#92A1BD]">
              <span className="max-w-[180px] truncate sm:max-w-[260px]">{chartTitle}</span>
              <span className="text-[#4B5E82]">·</span>
              <span className="text-[#51DED1]">Ударные</span>
              <span className="text-[#4B5E82]">+</span>
              <span className="text-[#A88DFF]">Мелодия</span>
              {Math.abs(playbackRate - 1.0) > 0.02 && (
                <span className="rounded bg-[#FFCD6F]/20 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-[#FFCD6F]">
                  {playbackRate}x
                </span>
              )}
            </div>

            {mode === 'play' ? (
              <div className="mt-1 flex items-baseline gap-4 sm:gap-5">
                <div>
                  <span
                    data-testid="hud-score"
                    className="font-mono-tabular text-xl font-bold text-[#EBF1FD] sm:text-2xl"
                  >
                    {hud.score.toLocaleString('ru-RU')}
                  </span>
                </div>
                <div className="font-mono-tabular text-sm font-semibold text-[#51DED1]">
                  <span data-testid="hud-accuracy">{hud.accuracy.toFixed(1)}%</span>
                </div>
                <div className="font-mono-tabular text-sm font-bold text-[#FFCD6F]">
                  <span data-testid="hud-combo">{hud.combo}x</span>
                </div>
              </div>
            ) : (
              <div className="mt-1 space-y-2">
                <div className="flex items-baseline gap-3 sm:gap-4">
                  <span className="font-mono-tabular text-base font-bold text-[#FF718B] sm:text-lg">
                    REC
                  </span>
                  <span className="font-mono-tabular text-lg font-bold text-[#51DED1] sm:text-xl">
                    {hud.recordedCount} нот
                  </span>
                  <span className="font-mono-tabular text-xs text-[#92A1BD]">
                    Откатов: {hud.rewindCount}
                  </span>
                </div>

                {/* Multi-pass per-button selector */}
                <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onSwitchRecordLane(null);
                    }}
                    className={`rounded-lg border px-2 py-1 font-mono-tabular text-[11px] font-bold transition-colors ${
                      activeRecordLane === null
                        ? 'border-[#51DED1] bg-[#51DED1]/20 text-[#51DED1]'
                        : 'border-[#2B3B5C] bg-[#0B101E] text-[#92A1BD] hover:text-[#EBF1FD]'
                    }`}
                  >
                    Все
                  </button>
                  {chart.keys.map((k, laneIdx) => {
                    const active = activeRecordLane === laneIdx;
                    const color = LANE_COLORS[laneIdx % LANE_COLORS.length];
                    const count = laneCounts[laneIdx] ?? 0;
                    return (
                      <button
                        key={`${k}-${laneIdx}`}
                        type="button"
                        tabIndex={-1}
                        data-testid={`record-lane-btn-${laneIdx}`}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          onSwitchRecordLane(laneIdx);
                        }}
                        className="rounded-lg border px-2 py-1 font-mono-tabular text-[11px] font-bold transition-all"
                        style={{
                          borderColor: active ? color : '#2B3B5C',
                          backgroundColor: active ? `${color}28` : '#0B101E',
                          color: active ? color : '#CBD5E1',
                        }}
                      >
                        {laneIdx + 1}·{keyLabel(k)} ({count})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {mode === 'record' && showRadar && config.visualMode === '3d' && (
            <div className="overflow-hidden rounded-xl border border-[#24314E] bg-[#090F1E]/95 p-1.5 shadow-md">
              <canvas
                ref={radarCanvasRef}
                width={300}
                height={52}
                className="block h-[52px] w-[260px] sm:w-[300px]"
              />
            </div>
          )}
        </div>

        {/* Top-Center Judgment Callout */}
        <div className="hidden flex-1 flex-col items-center justify-center px-2 pt-1 md:flex">
          {toast && (
            <div className="mb-1 rounded-lg border border-[#51DED1]/40 bg-[#0D1324]/95 px-3 py-1 text-xs font-semibold text-[#51DED1]">
              {toast}
            </div>
          )}
          {mode === 'play' && (
            <div key={hud.lastKey} className="animate-judgment-pop text-center">
              <div
                className="font-display text-2xl font-extrabold tracking-wide drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
                style={{ color: judgmentColor }}
              >
                {hud.lastLabel === 'Ready'
                  ? ''
                  : hud.lastLabel === 'Empty'
                    ? 'ПУСТО'
                    : hud.lastLabel.toUpperCase()}
              </div>
              {hud.lastLabel !== 'Ready' && (
                <div className="font-mono-tabular text-xs font-medium text-[#CBD5E1] drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
                  {hud.lastTimingText}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Top-Right Utility Controls */}
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          {mode === 'record' && (
            <>
              {activeRecordLane !== null && (
                <>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onSeekPassToStart();
                    }}
                    title="Перемотать проход в начало 0:00, сохранив все ноты (F5)"
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-3 text-xs font-semibold text-[#CBD5E1] hover:border-[#51DED1]/60"
                  >
                    <Play className="h-3.5 w-3.5 text-[#51DED1]" />
                    С 0:00
                  </button>
                  {chart.lanes > 1 && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        const nextLane = (activeRecordLane + 1) % chart.lanes;
                        onSeekPassToStart(nextLane);
                      }}
                      title="Переключиться на следующую кнопку и начать с 0:00"
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#FFCD6F]/50 bg-[#1B1D2B]/95 px-3 text-xs font-bold text-[#FFCD6F] hover:border-[#FFCD6F]"
                    >
                      Кнопка {((activeRecordLane + 1) % chart.lanes) + 1} (
                      {keyLabel(chart.keys[(activeRecordLane + 1) % chart.lanes])})
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onClearActiveLane();
                    }}
                    title="Удалить только ноты текущей кнопки"
                    aria-label="Очистить текущую кнопку"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 text-[#FF718B] hover:border-[#FF718B]/60"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              )}
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onRewind5s();
                }}
                title="Откатить на 5 сек (F2)"
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-3 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                −5s
              </button>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onUndoLast();
                }}
                title="Отменить последнюю ноту (Backspace)"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 text-[#EBF1FD] hover:border-[#51DED1]/60"
                aria-label="Отменить ноту"
              >
                <Undo2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSaveRecording();
                }}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#51DED1] px-3.5 text-xs font-bold text-[#080B13]"
              >
                <Save className="h-3.5 w-3.5" />
                Сохранить
              </button>
            </>
          )}

          {mode === 'play' && (
            <>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  const nextMode = config.inputMode === 'any_key' ? 'strict_lanes' : 'any_key';
                  onUpdateConfig({ inputMode: nextMode });
                  onShowToast(
                    nextMode === 'any_key'
                      ? 'Свободный ритм: жмите любую кнопку!'
                      : 'Строгий режим по линиям'
                  );
                }}
                title="Переключить режим кнопок (Любая клавиша / По линиям)"
                className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold ${
                  config.inputMode === 'any_key'
                    ? 'border-[#51DED1]/70 bg-[#12263A]/95 text-[#51DED1]'
                    : 'border-[#2B3B5C] bg-[#0D1324]/92 text-[#A7B5D1] hover:text-[#EBF1FD]'
                }`}
              >
                {config.inputMode === 'any_key' ? (
                  <Sparkles className="h-3.5 w-3.5" />
                ) : (
                  <Keyboard className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">
                  {config.inputMode === 'any_key' ? 'Любая клавиша' : 'По линиям'}
                </span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  cycleRate();
                }}
                title="Темп воспроизведения (0.75x / 1.0x / 1.25x)"
                data-testid="play-speed-btn"
                className={`inline-flex h-10 items-center gap-1 rounded-xl border px-2.5 font-mono-tabular text-xs font-bold ${
                  Math.abs(playbackRate - 1.0) > 0.02
                    ? 'border-[#FFCD6F]/70 bg-[#231D15]/95 text-[#FFCD6F]'
                    : 'border-[#2B3B5C] bg-[#0D1324]/92 text-[#CBD5E1] hover:border-[#51DED1]/50'
                }`}
              >
                <Gauge className="h-3.5 w-3.5" />
                {playbackRate.toFixed(2).replace(/\.00$/, '.0')}x
              </button>

              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onTogglePunchIn();
                }}
                title="Punch-In Overdub (R)"
                className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold ${
                  hud.punchActive
                    ? 'border-[#FF718B] bg-[#FF718B]/20 text-[#FF718B]'
                    : 'border-[#2B3B5C] bg-[#0D1324]/92 text-[#A7B5D1] hover:text-[#EBF1FD]'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">
                  {hud.punchActive ? 'Punch-In REC' : 'Overdub [R]'}
                </span>
              </button>
            </>
          )}

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              const nextVis = config.visualMode === '3d' ? 'classic_2d' : '3d';
              onUpdateConfig({ visualMode: nextVis });
              onShowToast(nextVis === '3d' ? 'Вид: 3D Трасса' : 'Вид: Классика 2D');
            }}
            aria-label="Переключить вид 3D или 2D"
            title="Вид игры: 3D Трасса / Классика 2D"
            className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold ${
              config.visualMode === '3d'
                ? 'border-[#A88DFF]/70 bg-[#1B1938]/95 text-[#A88DFF]'
                : 'border-[#69B2FF]/70 bg-[#12223A]/95 text-[#69B2FF]'
            }`}
          >
            {config.visualMode === '3d' ? (
              <Box className="h-3.5 w-3.5" />
            ) : (
              <Layers className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {config.visualMode === '3d' ? '3D Трасса' : 'Классика 2D'}
            </span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              if (config.visualMode === '3d') {
                const nextCam = config.cameraMode === 'chase' ? 'cinematic' : 'chase';
                onUpdateConfig({ cameraMode: nextCam });
                onShowToast(nextCam === 'cinematic' ? 'Камера 3D: Панорама' : 'Камера 3D: Погоня');
              } else {
                const nextOri = config.orientation === 'vertical' ? 'horizontal' : 'vertical';
                onUpdateConfig({ orientation: nextOri });
                onShowToast(nextOri === 'horizontal' ? 'Дорожки 2D: Горизонтально' : 'Дорожки 2D: Вертикально');
              }
            }}
            aria-label={config.visualMode === '3d' ? 'Переключить 3D камеру' : 'Переключить ориентацию дорожек'}
            title={config.visualMode === '3d' ? '3D Камера (V)' : 'Ориентация 2D (V)'}
            className="hidden h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-3 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/60 md:inline-flex"
          >
            <Camera className="h-3.5 w-3.5 text-[#A88DFF]" />
            {config.visualMode === '3d'
              ? config.cameraMode === 'cinematic'
                ? 'Панорама'
                : 'Погоня'
              : config.orientation === 'horizontal'
                ? 'Гориз. 2D'
                : 'Верт. 2D'}
          </button>

          <div className="hidden h-10 items-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-1 lg:flex">
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onUpdateConfig({
                  scrollSeconds: Math.min(4.0, Math.round((config.scrollSeconds + 0.25) * 100) / 100),
                });
              }}
              aria-label="Медленнее прокрутка"
              title="Медленнее (F3)"
              className="flex h-8 w-7 items-center justify-center text-[#A7B5D1] hover:text-[#EBF1FD]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="font-mono-tabular px-1.5 text-xs text-[#EBF1FD]">
              {config.scrollSeconds.toFixed(2)}s
            </span>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onUpdateConfig({
                  scrollSeconds: Math.max(0.5, Math.round((config.scrollSeconds - 0.25) * 100) / 100),
                });
              }}
              aria-label="Быстрее прокрутка"
              title="Быстрее (F4)"
              className="flex h-8 w-7 items-center justify-center text-[#A7B5D1] hover:text-[#EBF1FD]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-2.5 text-[#EBF1FD]">
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onUpdateConfig({ muted: !config.muted });
              }}
              aria-label={config.muted ? 'Включить звук' : 'Выключить звук'}
              title="Звук (M)"
              className="flex h-7 w-7 items-center justify-center hover:text-[#51DED1]"
            >
              {config.muted || config.volume === 0 ? (
                <VolumeX className="h-4 w-4 text-[#FF718B]" />
              ) : (
                <Volume2 className="h-4 w-4 text-[#51DED1]" />
              )}
            </button>
            <input
              type="range"
              tabIndex={-1}
              min={0}
              max={100}
              step={1}
              value={config.muted ? 0 : Math.round(config.volume * 100)}
              onChange={(e) => {
                const pct = Number(e.target.value);
                onUpdateConfig({ volume: pct / 100, muted: pct === 0 });
              }}
              onMouseUp={(e) => e.currentTarget.blur()}
              aria-label="Громкость игры"
              className="hidden w-16 accent-[#51DED1] sm:block cursor-pointer"
            />
          </div>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenHelp();
            }}
            aria-label="Горячие клавиши"
            title="Горячие клавиши (?)"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 text-[#CBD5E1] hover:border-[#51DED1]/60 hover:text-[#51DED1]"
          >
            <HelpCircle className="h-4 w-4" />
          </button>

          <FullscreenButton compact tabIndex={-1} onNotice={onShowToast} />

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onTogglePause();
            }}
            aria-label="Пауза"
            title="Пауза (P / Esc)"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 text-[#EBF1FD] hover:border-[#51DED1]/60"
          >
            <Pause className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mobile-only toast spacer */}
      <div className="flex flex-col items-center justify-center md:hidden">
        {toast && (
          <div className="rounded-lg border border-[#51DED1]/40 bg-[#0D1324]/95 px-3 py-1.5 text-xs font-semibold text-[#51DED1]">
            {toast}
          </div>
        )}
      </div>

      {/* Bottom Scrubbable Transport Bar + Compact FPS/Latency Meter */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-end justify-between gap-2 font-mono-tabular text-xs text-[#CBD5E1] drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
          <span ref={timeTextRef} className="rounded bg-[#090D18]/85 px-2 py-0.5">
            0.0 / {durationSec.toFixed(1)}s
          </span>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {mode === 'record' && activeRecordLane !== null && (
              <span className="hidden rounded bg-[#090D18]/85 px-2 py-0.5 text-[#FFCD6F] sm:inline">
                Проход: Кнопка {activeRecordLane + 1} ({keyLabel(chart.keys[activeRecordLane])})
              </span>
            )}
            <div
              data-testid="perf-counter"
              aria-label="Счётчик FPS и задержки кадра"
              title="Частота кадров (FPS) и время обработки кадра (ms)"
              className="inline-flex items-center gap-2 rounded-md border border-[#24314E]/80 bg-[#090D18]/90 px-2 py-0.5 text-[11px] leading-tight"
            >
              <span
                ref={perfDotRef}
                className="h-1.5 w-1.5 rounded-full bg-[#51DED1]"
                aria-hidden="true"
              />
              <span ref={fpsTextRef} className="font-bold text-[#51DED1]">
                60 fps
              </span>
              <span className="text-[#4B5E82]" aria-hidden="true">
                ·
              </span>
              <span ref={msTextRef} className="text-[#CBD5E1]">
                1.5 ms
              </span>
            </div>
          </div>
        </div>

        <div
          role="slider"
          aria-label="Позиция трека (клик для перемотки)"
          aria-valuemin={0}
          aria-valuemax={100}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            onSeekToFraction(frac);
          }}
          title="Кликните для перемотки по треку"
          className="pointer-events-auto group relative h-2.5 w-full cursor-pointer overflow-hidden rounded-full bg-[#1C263E] py-0.5 transition-all hover:h-3"
        >
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left rounded-full bg-[#51DED1]"
            style={{ transform: 'scaleX(0)' }}
          />
        </div>
      </div>
    </div>
  );
}
