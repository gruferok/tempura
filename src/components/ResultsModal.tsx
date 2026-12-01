import { useEffect } from 'react';
import { Play, RotateCcw, Sliders, Sparkles } from 'lucide-react';
import type { RunSummary } from '../game/types';

interface ResultsModalProps {
  summary: RunSummary;
  onReplay: () => void;
  onOpenStudio: () => void;
  onApplyAutoOffset?: (deltaMs: number) => void;
  autoOffsetApplied: boolean;
}

export function ResultsModal({
  summary,
  onReplay,
  onOpenStudio,
  onApplyAutoOffset,
  autoOffsetApplied,
}: ResultsModalProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onOpenStudio();
        return;
      }
      if (e.key === 'Enter') {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        onReplay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenStudio, onReplay]);

  const { stats, counts } = summary;
  const maxBin = Math.max(1, ...stats.histogram);
  const suggestOffset =
    stats.count >= 16 && stats.meanErrorMs !== null && Math.abs(stats.meanErrorMs) >= 4.0;

  const gradeColor =
    summary.letterGrade === 'S+' || summary.letterGrade === 'S'
      ? '#FFCD6F'
      : summary.letterGrade === 'A'
        ? '#51DED1'
        : summary.letterGrade === 'B'
          ? '#69B2FF'
          : '#A88DFF';

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#080B13]/88 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Результаты прохождения"
        className="w-full max-w-2xl rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-6 shadow-2xl sm:p-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#222F4D] pb-5">
          <div>
            <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">
              {summary.mode === 'karaoke'
                ? 'Караоке завершено · Вокал'
                : `Плейтест завершён · ${summary.lanes}K`}
              {summary.playbackRate && Math.abs(summary.playbackRate - 1) > 0.02
                ? ` · ${summary.playbackRate.toFixed(2)}x`
                : ''}
            </p>
            <h2 className="font-display mt-1 text-2xl font-bold text-[#EBF1FD]">
              {summary.chartName}
            </h2>
            <p className="text-xs text-[#92A1BD]">{summary.trackName}</p>
          </div>

          <div className="flex items-center gap-4">
            {summary.isNewBest && (
              <span className="font-mono-tabular text-xs font-semibold text-[#FFCD6F]">
                НОВЫЙ РЕКОРД
              </span>
            )}
            <div
              className="font-display flex h-16 w-16 items-center justify-center rounded-2xl border border-[#2B3B5C] bg-[#0B0F1A] text-3xl font-extrabold"
              style={{ color: gradeColor }}
            >
              {summary.letterGrade}
            </div>
          </div>
        </div>

        {/* Key Metrics */}
        <div className="mt-5 grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-[#222F4D] bg-[#0B0F1A] p-3.5">
            <div className="text-xs text-[#92A1BD]">Счёт</div>
            <div className="font-mono-tabular mt-1 text-2xl font-bold text-[#EBF1FD]">
              {summary.score.toLocaleString('ru-RU')}
            </div>
          </div>
          <div className="rounded-xl border border-[#222F4D] bg-[#0B0F1A] p-3.5">
            <div className="text-xs text-[#92A1BD]">Точность</div>
            <div className="font-mono-tabular mt-1 text-2xl font-bold text-[#51DED1]">
              {summary.accuracy.toFixed(2)}%
            </div>
          </div>
          <div className="rounded-xl border border-[#222F4D] bg-[#0B0F1A] p-3.5">
            <div className="text-xs text-[#92A1BD]">Макс. комбо</div>
            <div className="font-mono-tabular mt-1 text-2xl font-bold text-[#FFCD6F]">
              {summary.maxCombo}x
            </div>
          </div>
        </div>

        {/* Judgment Breakdown */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#222F4D] bg-[#0B0F1A] px-4 py-3 font-mono-tabular text-xs">
          <span className="text-[#51DED1]">Perfect {counts.Perfect}</span>
          <span className="text-[#69B2FF]">Great {counts.Great}</span>
          <span className="text-[#FFCD6F]">Good {counts.Good}</span>
          <span className="text-[#FF718B]">Miss {counts.Miss}</span>
          <span className="text-[#7E8EAC]">Пусто {summary.ghosts}</span>
        </div>

        {/* Hit Error Histogram (-90ms to +90ms) */}
        <div className="mt-5 rounded-xl border border-[#222F4D] bg-[#0B0F1A] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#EBF1FD]">
              {summary.mode === 'karaoke'
                ? 'Точность высоты тона (центы)'
                : 'Гистограмма попаданий (−90 … +90 ms)'}
            </span>
            <span className="font-mono-tabular text-[#92A1BD]">
              {stats.meanErrorMs !== null && stats.unstableRate !== null
                ? summary.mode === 'karaoke'
                  ? `Ср. откл.: ${(stats.meanErrorMs / 0.6) >= 0 ? '+' : ''}${(stats.meanErrorMs / 0.6).toFixed(1)} c · Стаб.: ${stats.unstableRate.toFixed(0)}`
                  : `Среднее: ${stats.meanErrorMs >= 0 ? '+' : ''}${stats.meanErrorMs.toFixed(1)} ms · UR: ${stats.unstableRate.toFixed(0)}`
                : 'Недостаточно данных для статистики'}
            </span>
          </div>

          <div className="flex h-20 items-end gap-1">
            {stats.histogram.map((count, idx) => {
              const pct = Math.max(4, Math.round((count / maxBin) * 100));
              const isEarly = idx < 9;
              return (
                <div
                  key={idx}
                  title={`${-90 + idx * 10}..${-80 + idx * 10}: ${count}`}
                  className="flex-1 rounded-t transition-all"
                  style={{
                    height: `${count === 0 ? 4 : pct}%`,
                    backgroundColor:
                      count === 0
                        ? 'rgba(146, 161, 189, 0.14)'
                        : isEarly
                          ? '#A88DFF'
                          : '#FFCD6F',
                  }}
                />
              );
            })}
          </div>
          <div className="font-mono-tabular mt-1.5 flex justify-between text-[11px] text-[#7E8EAC]">
            <span>{summary.mode === 'karaoke' ? 'Ниже (низит)' : '−90 ms (рано)'}</span>
            <span>{summary.mode === 'karaoke' ? 'Точный тон' : '0 ms'}</span>
            <span>{summary.mode === 'karaoke' ? 'Выше (высит)' : '+90 ms (поздно)'}</span>
          </div>

          {summary.mode !== 'karaoke' && suggestOffset && onApplyAutoOffset && stats.meanErrorMs !== null && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[#1E2A45] pt-3">
              <div className="text-xs text-[#A7B5D1]">
                Замечено стабильное смещение ({stats.meanErrorMs >= 0 ? '+' : ''}
                {stats.meanErrorMs.toFixed(1)} ms).
              </div>
              <button
                type="button"
                disabled={autoOffsetApplied}
                onClick={() => onApplyAutoOffset(stats.meanErrorMs!)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  autoOffsetApplied
                    ? 'bg-[#1D2B44] text-[#51DED1]'
                    : 'bg-[#FFCD6F] text-[#080B13] hover:opacity-90'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                {autoOffsetApplied ? 'Offset применён' : 'Скомпенсировать Audio Offset'}
              </button>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={onOpenStudio}
            className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
          >
            <Sliders className="h-4 w-4" />
            В студию
          </button>
          <button
            type="button"
            data-start="true"
            onClick={onReplay}
            className="inline-flex items-center gap-2 rounded-xl bg-[#51DED1] px-6 py-3 text-sm font-bold text-[#080B13]"
          >
            {summary.counts.Perfect + summary.counts.Great + summary.counts.Good > 0 ? (
              <RotateCcw className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
            {summary.mode === 'karaoke' ? 'Спеть снова' : 'Играть снова'}
          </button>
        </div>
      </div>
    </div>
  );
}
