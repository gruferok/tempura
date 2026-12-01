import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Brain,
  Cpu,
  FolderOpen,
  Layers,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import { BUILTIN_TRACKS, buildLoadedSyntheticTrack, type LoadedAudioTrack } from '../game/audioEngine';
import { autoGenerateChartFromOnsets } from '../game/beatSnap';
import { DEFAULT_LAYOUTS, generateDemoChart } from '../game/chart';
import { computeChartDifficulty } from '../game/difficulty';
import {
  FEATURE_NAMES,
  generateChartFromNeuralModel,
  predictWithNeuralModel,
  resetNeuralModel,
  trainNeuralModelMultiTrack,
  type NeuralModelState,
  type RhythmTrainingBundle,
} from '../game/mlTrainer';
import {
  deleteNeuralPreset,
  loadActiveRhythmModel,
  loadNeuralPresets,
  saveActiveRhythmModel,
  saveNeuralPreset,
  type SavedChartRecord,
  type SavedNeuralPreset,
} from '../game/storage';
import type { Chart } from '../game/types';

interface NeuralLabPanelProps {
  activeTrack: LoadedAudioTrack;
  savedCharts: SavedChartRecord[];
  onPlayChart: (chart: Chart, title: string, bestKey: string) => void;
  onSaveChart: (name: string, chart: Chart) => void;
}

