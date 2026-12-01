import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, GitMerge, Play, Save, Sparkles, Star, Wand2 } from 'lucide-react';
import type { LoadedAudioTrack } from '../game/audioEngine';
import { autoGenerateChartFromOnsets, snapChart } from '../game/beatSnap';
import { DEFAULT_LAYOUTS, LANE_COLORS, generateDemoChart, keyLabel } from '../game/chart';
import { averageCharts } from '../game/chartConsensus';
import { computeChartDifficulty } from '../game/difficulty';
import { downloadChartJson, type SavedChartRecord } from '../game/storage';
import type { Chart } from '../game/types';
import { FullscreenButton } from './FullscreenButton';

interface BeatSnapStageProps {
  track: LoadedAudioTrack;
  savedCharts: SavedChartRecord[];
  onPlayChart: (chart: Chart, title: string) => void;
  onSaveChart: (name: string, chart: Chart) => void;
  onBack?: () => void;
  embedded?: boolean;
}

interface ConsensusCandidate {
  id: string;
  label: string;
  sourceTag: string;
  chart: Chart;
}

export function BeatSnapStage({
  track,
  savedCharts,
  onPlayChart,
  onSaveChart,
  onBack,
  embedded = false,
}: BeatSnapStageProps) {
  const [mode, setMode] = useState<'auto' | 'consensus' | 'snap'>('auto');
  const [lanes, setLanes] = useState<number>(4);
  const [sensitivity, setSensitivity] = useState<number>(0.58);
  const [windowMs, setWindowMs] = useState<number>(25);

  // Consensus parameters
  const [mergeWindowMs, setMergeWindowMs] = useState<number>(40);
  const [minAgreement, setMinAgreement] = useState<number>(2);
  const [selectedConsensusIds, setSelectedConsensusIds] = useState<string[]>([
    'preset-low',
    'preset-mid',
    'preset-high',
    'preset-demo',
  ]);

  const matchingCharts = useMemo(
    () => savedCharts.filter((c) => c.chart.track.id === track.spec.id && c.chart.notes.length > 0),
    [savedCharts, track.spec.id]
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string>(matchingCharts[0]?.id ?? '');
  const [savedNotice, setSavedNotice] = useState<string>('');
  const resolvedSourceId = matchingCharts.some((c) => c.id === selectedSourceId)
    ? selectedSourceId
    : matchingCharts[0]?.id ?? '';

  const generatedChart = useMemo(() => {
    const keys = DEFAULT_LAYOUTS[lanes] ?? DEFAULT_LAYOUTS[4];
    return autoGenerateChartFromOnsets(track.spec, track.grid, track.radar, keys, sensitivity);
  }, [track, lanes, sensitivity]);

  // Build candidate pool for multi-chart averaging (Saved user charts + Auto-Chart variants)
  const consensusCandidates = useMemo<ConsensusCandidate[]>(() => {
    const keys = DEFAULT_LAYOUTS[lanes] ?? DEFAULT_LAYOUTS[4];
    const items: ConsensusCandidate[] = matchingCharts.map((rec) => ({
      id: `saved-${rec.id}`,
      label: rec.name,
      sourceTag: `Сохр. · ${rec.chart.lanes}K`,
      chart: rec.chart,
    }));

    items.push(
      {
        id: 'preset-low',
        label: `Auto-Chart Мягкий (0.42) · ${lanes}K`,
        sourceTag: 'DSP проход #1',
        chart: autoGenerateChartFromOnsets(track.spec, track.grid, track.radar, keys, 0.42),
      },
      {
        id: 'preset-mid',
        label: `Auto-Chart Баланс (0.62) · ${lanes}K`,
        sourceTag: 'DSP проход #2',
        chart: autoGenerateChartFromOnsets(track.spec, track.grid, track.radar, keys, 0.62),
      },
      {
        id: 'preset-high',
        label: `Auto-Chart Детальный (0.82) · ${lanes}K`,
        sourceTag: 'DSP проход #3',
        chart: autoGenerateChartFromOnsets(track.spec, track.grid, track.radar, keys, 0.82),
      }
    );

    if (track.spec.kind === 'synthetic') {
      items.push({
        id: 'preset-demo',
        label: `Эталон Demo · ${lanes}K`,
        sourceTag: 'Эталон',
        chart: generateDemoChart(track.spec, lanes),
      });
    }
    return items;
  }, [matchingCharts, track, lanes]);

  const selectedConsensusCharts = useMemo(() => {
    return consensusCandidates
      .filter((c) => selectedConsensusIds.includes(c.id))
      .map((c) => c.chart);
  }, [consensusCandidates, selectedConsensusIds]);

  const effectiveMinAgreement = Math.max(
    1,
    Math.min(selectedConsensusCharts.length || 1, minAgreement)
  );

  const consensusOutcome = useMemo(() => {
    if (selectedConsensusCharts.length < 2) {
      return { result: null, error: 'Выберите минимум 2 разметки для усреднения.' };
    }
    try {
      const targetKeys = [...(DEFAULT_LAYOUTS[lanes] ?? DEFAULT_LAYOUTS[4])];
      const result = averageCharts(selectedConsensusCharts, {
        mergeWindowMs,
        minAgreement: effectiveMinAgreement,
        targetKeys,
      });
      return { result, error: '' };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : 'Ошибка при усреднении разметок.',
      };
    }
  }, [selectedConsensusCharts, lanes, mergeWindowMs, effectiveMinAgreement]);

  const snapResult = useMemo(() => {
    const rec = matchingCharts.find((c) => c.id === resolvedSourceId);
    if (!rec) return null;
    try {
      return snapChart(rec.chart, track.grid, windowMs);
    } catch {
      return null;
    }
  }, [matchingCharts, resolvedSourceId, track.grid, windowMs]);

  const activeChart =
    mode === 'auto'
      ? generatedChart
      : mode === 'consensus'
        ? consensusOutcome.result?.chart ?? null
        : snapResult?.chart ?? null;

  const activeDifficulty = useMemo(
    () => (activeChart ? computeChartDifficulty(activeChart) : null),
    [activeChart]
  );

  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = radarCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0C111E';
    ctx.fillRect(0, 0, w, h);

    const { rms, peaks } = track.radar;
    const midY = h * 0.56;
    const maxAmp = h * 0.36;

    for (let x = 0; x < w; x++) {
      const idx = Math.min(rms.length - 1, Math.floor((x / w) * rms.length));
      const amp = rms[idx] * maxAmp;
      ctx.strokeStyle = 'rgba(81, 222, 209, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, midY - amp);
      ctx.lineTo(x, midY + amp);
      ctx.stroke();

      if (peaks[idx] > 0.25) {
        ctx.strokeStyle = 'rgba(255, 205, 111, 0.35)';
        ctx.beginPath();
        ctx.moveTo(x, 8);
        ctx.lineTo(x, h - 8);
        ctx.stroke();
      }
    }

    if (activeChart) {
      for (const n of activeChart.notes) {
        const nx = (n.time / track.spec.duration) * w;
        const ny = 12 + (n.lane / Math.max(1, activeChart.lanes)) * 28;
        ctx.fillStyle = LANE_COLORS[n.lane % LANE_COLORS.length];
        if (n.type === 'Hold') {
          const nw = Math.max(3, (n.duration / track.spec.duration) * w);
          ctx.fillRect(nx, ny - 2, nw, 4);
        } else {
          ctx.fillRect(nx - 1, ny - 2, 2.5, 4);
        }
      }
    }
  }, [track, activeChart]);

  const handleSave = () => {
    if (!activeChart) return;
    const label =
      mode === 'auto'
        ? `${track.spec.name} · AI ${activeChart.lanes}K`
        : mode === 'consensus'
          ? `${track.spec.name} · Consensus ${activeChart.lanes}K (${selectedConsensusCharts.length}x)`
          : `${track.spec.name} · Snap ±${windowMs}ms`;
    onSaveChart(label, activeChart);
    setSavedNotice(`Сохранено: ${label}`);
    setTimeout(() => setSavedNotice(''), 3000);
  };

  const holdCount = activeChart ? activeChart.notes.filter((n) => n.type === 'Hold').length : 0;
  const tapCount = activeChart ? activeChart.notes.length - holdCount : 0;

  return (
    <div
      className={
        embedded
          ? 'w-full space-y-6'
          : 'flex min-h-dvh w-full flex-col bg-[#0B0F1A] px-6 py-7 md:px-12 xl:px-16'
      }
    >
      <div className={embedded ? 'w-full space-y-6' : 'mx-auto w-full max-w-[1440px] space-y-6'}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          {!embedded && onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2 text-sm font-medium text-[#EBF1FD] hover:border-[#51DED1]/60"
            >
              <ArrowLeft className="h-4 w-4" />
              В студию
            </button>
          )}

          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#131B2E] p-1">
            <button
              type="button"
              onClick={() => setMode('auto')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                mode === 'auto'
                  ? 'bg-[#51DED1] text-[#080B13]'
                  : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Auto-Chart (1–8K)
            </button>
            <button
              type="button"
              onClick={() => setMode('consensus')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                mode === 'consensus'
                  ? 'bg-[#FFCD6F] text-[#080B13]'
                  : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
              }`}
            >
              <GitMerge className="h-3.5 w-3.5" />
              Усреднение разметок
            </button>
            <button
              type="button"
              onClick={() => setMode('snap')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                mode === 'snap'
                  ? 'bg-[#A88DFF] text-[#080B13]'
                  : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
              }`}
            >
              <Wand2 className="h-3.5 w-3.5" />
              Beat-Snap карты
            </button>
          </div>

          {!embedded && <FullscreenButton compact />}
        </div>

        {/* Track DSP summary + Radar canvas */}
        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-bold text-[#EBF1FD]">{track.spec.name}</h2>
              <p className="font-mono-tabular text-xs text-[#92A1BD]">
                Атак найдено: {track.grid.onsets.length} · Темп:{' '}
                {track.grid.tempoBpm ? `${track.grid.tempoBpm} BPM` : `${track.spec.bpm} BPM`} · Длительность:{' '}
                {track.spec.duration.toFixed(1)}s
              </p>
            </div>
            <div className="flex items-center gap-4">
              {activeDifficulty && (
                <div className="flex items-center gap-2 rounded-xl border border-[#24314E] bg-[#0B101E] px-3 py-1.5 font-mono-tabular text-xs">
                  <Star className="h-3.5 w-3.5 fill-current" style={{ color: activeDifficulty.tierColor }} />
                  <span className="font-bold text-[#EBF1FD]">{activeDifficulty.stars.toFixed(2)}★</span>
                  <span style={{ color: activeDifficulty.tierColor }}>{activeDifficulty.tier}</span>
                  <span className="text-[#7E8EAC]">· {activeDifficulty.nps.toFixed(1)} NPS</span>
                </div>
              )}
              {savedNotice && <span className="text-xs font-semibold text-[#51DED1]">{savedNotice}</span>}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-[#23304C]">
            <canvas ref={radarCanvasRef} width={1160} height={140} className="h-[140px] w-full" />
          </div>
        </div>

        {/* Mode Controls */}
        {mode === 'auto' && (
          <div className="grid gap-6 rounded-2xl border border-[#24314E] bg-[#111728] p-6 md:grid-cols-2">
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-xs font-semibold text-[#92A1BD] uppercase">
                  Количество дорожек (1K–8K)
                </div>
                <div className="flex flex-wrap gap-2">
                  {[1, 2, 4, 6, 8].map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setLanes(count)}
                      className={`rounded-lg border px-3.5 py-2 font-mono-tabular text-xs font-semibold transition-colors ${
                        lanes === count
                          ? 'border-[#51DED1] bg-[#51DED1]/15 text-[#51DED1]'
                          : 'border-[#2B3B5C] bg-[#0D1220] text-[#A7B5D1] hover:text-[#EBF1FD]'
                      }`}
                    >
                      {count}K
                    </button>
                  ))}
                </div>
                <div className="font-mono-tabular mt-2 text-xs text-[#7E8EAC]">
                  Клавиши: {(DEFAULT_LAYOUTS[lanes] ?? []).map(keyLabel).join(' · ')}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#92A1BD] uppercase">Плотность нот</span>
                  <span className="font-mono-tabular text-[#51DED1]">
                    {Math.round(sensitivity * 100)}% (порог {(0.8 - 0.6 * sensitivity).toFixed(2)})
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                  aria-label="Плотность нот"
                  className="w-full accent-[#51DED1]"
                />
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-[#23304C] bg-[#0D1220] p-5">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#92A1BD] uppercase">
                  Сгенерированная карта
                </div>
                <div className="font-mono-tabular text-3xl font-bold text-[#EBF1FD]">
                  {generatedChart.notes.length} нот
                </div>
                <div className="font-mono-tabular text-xs text-[#92A1BD]">
                  Tap: {tapCount} · Hold: {holdCount} · {lanes}K
                </div>
              </div>

              <div className="mt-5 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  data-start="true"
                  onClick={() => onPlayChart(generatedChart, `${track.spec.name} · AI ${lanes}K`)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#51DED1] px-5 py-2.5 text-sm font-bold text-[#080B13]"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Играть карту
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2.5 text-sm font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                >
                  <Save className="h-4 w-4 text-[#51DED1]" />
                  Сохранить
                </button>
                <button
                  type="button"
                  onClick={() => downloadChartJson(generatedChart)}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2.5 text-sm font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                >
                  <Download className="h-4 w-4" />
                  JSON
                </button>
              </div>
            </div>
          </div>
        )}

        {mode === 'consensus' && (
          <div className="grid gap-6 rounded-2xl border border-[#24314E] bg-[#111728] p-6 lg:grid-cols-12">
            {/* Source Charts Checkboxes */}
            <div className="space-y-4 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                    Выберите 2 и более разметок для усреднения
                  </h3>
                  <p className="text-xs text-[#92A1BD]">
                    Кластеризует близкие ноты, усредняет тайминги и длительность Hold по голосованию кворума.
                  </p>
                </div>
                <div className="flex gap-1 rounded-lg bg-[#0C111E] p-1">
                  {[1, 2, 4, 6, 8].map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setLanes(count)}
                      className={`rounded-md px-2.5 py-1 font-mono-tabular text-xs font-semibold ${
                        lanes === count ? 'bg-[#FFCD6F] text-[#080B13]' : 'text-[#92A1BD]'
                      }`}
                    >
                      {count}K
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                {consensusCandidates.map((cand) => {
                  const checked = selectedConsensusIds.includes(cand.id);
                  return (
                    <label
                      key={cand.id}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs transition-colors ${
                        checked
                          ? 'border-[#FFCD6F]/70 bg-[#1B1D2C] text-[#EBF1FD]'
                          : 'border-[#222F4D] bg-[#0C111E] text-[#92A1BD]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedConsensusIds((prev) =>
                              e.target.checked ? [...prev, cand.id] : prev.filter((id) => id !== cand.id)
                            )
                          }
                          className="accent-[#FFCD6F]"
                        />
                        <span className="font-semibold">{cand.label}</span>
                      </span>
                      <span className="font-mono-tabular text-[#7E8EAC]">
                        {cand.sourceTag} · {cand.chart.notes.length} нот
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="grid gap-4 sm:grid-cols-2 pt-1">
                <div>
                  <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                    <span>Окно слияния нот</span>
                    <span className="font-mono-tabular text-[#FFCD6F]">±{mergeWindowMs} ms</span>
                  </div>
                  <input
                    type="range"
                    min={15}
                    max={85}
                    step={5}
                    value={mergeWindowMs}
                    onChange={(e) => setMergeWindowMs(Number(e.target.value))}
                    aria-label="Окно слияния нот"
                    className="w-full accent-[#FFCD6F]"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                    <span>Кворум совпадения</span>
                    <span className="font-mono-tabular text-[#51DED1]">
                      {effectiveMinAgreement} из {Math.max(1, selectedConsensusCharts.length)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={Math.max(2, selectedConsensusCharts.length)}
                    step={1}
                    value={effectiveMinAgreement}
                    onChange={(e) => setMinAgreement(Number(e.target.value))}
                    aria-label="Кворум совпадения"
                    className="w-full accent-[#51DED1]"
                  />
                </div>
              </div>
            </div>

            {/* Averaged Chart Preview Result */}
            <div className="flex flex-col justify-between rounded-xl border border-[#23304C] bg-[#0D1220] p-5 lg:col-span-5">
              {consensusOutcome.result ? (
                <>
                  <div className="space-y-3">
                    <div className="text-xs font-semibold text-[#FFCD6F] uppercase">
                      Итог усреднения ({consensusOutcome.result.inputCount} разметок)
                    </div>
                    <div
                      data-testid="consensus-kept-notes"
                      className="font-mono-tabular text-3xl font-bold text-[#EBF1FD]"
                    >
                      {consensusOutcome.result.keptNotes} нот
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono-tabular">
                      <div className="rounded-lg bg-[#12192B] p-2.5">
                        <div className="text-[#7E8EAC]">Кластеров</div>
                        <div className="text-sm font-bold text-[#EBF1FD]">
                          {consensusOutcome.result.clusterCount}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#12192B] p-2.5">
                        <div className="text-[#7E8EAC]">Согласованность</div>
                        <div className="text-sm font-bold text-[#51DED1]">
                          {(consensusOutcome.result.consensusRatio * 100).toFixed(0)}%
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#12192B] p-2.5">
                        <div className="text-[#7E8EAC]">Ср. разброс</div>
                        <div className="text-sm font-bold text-[#FFCD6F]">
                          {consensusOutcome.result.avgTimingSpreadMs.toFixed(1)} ms
                        </div>
                      </div>
                      <div className="rounded-lg bg-[#12192B] p-2.5">
                        <div className="text-[#7E8EAC]">Удержания (Hold)</div>
                        <div className="text-sm font-bold text-[#A88DFF]">
                          {consensusOutcome.result.holdCount}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        onPlayChart(
                          consensusOutcome.result!.chart,
                          `${track.spec.name} · Consensus ${lanes}K`
                        )
                      }
                      className="inline-flex items-center gap-2 rounded-xl bg-[#FFCD6F] px-5 py-2.5 text-sm font-bold text-[#080B13]"
                    >
                      <Play className="h-4 w-4 fill-current" />
                      Играть консенсус
                    </button>
                    <button
                      type="button"
                      onClick={handleSave}
                      className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2.5 text-sm font-semibold text-[#EBF1FD]"
                    >
                      <Save className="h-4 w-4 text-[#FFCD6F]" />
                      Сохранить
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadChartJson(consensusOutcome.result!.chart)}
                      aria-label="Экспортировать JSON"
                      title="Экспортировать JSON"
                      className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-3.5 py-2.5 text-sm font-semibold text-[#EBF1FD]"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                  </div>
                </>
              ) : (
                <div className="py-10 text-center text-sm text-[#FF718B]">
                  {consensusOutcome.error}
                </div>
              )}
            </div>
          </div>
        )}

        {mode === 'snap' && (
          <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-6 space-y-5">
            {matchingCharts.length === 0 ? (
              <div className="space-y-4 py-6 text-center text-sm text-[#92A1BD]">
                <p>
                  Для этого трека пока нет сохранённых карт. Запишите карту в Live-разметке или
                  сгенерируйте её в Auto-Chart / Усреднении.
                </p>
                <button
                  type="button"
                  onClick={() => setMode('auto')}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#51DED1] px-4 py-2 text-xs font-bold text-[#080B13]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Создать в Auto-Chart
                </button>
              </div>
            ) : (
              <div className="grid gap-6 md:grid-cols-2">
                <div className="space-y-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-[#92A1BD] uppercase">
                      Исходная карта
                    </label>
                    <select
                      value={resolvedSourceId}
                      onChange={(e) => setSelectedSourceId(e.target.value)}
                      className="w-full rounded-xl border border-[#2B3B5C] bg-[#0D1220] px-3.5 py-2.5 text-sm text-[#EBF1FD]"
                    >
                      {matchingCharts.map((rec) => (
                        <option key={rec.id} value={rec.id}>
                          {rec.name} ({rec.chart.notes.length} нот · {rec.chart.lanes}K)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="mb-2 text-xs font-semibold text-[#92A1BD] uppercase">
                      Окно выравнивания к атаке
                    </div>
                    <div className="flex gap-2">
                      {[15, 20, 25].map((wMs) => (
                        <button
                          key={wMs}
                          type="button"
                          onClick={() => setWindowMs(wMs)}
                          className={`rounded-lg border px-4 py-2 font-mono-tabular text-xs font-semibold ${
                            windowMs === wMs
                              ? 'border-[#A88DFF] bg-[#A88DFF]/20 text-[#A88DFF]'
                              : 'border-[#2B3B5C] bg-[#0D1220] text-[#A7B5D1]'
                          }`}
                        >
                          ±{wMs} ms
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {snapResult && (
                  <div className="flex flex-col justify-between rounded-xl border border-[#23304C] bg-[#0D1220] p-5">
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[#92A1BD] uppercase">
                        Предпросмотр Beat-Snap
                      </div>
                      <div className="font-mono-tabular text-2xl font-bold text-[#EBF1FD]">
                        Сдвинуто нот: {snapResult.changes.length}
                      </div>
                      <div className="font-mono-tabular text-xs text-[#92A1BD]">
                        Заблокировано коллизий (откат аккордов): {snapResult.blockedNotes}
                      </div>
                    </div>

                    <div className="mt-5 flex flex-wrap gap-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          onPlayChart(snapResult.chart, `${track.spec.name} · Snap ±${windowMs}ms`)
                        }
                        className="inline-flex items-center gap-2 rounded-xl bg-[#A88DFF] px-5 py-2.5 text-sm font-bold text-[#080B13]"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        Играть предпросмотр
                      </button>
                      <button
                        type="button"
                        onClick={handleSave}
                        className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2.5 text-sm font-semibold text-[#EBF1FD]"
                      >
                        <Save className="h-4 w-4 text-[#A88DFF]" />
                        Сохранить _snap
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
