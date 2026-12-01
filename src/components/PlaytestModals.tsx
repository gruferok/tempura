import { ArrowLeft, Check, ChevronRight, Play, RotateCcw, Save } from 'lucide-react';
import { LANE_COLORS, keyLabel } from '../game/chart';
import type { Chart, GameConfig } from '../game/types';
import { FullscreenButton } from './FullscreenButton';

interface PauseModalProps {
  open: boolean;
  mode: 'play' | 'record';
  chartTitle: string;
  recordedCount: number;
  config: GameConfig;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onResume: () => void;
  onSeekPassToStart: () => void;
  onSaveRecording: () => void;
  onRestart: () => void;
  onExit: () => void;
  onNotice: (msg: string) => void;
}

export function PlaytestPauseModal({
  open,
  mode,
  chartTitle,
  recordedCount,
  config,
  onUpdateConfig,
  onResume,
  onSeekPassToStart,
  onSaveRecording,
  onRestart,
  onExit,
  onNotice,
}: PauseModalProps) {
  if (!open) return null;
  const playbackRate = config.playbackRate ?? 1.0;

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#080B13]/85 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Пауза"
        className="w-full max-w-sm rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-6 text-center shadow-2xl"
      >
        <p className="font-mono-tabular text-xs text-[#FFCD6F] uppercase">Пауза</p>
        <h2 className="font-display mt-1 text-2xl font-bold text-[#EBF1FD]">{chartTitle}</h2>
        <p className="mt-1 text-xs text-[#92A1BD]">Нажмите P или Esc, чтобы продолжить</p>

        <div className="mt-4 space-y-3 rounded-xl border border-[#222F4D] bg-[#0B101E] px-4 py-3 text-left">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs text-[#92A1BD]">
              <span>Громкость музыки</span>
              <span className="font-mono-tabular text-[#51DED1]">
                {config.muted ? 'Без звука' : `${Math.round(config.volume * 100)}%`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={config.muted ? 0 : Math.round(config.volume * 100)}
              onChange={(e) => {
                const pct = Number(e.target.value);
                onUpdateConfig({ volume: pct / 100, muted: pct === 0 });
              }}
              aria-label="Громкость в паузе"
              className="w-full accent-[#51DED1]"
            />
          </div>

          <div className="border-t border-[#1D2842] pt-2.5">
            <div className="mb-1.5 flex items-center justify-between text-xs text-[#92A1BD]">
              <span>Темп воспроизведения</span>
              <span className="font-mono-tabular font-bold text-[#FFCD6F]">{playbackRate}x</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[0.75, 1.0, 1.25].map((rate) => {
                const active = Math.abs(playbackRate - rate) < 0.02;
                return (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => onUpdateConfig({ playbackRate: rate })}
                    className={`rounded-lg py-1.5 font-mono-tabular text-xs font-bold transition-colors ${
                      active
                        ? 'bg-[#51DED1] text-[#080B13]'
                        : 'border border-[#273554] bg-[#131B2E] text-[#CBD5E1] hover:border-[#51DED1]/50'
                    }`}
                  >
                    {rate}x
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onResume}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-5 py-3 text-sm font-bold text-[#080B13]"
          >
            <Play className="h-4 w-4 fill-current" />
            Продолжить
          </button>
          {mode === 'record' && (
            <>
              <button
                type="button"
                onClick={onSeekPassToStart}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
              >
                <Play className="h-4 w-4 text-[#51DED1]" />
                Проход с 0:00 (сохранить ноты)
              </button>
              <button
                type="button"
                onClick={onSaveRecording}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#51DED1]/40 bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#51DED1]"
              >
                <Save className="h-4 w-4" />
                Сохранить карту ({recordedCount} нот)
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onRestart}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#EBF1FD] hover:border-[#FF718B]/50"
          >
            <RotateCcw className="h-4 w-4" />
            {mode === 'record' ? 'Сбросить запись и начать заново' : 'Перезапустить'}
          </button>
          <FullscreenButton showLabel fullWidth onNotice={onNotice} />
          <button
            type="button"
            onClick={onExit}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-transparent px-5 py-3 text-sm font-medium text-[#A7B5D1] hover:text-[#EBF1FD]"
          >
            <ArrowLeft className="h-4 w-4" />
            Выйти в студию
          </button>
        </div>
      </div>
    </div>
  );
}

interface PassFinishedModalProps {
  open: boolean;
  chart: Chart;
  activeRecordLane: number | null;
  laneCounts: number[];
  recordedCount: number;
  onStartLane: (lane: number) => void;
  onRewriteCurrentLane: (lane: number) => void;
  onSaveRecording: () => void;
}

export function PassFinishedModal({
  open,
  chart,
  activeRecordLane,
  laneCounts,
  recordedCount,
  onStartLane,
  onRewriteCurrentLane,
  onSaveRecording,
}: PassFinishedModalProps) {
  if (!open || activeRecordLane === null) return null;
  const nextEmpty = laneCounts.findIndex((c, idx) => idx !== activeRecordLane && c === 0);
  const nextLane = nextEmpty >= 0 ? nextEmpty : (activeRecordLane + 1) % chart.lanes;

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#080B13]/85 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Проход завершён"
        className="w-full max-w-md rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-6 text-center shadow-2xl space-y-4"
      >
        <div>
          <p className="font-mono-tabular text-xs font-bold text-[#FFCD6F] uppercase">
            Проход завершён
          </p>
          <h2 className="font-display mt-1 text-2xl font-bold text-[#EBF1FD]">
            Кнопка {activeRecordLane + 1} ({keyLabel(chart.keys[activeRecordLane])}) записана
          </h2>
          <p className="mt-1 text-xs text-[#92A1BD]">
            Выберите следующую кнопку для нового прохода с 0:00 или сохраните готовую карту
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {chart.keys.map((k, laneIdx) => {
            const count = laneCounts[laneIdx] ?? 0;
            const color = LANE_COLORS[laneIdx % LANE_COLORS.length];
            return (
              <button
                key={`summary-${k}-${laneIdx}`}
                type="button"
                onClick={() => onStartLane(laneIdx)}
                className="rounded-xl border bg-[#0B101E] px-2 py-2 text-center transition-colors hover:bg-[#162038]"
                style={{
                  borderColor: laneIdx === activeRecordLane ? color : '#24314E',
                }}
              >
                <div className="font-mono-tabular text-xs font-bold" style={{ color }}>
                  {laneIdx + 1}·{keyLabel(k)}
                </div>
                <div className="font-mono-tabular text-[11px] text-[#CBD5E1]">{count} нот</div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => onStartLane(nextLane)}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-5 py-3 text-sm font-bold text-[#080B13]"
          >
            <ChevronRight className="h-4 w-4" />
            Записать кнопку {nextLane + 1} ({keyLabel(chart.keys[nextLane])}) с 0:00
          </button>
          <button
            type="button"
            onClick={() => onRewriteCurrentLane(activeRecordLane)}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-2.5 text-sm font-semibold text-[#EBF1FD] hover:border-[#FFCD6F]/60"
          >
            <RotateCcw className="h-4 w-4 text-[#FFCD6F]" />
            Перезаписать кнопку {keyLabel(chart.keys[activeRecordLane])} с 0:00
          </button>
          <button
            type="button"
            onClick={onSaveRecording}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#51DED1]/50 bg-[#131B2E] px-5 py-2.5 text-sm font-bold text-[#51DED1]"
          >
            <Check className="h-4 w-4" />
            Сохранить готовую карту ({recordedCount} нот)
          </button>
        </div>
      </div>
    </div>
  );
}

export function WebGLContextLostModal({
  open,
  onRestart,
}: {
  open: boolean;
  onRestart: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#080B13]/95 p-6 text-center">
      <div className="max-w-sm rounded-2xl border border-[#FF718B]/50 bg-[#10172A] p-6 space-y-3">
        <h2 className="font-display text-lg font-bold text-[#EBF1FD]">
          Потерян 3D-контекст WebGL
        </h2>
        <p className="text-xs text-[#92A1BD]">
          Перезапустите сцену, чтобы восстановить 3D-рендеринг.
        </p>
        <button
          type="button"
          onClick={onRestart}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-2.5 text-xs font-bold text-[#080B13]"
        >
          <RotateCcw className="h-4 w-4" />
          Восстановить сцену
        </button>
      </div>
    </div>
  );
}
