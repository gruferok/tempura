import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, Play, Save, Sparkles, Wand2 } from 'lucide-react';
import type { LoadedAudioTrack } from '../game/audioEngine';
import { autoGenerateChartFromOnsets, snapChart } from '../game/beatSnap';
import { DEFAULT_LAYOUTS, LANE_COLORS, keyLabel } from '../game/chart';
import { downloadChartJson, type SavedChartRecord } from '../game/storage';
import type { Chart } from '../game/types';

interface BeatSnapStageProps {
  track: LoadedAudioTrack;
  savedCharts: SavedChartRecord[];
  onPlayChart: (chart: Chart, title: string) => void;
  onSaveChart: (name: string, chart: Chart) => void;
  onBack: () => void;
}

export function BeatSnapStage({
  track,
  savedCharts,
  onPlayChart,
  onSaveChart,
  onBack,
}: BeatSnapStageProps) {
  const [mode, setMode] = useState<'auto' | 'snap'>('auto');
  const [lanes, setLanes] = useState<number>(4);
  const [sensitivity, setSensitivity] = useState<number>(0.58);
  const [windowMs, setWindowMs] = useState<number>(25);

  const matchingCharts = useMemo(
    () => savedCharts.filter((c) => c.chart.track.id === track.spec.id && c.chart.notes.length > 0),
    [savedCharts, track.spec.id]
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string>(matchingCharts[0]?.id ?? '');
  const [savedNotice, setSavedNotice] = useState<string>('');

  const generatedChart = useMemo(() => {
    const keys = DEFAULT_LAYOUTS[lanes] ?? DEFAULT_LAYOUTS[4];
    return autoGenerateChartFromOnsets(track.spec, track.grid, track.radar, keys, sensitivity);
  }, [track, lanes, sensitivity]);

  const snapResult = useMemo(() => {
    const rec = matchingCharts.find((c) => c.id === selectedSourceId) ?? matchingCharts[0];
    if (!rec) return null;
    try {
      return snapChart(rec.chart, track.grid, windowMs);
    } catch {
      return null;
    }
  }, [matchingCharts, selectedSourceId, track.grid, windowMs]);

  const activeChart = mode === 'auto' ? generatedChart : snapResult?.chart ?? null;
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
    const midY = h * 0.55;
    const maxAmp = h * 0.36;

    // Draw RMS waveform & gold onset transients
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

    // Overlay active chart notes across lanes at top strip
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
        : `${track.spec.name} · Snap ±${windowMs}ms`;
    onSaveChart(label, activeChart);
    setSavedNotice(`Сохранено: ${label}`);
    setTimeout(() => setSavedNotice(''), 3000);
  };

  const holdCount = activeChart ? activeChart.notes.filter((n) => n.type === 'Hold').length : 0;
  const tapCount = activeChart ? activeChart.notes.length - holdCount : 0;

  return (
    <div className="flex min-h-dvh w-full flex-col bg-[#0B0F1A] px-6 py-8 md:px-14">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2 text-sm font-medium text-[#EBF1FD] hover:border-[#51DED1]/60"
          >
            <ArrowLeft className="h-4 w-4" />
            В студию
          </button>

          <div className="flex items-center gap-1 rounded-xl bg-[#131B2E] p-1">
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
            {savedNotice && <span className="text-xs font-semibold text-[#51DED1]">{savedNotice}</span>}
          </div>

          <div className="overflow-hidden rounded-xl border border-[#23304C]">
            <canvas ref={radarCanvasRef} width={960} height={140} className="h-[140px] w-full" />
          </div>
        </div>

        {/* Mode Controls */}
        {mode === 'auto' ? (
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
        ) : (
          <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-6 space-y-5">
            {matchingCharts.length === 0 ? (
              <div className="py-6 text-center text-sm text-[#92A1BD]">
                Для этого трека пока нет пользовательских карт. Запишите карту в Live-разметке или
                сгенерируйте её во вкладке Auto-Chart.
              </div>
            ) : (
              <div className="grid gap-6 md:grid-cols-2">
                <div className="space-y-4">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-[#92A1BD] uppercase">
                      Исходная карта
                    </label>
                    <select
                      value={selectedSourceId || matchingCharts[0].id}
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