export function NeuralLabPanel({
  activeTrack,
  savedCharts,
  onPlayChart,
  onSaveChart,
}: NeuralLabPanelProps) {
  const trackSavedCharts = useMemo(
    () => savedCharts.filter((r) => r.chart.notes.length > 0),
    [savedCharts]
  );

  const initialBootstrapRefs = useMemo(() => {
    const keys = DEFAULT_LAYOUTS[4];
    const list: Chart[] = [
      autoGenerateChartFromOnsets(activeTrack.spec, activeTrack.grid, activeTrack.radar, keys, 0.65),
    ];
    if (activeTrack.spec.kind === 'synthetic') {
      list.push(generateDemoChart(activeTrack.spec, 4));
    }
    return list;
  }, [activeTrack]);

  // Load persisted weights across reloads and track switches (no reset on track switch!)
  const [model, setModel] = useState<NeuralModelState>(() => {
    const restored = loadActiveRhythmModel();
    if (restored) return restored;
    const seeded = trainNeuralModelMultiTrack(
      resetNeuralModel(),
      [{ track: activeTrack.spec, radar: activeTrack.radar, charts: initialBootstrapRefs }],
      4,
      0.26
    );
    saveActiveRhythmModel(seeded);
    return seeded;
  });

  const [useAutoReference, setUseAutoReference] = useState(true);
  const [includeBuiltinPool, setIncludeBuiltinPool] = useState(false);
  const [selectedChartIds, setSelectedChartIds] = useState<string[]>([]);
  const [genLanes, setGenLanes] = useState<number>(4);
  const [onsetThreshold, setOnsetThreshold] = useState<number>(0.45);
  const [hoveredEpoch, setHoveredEpoch] = useState<number | null>(null);
  const [saveNotice, setSaveNotice] = useState<string>('');
  const [presets, setPresets] = useState<SavedNeuralPreset[]>(() => loadNeuralPresets('rhythm'));
  const [presetName, setPresetName] = useState<string>('');

  const activationCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Build multi-track training bundles combining active track, builtin pool, and user charts
  const trainingBundles = useMemo<RhythmTrainingBundle[]>(() => {
    const byTrackId = new Map<string, RhythmTrainingBundle>();

    const ensureBundle = (spec: LoadedAudioTrack['spec'], radar: LoadedAudioTrack['radar']) => {
      let b = byTrackId.get(spec.id);
      if (!b) {
        b = { track: spec, radar, charts: [] };
        byTrackId.set(spec.id, b);
      }
      return b;
    };

    if (useAutoReference) {
      const activeBundle = ensureBundle(activeTrack.spec, activeTrack.radar);
      activeBundle.charts.push(...initialBootstrapRefs);
    }

    if (includeBuiltinPool) {
      for (const spec of BUILTIN_TRACKS) {
        if (spec.id === activeTrack.spec.id) continue;
        const built = buildLoadedSyntheticTrack(spec);
        const b = ensureBundle(built.spec, built.radar);
        b.charts.push(generateDemoChart(built.spec, 4));
      }
    }

    for (const rec of trackSavedCharts) {
      if (!selectedChartIds.includes(rec.id)) continue;
      if (rec.chart.track.id === activeTrack.spec.id) {
        ensureBundle(activeTrack.spec, activeTrack.radar).charts.push(rec.chart);
      } else {
        const builtin = BUILTIN_TRACKS.find((t) => t.id === rec.chart.track.id);
        if (builtin) {
          const built = buildLoadedSyntheticTrack(builtin);
          ensureBundle(built.spec, built.radar).charts.push(rec.chart);
        }
      }
    }

    return Array.from(byTrackId.values()).filter((b) => b.charts.length > 0);
  }, [
    useAutoReference,
    includeBuiltinPool,
    activeTrack,
    initialBootstrapRefs,
    trackSavedCharts,
    selectedChartIds,
  ]);

  const predictions = useMemo(
    () => predictWithNeuralModel(model, activeTrack.radar, activeTrack.spec.bpm),
    [model, activeTrack.radar, activeTrack.spec.bpm]
  );

  const neuralChart = useMemo(
    () =>
      generateChartFromNeuralModel(
        model,
        activeTrack.spec,
        activeTrack.radar,
        genLanes,
        onsetThreshold
      ),
    [model, activeTrack.spec, activeTrack.radar, genLanes, onsetThreshold]
  );

  const neuralDiff = useMemo(() => computeChartDifficulty(neuralChart), [neuralChart]);

  // Draw Frame-Level RMS + P(onset) + P(hold) Inspector
  useEffect(() => {
    const canvas = activationCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090E1B';
    ctx.fillRect(0, 0, w, h);

    const { rms } = activeTrack.radar;
    const { onsetProb, holdProb } = predictions;
    const len = onsetProb.length;
    if (len < 2) return;

    ctx.strokeStyle = 'rgba(146, 161, 189, 0.12)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = h * frac;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(105, 178, 255, 0.22)';
    for (let x = 0; x < w; x += 2) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const amp = (rms[idx] ?? 0) * (h * 0.78);
      ctx.fillRect(x, h - amp, 2, amp);
    }

    ctx.fillStyle = 'rgba(168, 141, 255, 0.24)';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 3) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const y = h - holdProb[idx] * (h - 14);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#51DED1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const y = h - onsetProb[idx] * (h - 14);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const threshY = h - onsetThreshold * (h - 14);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#FFCD6F';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, threshY);
    ctx.lineTo(w, threshY);
    ctx.stroke();
    ctx.restore();

    for (const n of neuralChart.notes) {
      const nx = (n.time / Math.max(0.1, activeTrack.spec.duration)) * w;
      ctx.fillStyle = n.type === 'Hold' ? '#A88DFF' : '#FFCD6F';
      ctx.fillRect(nx - 1, 4, 2, 8);
    }
  }, [activeTrack, predictions, onsetThreshold, neuralChart]);

  const handleTrainStep = () => {
    if (trainingBundles.length === 0) return;
    setModel((prev) => {
      const updated = trainNeuralModelMultiTrack(prev, trainingBundles, 6, 0.22);
      saveActiveRhythmModel(updated);
      return updated;
    });
  };

  const handleResetAndTrain = () => {
    const fresh = resetNeuralModel();
    if (trainingBundles.length === 0) {
      saveActiveRhythmModel(fresh);
      setModel(fresh);
      return;
    }
    const trained = trainNeuralModelMultiTrack(fresh, trainingBundles, 8, 0.22);
    saveActiveRhythmModel(trained);
    setModel(trained);
  };

  const handleSavePreset = () => {
    const label = presetName.trim() || `RhythmCRNN (E${model.history.length})`;
    const nextList = saveNeuralPreset('rhythm', label, model);
    setPresets(nextList);
    setPresetName('');
    setSaveNotice(`Пресет весов «${label}» сохранён!`);
    window.setTimeout(() => setSaveNotice(''), 2500);
  };

  const handleLoadPreset = (p: SavedNeuralPreset) => {
    const loaded = p.model as NeuralModelState;
    saveActiveRhythmModel(loaded);
    setModel(loaded);
    setSaveNotice(`Загружен пресет «${p.name}»`);
    window.setTimeout(() => setSaveNotice(''), 2500);
  };

  const latestMetric = model.history[model.history.length - 1] ?? null;
  const inspectedMetric =
    hoveredEpoch !== null
      ? model.history.find((m) => m.epoch === hoveredEpoch) ?? latestMetric
      : latestMetric;

  const svgW = 540;
  const svgH = 210;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const maxLoss = useMemo(() => {
    let m = 0.8;
    for (const ep of model.history) {
      if (ep.trainLoss > m) m = ep.trainLoss;
      if (ep.valLoss > m) m = ep.valLoss;
    }
    return Math.ceil(m * 10) / 10;
  }, [model.history]);

  const toX = (idx: number) => {
    const n = Math.max(1, model.history.length - 1);
    return padL + (idx / n) * plotW;
  };
  const toLossY = (val: number) => padT + (1 - Math.min(1, val / Math.max(0.1, maxLoss))) * plotH;
  const toScoreY = (val: number) => padT + (1 - Math.max(0, Math.min(1, val))) * plotH;

  const trainLossPath = model.history
    .map((m, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toLossY(m.trainLoss).toFixed(1)}`)
    .join(' ');
  const valLossPath = model.history
    .map((m, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toLossY(m.valLoss).toFixed(1)}`)
    .join(' ');
  const f1Path = model.history
    .map((m, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toScoreY(m.onsetF1).toFixed(1)}`)
    .join(' ');
  const precPath = model.history
    .map((m, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toScoreY(m.precision).toFixed(1)}`)
    .join(' ');
  const recPath = model.history
    .map((m, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toScoreY(m.recall).toFixed(1)}`)
    .join(' ');

  const maxAbsWeight = useMemo(
    () =>
      Math.max(
        1,
        ...model.onsetWeights.map((v) => Math.abs(v)),
        ...model.holdWeights.map((v) => Math.abs(v))
      ),
    [model]
  );

  return (
    <div className="space-y-6">
      {/* Top KPI Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Архитектура</span>
            <Brain className="h-4 w-4 text-[#A88DFF]" />
          </div>
          <div className="mt-1.5 font-display text-lg font-bold text-[#EBF1FD]">
            RhythmCRNN-lite
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">
            Треков в памяти: {model.trainedOnTracks.length}
          </div>
        </div>

        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Train Loss (BCE)</span>
            <TrendingDown className="h-4 w-4 text-[#51DED1]" />
          </div>
          <div
            data-testid="neural-train-loss"
            className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#51DED1]"
          >
            {latestMetric ? latestMetric.trainLoss.toFixed(4) : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">
            Эпох обучено: {model.history.length}
          </div>
        </div>

        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Validation Loss</span>
            <Activity className="h-4 w-4 text-[#FFCD6F]" />
          </div>
          <div
            data-testid="neural-val-loss"
            className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#FFCD6F]"
          >
            {latestMetric ? latestMetric.valLoss.toFixed(4) : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">Holdout 20% трека</div>
        </div>

        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Onset F1-мера</span>
            <Sparkles className="h-4 w-4 text-[#69B2FF]" />
          </div>
          <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#69B2FF]">
            {latestMetric ? `${(latestMetric.onsetF1 * 100).toFixed(1)}%` : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">
            P {(latestMetric?.precision ?? 0).toFixed(2)} · R {(latestMetric?.recall ?? 0).toFixed(2)}
          </div>
        </div>

        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Hold MAE</span>
            <Cpu className="h-4 w-4 text-[#C084FC]" />
          </div>
          <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#C084FC]">
            {latestMetric ? `${latestMetric.holdMaeMs.toFixed(0)} ms` : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">
            LR: {latestMetric ? latestMetric.learningRate.toFixed(4) : '—'}
          </div>
        </div>
      </div>

      {/* Main Training Curves Grid */}
      <div className="grid gap-6 xl:grid-cols-12">
        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-3 xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                График потерь (Train / Validation Loss)
              </h3>
              <p className="text-xs text-[#92A1BD]">
                Взвешенная BCE-функция по головам Onset (0.72) и Hold Sustain (0.28)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-mono-tabular">
              <span className="flex items-center gap-1.5 text-[#51DED1]">
                <span className="h-2 w-2 rounded-full bg-[#51DED1]" />
                Train
              </span>
              <span className="flex items-center gap-1.5 text-[#FFCD6F]">
                <span className="h-2 w-2 rounded-full bg-[#FFCD6F]" />
                Validation
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#23304C] bg-[#090E1B] p-2">
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-52 w-full">
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + frac * plotH;
                const val = maxLoss * (1 - frac);
                return (
                  <g key={frac}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={svgW - padR}
                      y2={y}
                      stroke="rgba(146,161,189,0.14)"
                      strokeWidth={1}
                    />
                    <text
                      x={padL - 6}
                      y={y + 4}
                      textAnchor="end"
                      fill="#7E8EAC"
                      fontSize="10"
                      fontFamily="var(--font-mono)"
                    >
                      {val.toFixed(2)}
                    </text>
                  </g>
                );
              })}

              {model.history.length > 1 && (
                <>
                  <path d={valLossPath} fill="none" stroke="#FFCD6F" strokeWidth="2.5" strokeDasharray="5 3" />
                  <path d={trainLossPath} fill="none" stroke="#51DED1" strokeWidth="2.8" />
                </>
              )}

              {model.history.map((m, i) => {
                const cx = toX(i);
                const cyT = toLossY(m.trainLoss);
                const cyV = toLossY(m.valLoss);
                const isHover = hoveredEpoch === m.epoch;
                return (
                  <g
                    key={`${m.epoch}-${i}`}
                    onMouseEnter={() => setHoveredEpoch(m.epoch)}
                    onMouseLeave={() => setHoveredEpoch(null)}
                  >
                    <circle cx={cx} cy={cyV} r={isHover ? 5 : 3.2} fill="#FFCD6F" />
                    <circle cx={cx} cy={cyT} r={isHover ? 5.5 : 3.5} fill="#51DED1" />
                    <text
                      x={cx}
                      y={svgH - 8}
                      textAnchor="middle"
                      fill={isHover ? '#EBF1FD' : '#64748B'}
                      fontSize="9"
                      fontFamily="var(--font-mono)"
                    >
                      {model.history.length <= 16 || i % 2 === 0 ? `E${m.epoch}` : ''}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {inspectedMetric && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0B101E] px-3 py-2 font-mono-tabular text-xs text-[#CBD5E1]">
              <span>
                Эпоха #{inspectedMetric.epoch} ({inspectedMetric.phase === 'bootstrap' ? 'Bootstrap' : 'Fine-tune'})
              </span>
              <span>
                Train: <strong className="text-[#51DED1]">{inspectedMetric.trainLoss.toFixed(4)}</strong> · Val:{' '}
                <strong className="text-[#FFCD6F]">{inspectedMetric.valLoss.toFixed(4)}</strong>
              </span>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-3 xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                Качество детектора (F1 · Precision · Recall)
              </h3>
              <p className="text-xs text-[#92A1BD]">
                Динамика точности предсказания атак (Onset Head) на валидационном сегменте
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono-tabular">
              <span className="text-[#69B2FF]">F1</span>
              <span className="text-[#51DED1]">Precision</span>
              <span className="text-[#C084FC]">Recall</span>
            </div>
          </div>

          <div className="rounded-xl border border-[#23304C] bg-[#090E1B] p-2">
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-52 w-full">
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + frac * plotH;
                const pct = Math.round((1 - frac) * 100);
                return (
                  <g key={frac}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={svgW - padR}
                      y2={y}
                      stroke="rgba(146,161,189,0.14)"
                      strokeWidth={1}
                    />
                    <text
                      x={padL - 6}
                      y={y + 4}
                      textAnchor="end"
                      fill="#7E8EAC"
                      fontSize="10"
                      fontFamily="var(--font-mono)"
                    >
                      {pct}%
                    </text>
                  </g>
                );
              })}

              {model.history.length > 1 && (
                <>
                  <path d={precPath} fill="none" stroke="#51DED1" strokeWidth="1.8" strokeOpacity={0.75} />
                  <path d={recPath} fill="none" stroke="#C084FC" strokeWidth="1.8" strokeOpacity={0.75} />
                  <path d={f1Path} fill="none" stroke="#69B2FF" strokeWidth="2.8" />
                </>
              )}

              {model.history.map((m, i) => (
                <g key={`${m.epoch}-${i}`}>
                  <circle cx={toX(i)} cy={toScoreY(m.onsetF1)} r={3.5} fill="#69B2FF" />
                  <text
                    x={toX(i)}
                    y={svgH - 8}
                    textAnchor="middle"
                    fill="#64748B"
                    fontSize="9"
                    fontFamily="var(--font-mono)"
                  >
                    {model.history.length <= 16 || i % 2 === 0 ? `E${m.epoch}` : ''}
                  </text>
                </g>
              ))}
            </svg>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-0.5 sm:grid-cols-3">
            {FEATURE_NAMES.map((label, j) => {
              const wO = model.onsetWeights[j] ?? 0;
              const pct = Math.min(100, Math.round((Math.abs(wO) / maxAbsWeight) * 100));
              return (
                <div key={label} className="rounded-lg bg-[#0B101E] px-2.5 py-1.5">
                  <div className="flex justify-between text-[11px] text-[#92A1BD]">
                    <span className="truncate">{label}</span>
                    <span className="font-mono-tabular text-[#EBF1FD]">{wO.toFixed(2)}</span>
                  </div>
                  <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#1C263E]">
                    <div
                      className={`h-full ${wO >= 0 ? 'bg-[#51DED1]' : 'bg-[#FF718B]'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Bottom Row: Multi-Track Training + Presets + Frame Activation Canvas */}
      <div className="grid gap-6 xl:grid-cols-12">
        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4 xl:col-span-5">
          <div>
            <h3 className="font-display text-base font-bold text-[#EBF1FD]">
              Мульти-трек обучение и сохранение весов
            </h3>
            <p className="text-xs text-[#92A1BD]">
              Веса сохраняются автоматически между сессиями и при смене трека.
            </p>
          </div>

          <div className="max-h-44 space-y-2 overflow-y-auto pr-1">
            <label className="flex items-center gap-2.5 rounded-xl border border-[#24314E] bg-[#0C111E] px-3.5 py-2 text-xs text-[#EBF1FD]">
              <input
                type="checkbox"
                checked={useAutoReference}
                onChange={(e) => setUseAutoReference(e.target.checked)}
                className="accent-[#51DED1]"
              />
              <span>Эталон текущего трека ({activeTrack.spec.name})</span>
            </label>

            <label className="flex items-center gap-2.5 rounded-xl border border-[#24314E] bg-[#0C111E] px-3.5 py-2 text-xs text-[#FFCD6F]">
              <input
                type="checkbox"
                checked={includeBuiltinPool}
                onChange={(e) => setIncludeBuiltinPool(e.target.checked)}
                className="accent-[#FFCD6F]"
              />
              <span>Мульти-трек бандл (+все встроенные треки)</span>
            </label>

            {trackSavedCharts.map((rec) => {
              const checked = selectedChartIds.includes(rec.id);
              return (
                <label
                  key={rec.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#24314E] bg-[#0C111E] px-3.5 py-2 text-xs text-[#CBD5E1]"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedChartIds((prev) =>
                          e.target.checked ? [...prev, rec.id] : prev.filter((x) => x !== rec.id)
                        )
                      }
                      className="accent-[#A88DFF]"
                    />
                    <span className="truncate">{rec.name}</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[#7E8EAC]">{rec.chart.notes.length} н</span>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleTrainStep}
              disabled={trainingBundles.length === 0}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-2.5 text-xs font-bold text-[#080B13] disabled:opacity-45"
            >
              <Brain className="h-4 w-4" />
              Дообучить (+6 эпох)
            </button>
            <button
              type="button"
              onClick={handleResetAndTrain}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-3.5 py-2.5 text-xs font-semibold text-[#EBF1FD] hover:border-[#FFCD6F]/60"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#FFCD6F]" />
              С нуля
            </button>
          </div>

          {/* Named Weight Presets */}
          <div className="border-t border-[#1E2A45] pt-3 space-y-2.5">
            <div className="text-xs font-semibold text-[#92A1BD]">Пресеты обученных весов</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Имя пресета весов..."
                className="flex-1 rounded-lg border border-[#2B3B5C] bg-[#0B101E] px-2.5 py-1.5 text-xs text-[#EBF1FD] placeholder-[#64748B] focus:border-[#A88DFF] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSavePreset}
                className="inline-flex items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-1.5 text-xs font-semibold text-[#A88DFF]"
              >
                <BookmarkPlus className="h-3.5 w-3.5" />
                В пресет
              </button>
            </div>
            {presets.length > 0 && (
              <div className="max-h-28 space-y-1.5 overflow-y-auto pr-1">
                {presets.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#1E2A45] bg-[#0B101E] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-semibold text-[#CBD5E1]">
                      {p.name}{' '}
                      <span className="font-mono-tabular text-[10px] text-[#7E8EAC]">
                        ({p.epochs} эп.)
                      </span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleLoadPreset(p)}
                        title="Загрузить веса"
                        className="inline-flex items-center gap-1 rounded bg-[#1A2540] px-2 py-1 text-[11px] font-semibold text-[#51DED1]"
                      >
                        <FolderOpen className="h-3 w-3" />
                        Загр.
                      </button>
                      <button
                        type="button"
                        onClick={() => setPresets(deleteNeuralPreset(p.id, 'rhythm'))}
                        aria-label={`Удалить пресет ${p.name}`}
                        className="p-1 text-[#7E8EAC] hover:text-[#FF718B]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4 xl:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                Карта активаций P(onset) и P(hold) по треку
              </h3>
              <p className="text-xs text-[#92A1BD]">
                Голубая кривая — вероятность атаки, фиолетовая область — сустейн Hold, пунктир — порог срабатывания
              </p>
            </div>

            <div className="flex items-center gap-1 rounded-xl bg-[#0C111E] p-1">
              {[1, 2, 4, 6, 8].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setGenLanes(k)}
                  className={`rounded-lg px-2.5 py-1 font-mono-tabular text-xs font-semibold ${
                    genLanes === k ? 'bg-[#A88DFF] text-[#080B13]' : 'text-[#92A1BD]'
                  }`}
                >
                  {k}K
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-[#23304C]">
            <canvas ref={activationCanvasRef} width={760} height={138} className="h-[138px] w-full" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 items-center">
            <div>
              <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                <span>Порог активации P(onset)</span>
                <span className="font-mono-tabular text-[#FFCD6F]">{onsetThreshold.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={0.75}
                step={0.05}
                value={onsetThreshold}
                onChange={(e) => setOnsetThreshold(Number(e.target.value))}
                aria-label="Порог нейросети"
                className="w-full accent-[#FFCD6F]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
              <div>
                <div className="font-mono-tabular text-sm font-bold text-[#EBF1FD]">
                  {neuralChart.notes.length} нот ·{' '}
                  <span style={{ color: neuralDiff.tierColor }}>★ {neuralDiff.stars.toFixed(2)}</span>
                </div>
                <div className="font-mono-tabular text-[11px] text-[#7E8EAC]">
                  Tap {neuralDiff.tapCount} · Hold {neuralDiff.holdCount} · {neuralDiff.tier}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onPlayChart(
                      neuralChart,
                      `${activeTrack.spec.name} · Neural ${genLanes}K`,
                      `neural_${activeTrack.spec.id}_${genLanes}K`
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#51DED1] px-3 py-1.5 text-xs font-bold text-[#080B13]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Играть
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const name = `${activeTrack.spec.name} · Neural ${genLanes}K (E${model.history.length})`;
                    onSaveChart(name, neuralChart);
                    setSaveNotice('Карта нейросети сохранена!');
                    window.setTimeout(() => setSaveNotice(''), 2500);
                  }}
                  aria-label="Сохранить карту нейросети"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#131B2E] px-2.5 py-1.5 text-xs font-semibold text-[#EBF1FD]"
                >
                  <Save className="h-3.5 w-3.5 text-[#A88DFF]" />
                  Сохранить
                </button>
              </div>
            </div>
          </div>
          {saveNotice && (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#51DED1]">
              <Layers className="h-3.5 w-3.5" />
              {saveNotice}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
