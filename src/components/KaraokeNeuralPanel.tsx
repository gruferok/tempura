import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Brain,
  Cpu,
  FolderOpen,
  Layers,
  Mic2,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import { BUILTIN_TRACKS, buildLoadedSyntheticTrack, type LoadedAudioTrack } from '../game/audioEngine';
import { getTrackVocalRadar, getTrackVocalRadarAsync, hasCachedVocalRadar } from '../game/karaokeCache';
import {
  VOCAL_FEATURE_NAMES,
  generateKaraokeChartFromNeuralModel,
  predictWithVocalNeuralModel,
  resetVocalNeuralModel,
  trainVocalNeuralMultiTrack,
  type VocalNeuralModelState,
  type VocalTrainingBundle,
} from '../game/karaokeNeural';
import {
  autoGenerateKaraokeChart,
  computeKaraokeDifficulty,
  midiToNoteName,
} from '../game/karaokePitch';
import {
  deleteNeuralPreset,
  loadActiveVocalModel,
  loadNeuralPresets,
  saveActiveVocalModel,
  saveNeuralPreset,
  type SavedKaraokeRecord,
  type SavedNeuralPreset,
} from '../game/storage';
import type { KaraokeChart, VocalRadarData } from '../game/types';

interface KaraokeNeuralPanelProps {
  activeTrack: LoadedAudioTrack;
  vocalRadar?: VocalRadarData | null;
  savedKaraokeCharts: SavedKaraokeRecord[];
  customLyrics?: string[];
  onPlayKaraoke: (chart: KaraokeChart, title: string, bestKey: string) => void;
  onSaveKaraoke: (name: string, chart: KaraokeChart) => void;
}

export function KaraokeNeuralPanel({
  activeTrack,
  vocalRadar: parentRadar,
  savedKaraokeCharts,
  customLyrics,
  onPlayKaraoke,
  onSaveKaraoke,
}: KaraokeNeuralPanelProps) {
  const [localRadar, setLocalRadar] = useState<VocalRadarData | null>(() =>
    parentRadar ?? (hasCachedVocalRadar(activeTrack) ? getTrackVocalRadar(activeTrack) : null)
  );
  const [radarProgress, setRadarProgress] = useState(localRadar ? 1 : 0);

  useEffect(() => {
    if (parentRadar) {
      setLocalRadar(parentRadar);
      setRadarProgress(1);
      return;
    }
    let cancelled = false;
    setRadarProgress(0);
    void getTrackVocalRadarAsync(activeTrack, (p) => {
      if (!cancelled) setRadarProgress(p);
    }).then((data) => {
      if (!cancelled) {
        setLocalRadar(data);
        setRadarProgress(1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTrack, parentRadar]);

  const vocalRadar = parentRadar ?? localRadar;

  const trackSavedCharts = useMemo(
    () => savedKaraokeCharts.filter((r) => r.chart.notes.length > 0),
    [savedKaraokeCharts]
  );

  const initialAutoRef = useMemo(
    () =>
      vocalRadar
        ? autoGenerateKaraokeChart(activeTrack.spec, vocalRadar, 0.62, customLyrics)
        : null,
    [activeTrack.spec, vocalRadar, customLyrics]
  );

  const [model, setModel] = useState<VocalNeuralModelState>(() => {
    const saved = loadActiveVocalModel();
    if (saved) return saved;
    const radarNow = vocalRadar ?? getTrackVocalRadar(activeTrack);
    const bootstrapRef = autoGenerateKaraokeChart(activeTrack.spec, radarNow, 0.62, customLyrics);
    const seeded = trainVocalNeuralMultiTrack(
      resetVocalNeuralModel(),
      [{ track: activeTrack.spec, radar: radarNow, charts: [bootstrapRef] }],
      4,
      0.24
    );
    saveActiveVocalModel(seeded);
    return seeded;
  });

  const [useAutoReference, setUseAutoReference] = useState(true);
  const [includeBuiltinPool, setIncludeBuiltinPool] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [singThreshold, setSingThreshold] = useState(0.48);
  const [hoveredEpoch, setHoveredEpoch] = useState<number | null>(null);
  const [saveNotice, setSaveNotice] = useState('');
  const [presets, setPresets] = useState<SavedNeuralPreset[]>(() => loadNeuralPresets('vocal'));
  const [presetName, setPresetName] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const trainingBundles = useMemo<VocalTrainingBundle[]>(() => {
    if (!vocalRadar) return [];
    const byTrack = new Map<string, VocalTrainingBundle>();
    const ensureBundle = (spec: LoadedAudioTrack['spec'], r: VocalRadarData) => {
      let b = byTrack.get(spec.id);
      if (!b) {
        b = { track: spec, radar: r, charts: [] };
        byTrack.set(spec.id, b);
      }
      return b;
    };

    if (useAutoReference && initialAutoRef) {
      ensureBundle(activeTrack.spec, vocalRadar).charts.push(initialAutoRef);
    }

    if (includeBuiltinPool) {
      for (const spec of BUILTIN_TRACKS) {
        if (spec.id === activeTrack.spec.id) continue;
        const built = buildLoadedSyntheticTrack(spec);
        const r = getTrackVocalRadar(built);
        ensureBundle(built.spec, r).charts.push(autoGenerateKaraokeChart(built.spec, r, 0.6));
      }
    }

    for (const rec of trackSavedCharts) {
      if (!selectedIds.includes(rec.id)) continue;
      if (rec.chart.track.id === activeTrack.spec.id) {
        ensureBundle(activeTrack.spec, vocalRadar).charts.push(rec.chart);
      } else {
        const builtin = BUILTIN_TRACKS.find((t) => t.id === rec.chart.track.id);
        if (builtin) {
          const built = buildLoadedSyntheticTrack(builtin);
          ensureBundle(built.spec, getTrackVocalRadar(built)).charts.push(rec.chart);
        }
      }
    }

    return Array.from(byTrack.values()).filter((b) => b.charts.length > 0);
  }, [
    vocalRadar,
    useAutoReference,
    initialAutoRef,
    includeBuiltinPool,
    activeTrack,
    trackSavedCharts,
    selectedIds,
  ]);

  const predictions = useMemo(
    () => (vocalRadar ? predictWithVocalNeuralModel(model, vocalRadar) : null),
    [model, vocalRadar]
  );

  const neuralChart = useMemo(
    () =>
      vocalRadar
        ? generateKaraokeChartFromNeuralModel(
            model,
            activeTrack.spec,
            vocalRadar,
            singThreshold,
            customLyrics
          )
        : null,
    [model, activeTrack.spec, vocalRadar, singThreshold, customLyrics]
  );

  const neuralDiff = useMemo(
    () => (neuralChart ? computeKaraokeDifficulty(neuralChart) : null),
    [neuralChart]
  );

  // Draw Vocal RMS + Pitch Contour + P(sing) + P(golden) inspector
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !vocalRadar || !predictions || !neuralChart) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090E1B';
    ctx.fillRect(0, 0, w, h);

    const { rms, midi } = vocalRadar;
    const { singProb, goldenProb } = predictions;
    const len = singProb.length;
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

    ctx.fillStyle = 'rgba(105, 178, 255, 0.20)';
    for (let x = 0; x < w; x += 2) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const amp = (rms[idx] ?? 0) * (h * 0.72);
      ctx.fillRect(x, h - amp, 2, amp);
    }

    ctx.fillStyle = 'rgba(255, 205, 111, 0.24)';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 3) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const y = h - goldenProb[idx] * (h - 14);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(168, 141, 255, 0.65)';
    for (let x = 0; x < w; x += 3) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const m = midi[idx] ?? 0;
      if (m >= 40 && m <= 84) {
        const py = h - ((m - 40) / 44) * (h - 24) - 10;
        ctx.fillRect(x, py, 2, 2);
      }
    }

    ctx.strokeStyle = '#51DED1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const idx = Math.min(len - 1, Math.floor((x / w) * len));
      const y = h - singProb[idx] * (h - 14);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const threshY = h - singThreshold * (h - 14);
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#FF9EB4';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, threshY);
    ctx.lineTo(w, threshY);
    ctx.stroke();
    ctx.restore();

    for (const n of neuralChart.notes) {
      const nx = (n.time / Math.max(0.1, activeTrack.spec.duration)) * w;
      const nw = Math.max(2, (n.duration / Math.max(0.1, activeTrack.spec.duration)) * w);
      ctx.fillStyle = n.isGolden ? '#FFCD6F' : '#51DED1';
      ctx.fillRect(nx, 4, nw, 5);
    }
  }, [activeTrack.spec.duration, vocalRadar, predictions, singThreshold, neuralChart]);

  const handleTrainStep = () => {
    if (trainingBundles.length === 0) return;
    setModel((prev) => {
      const updated = trainVocalNeuralMultiTrack(prev, trainingBundles, 6, 0.24);
      saveActiveVocalModel(updated);
      return updated;
    });
  };

  const handleResetAndTrain = () => {
    const fresh = resetVocalNeuralModel();
    if (trainingBundles.length === 0) {
      saveActiveVocalModel(fresh);
      setModel(fresh);
      return;
    }
    const trained = trainVocalNeuralMultiTrack(fresh, trainingBundles, 8, 0.22);
    saveActiveVocalModel(trained);
    setModel(trained);
  };

  const handleSavePreset = () => {
    const label = presetName.trim() || `VocalPitch (E${model.history.length})`;
    const nextList = saveNeuralPreset('vocal', label, model);
    setPresets(nextList);
    setPresetName('');
    setSaveNotice(`Вокальный пресет «${label}» сохранён!`);
    window.setTimeout(() => setSaveNotice(''), 2500);
  };

  const handleLoadPreset = (p: SavedNeuralPreset) => {
    const loaded = p.model as VocalNeuralModelState;
    saveActiveVocalModel(loaded);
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
  const svgH = 200;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 26;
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
        ...model.singWeights.map((v) => Math.abs(v)),
        ...model.goldenWeights.map((v) => Math.abs(v))
      ),
    [model]
  );

  return (
    <div className="space-y-6">
      {!vocalRadar && (
        <div className="rounded-2xl border border-[#51DED1]/40 bg-[#0F1B2C] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-[#51DED1]">
            <span>Фоновый YIN f0 анализ вокала в Web Worker…</span>
            <span className="font-mono-tabular">{Math.round(radarProgress * 100)}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#19263D]">
            <div
              className="h-full bg-[#51DED1] transition-[width] duration-150"
              style={{ width: `${Math.max(8, Math.round(radarProgress * 100))}%` }}
            />
          </div>
        </div>
      )}

      {/* Top KPI Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Вокальная сеть</span>
            <Mic2 className="h-4 w-4 text-[#51DED1]" />
          </div>
          <div className="mt-1.5 font-display text-lg font-bold text-[#EBF1FD]">
            VocalPitchCRNN-lite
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
            data-testid="karaoke-neural-train-loss"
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
            data-testid="karaoke-neural-val-loss"
            className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#FFCD6F]"
          >
            {latestMetric ? latestMetric.valLoss.toFixed(4) : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">Holdout 20% вокала</div>
        </div>

        <div className="rounded-2xl border border-[#24314E] bg-[#111728] p-4">
          <div className="flex items-center justify-between text-xs text-[#92A1BD]">
            <span>Phrase F1-мера</span>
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
            <span>Pitch MAE</span>
            <Cpu className="h-4 w-4 text-[#A88DFF]" />
          </div>
          <div className="mt-1.5 font-mono-tabular text-2xl font-bold text-[#A88DFF]">
            {latestMetric ? `${latestMetric.holdMaeMs.toFixed(1)} c` : '—'}
          </div>
          <div className="font-mono-tabular text-xs text-[#7E8EAC]">
            LR: {latestMetric ? latestMetric.learningRate.toFixed(4) : '—'}
          </div>
        </div>
      </div>

      {/* Curves */}
      <div className="grid gap-6 xl:grid-cols-12">
        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-3 xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                Потери обучения (Train / Validation Loss)
              </h3>
              <p className="text-xs text-[#92A1BD]">
                Головы активации фраз P(sing) и кульминационных нот P(golden)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-mono-tabular">
              <span className="text-[#51DED1]">Train</span>
              <span className="text-[#FFCD6F]">Validation</span>
            </div>
          </div>

          <div className="rounded-xl border border-[#23304C] bg-[#090E1B] p-2">
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-48 w-full">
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
                const isHover = hoveredEpoch === m.epoch;
                return (
                  <g
                    key={`${m.epoch}-${i}`}
                    onMouseEnter={() => setHoveredEpoch(m.epoch)}
                    onMouseLeave={() => setHoveredEpoch(null)}
                  >
                    <circle cx={cx} cy={toLossY(m.valLoss)} r={isHover ? 5 : 3.2} fill="#FFCD6F" />
                    <circle cx={cx} cy={toLossY(m.trainLoss)} r={isHover ? 5.5 : 3.5} fill="#51DED1" />
                    <text
                      x={cx}
                      y={svgH - 6}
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
              <span>Эпоха #{inspectedMetric.epoch}</span>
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
                Качество вокального детектора (F1 · Precision · Recall)
              </h3>
              <p className="text-xs text-[#92A1BD]">Веса вокальных акустических признаков</p>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono-tabular">
              <span className="text-[#69B2FF]">F1</span>
              <span className="text-[#51DED1]">Precision</span>
              <span className="text-[#A88DFF]">Recall</span>
            </div>
          </div>

          <div className="rounded-xl border border-[#23304C] bg-[#090E1B] p-2">
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-48 w-full">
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
                  <path d={recPath} fill="none" stroke="#A88DFF" strokeWidth="1.8" strokeOpacity={0.75} />
                  <path d={f1Path} fill="none" stroke="#69B2FF" strokeWidth="2.8" />
                </>
              )}
              {model.history.map((m, i) => (
                <circle key={`${m.epoch}-${i}`} cx={toX(i)} cy={toScoreY(m.onsetF1)} r={3.5} fill="#69B2FF" />
              ))}
            </svg>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-0.5 sm:grid-cols-3">
            {VOCAL_FEATURE_NAMES.map((label, j) => {
              const wS = model.singWeights[j] ?? 0;
              const pct = Math.min(100, Math.round((Math.abs(wS) / maxAbsWeight) * 100));
              return (
                <div key={label} className="rounded-lg bg-[#0B101E] px-2.5 py-1.5">
                  <div className="flex justify-between text-[11px] text-[#92A1BD]">
                    <span className="truncate">{label}</span>
                    <span className="font-mono-tabular text-[#EBF1FD]">{wS.toFixed(2)}</span>
                  </div>
                  <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-[#1C263E]">
                    <div
                      className={`h-full ${wS >= 0 ? 'bg-[#51DED1]' : 'bg-[#FF718B]'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Bottom Row: Multi-Track Training + Presets + Vocal Contour Inspector */}
      <div className="grid gap-6 xl:grid-cols-12">
        <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4 xl:col-span-5">
          <div>
            <h3 className="font-display text-base font-bold text-[#EBF1FD]">
              Дообучение на вокальных партиях
            </h3>
            <p className="text-xs text-[#92A1BD]">
              Веса модели сохраняются постоянно между треками и сессиями.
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
              <span>Авто-контур YIN f0 ({activeTrack.spec.name})</span>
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
              const checked = selectedIds.includes(rec.id);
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
                        setSelectedIds((prev) =>
                          e.target.checked ? [...prev, rec.id] : prev.filter((x) => x !== rec.id)
                        )
                      }
                      className="accent-[#A88DFF]"
                    />
                    <span className="truncate">{rec.name}</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[#7E8EAC]">{rec.chart.notes.length} ф</span>
                </label>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2.5 pt-1">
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

          {/* Presets */}
          <div className="border-t border-[#1E2A45] pt-3 space-y-2.5">
            <div className="text-xs font-semibold text-[#92A1BD]">Пресеты вокальной модели</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Имя пресета..."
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
                        className="inline-flex items-center gap-1 rounded bg-[#1A2540] px-2 py-1 text-[11px] font-semibold text-[#51DED1]"
                      >
                        <FolderOpen className="h-3 w-3" />
                        Загр.
                      </button>
                      <button
                        type="button"
                        onClick={() => setPresets(deleteNeuralPreset(p.id, 'vocal'))}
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
          <div>
            <h3 className="font-display text-base font-bold text-[#EBF1FD]">
              Спектр вокала · Контур тона и P(sing) / P(golden)
            </h3>
            <p className="text-xs text-[#92A1BD]">
              Голубая кривая — активность вокала, золотая область — сустейн/акцент (2x), точки — основной тон YIN
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-[#23304C]">
            <canvas ref={canvasRef} width={760} height={138} className="h-[138px] w-full" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2 items-center">
            <div>
              <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                <span>Порог фразы P(sing)</span>
                <span className="font-mono-tabular text-[#FF9EB4]">{singThreshold.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.25}
                max={0.75}
                step={0.05}
                value={singThreshold}
                onChange={(e) => setSingThreshold(Number(e.target.value))}
                aria-label="Порог вокальной нейросети"
                className="w-full accent-[#FF9EB4]"
              />
            </div>

            {neuralChart && neuralDiff && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
                <div>
                  <div className="font-mono-tabular text-sm font-bold text-[#EBF1FD]">
                    {neuralChart.notes.length} фраз ·{' '}
                    <span style={{ color: neuralDiff.tierColor }}>★ {neuralDiff.stars.toFixed(2)}</span>
                  </div>
                  <div className="font-mono-tabular text-[11px] text-[#7E8EAC]">
                    {midiToNoteName(neuralDiff.minMidi)}–{midiToNoteName(neuralDiff.maxMidi)} · Golden{' '}
                    {neuralDiff.goldenCount}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onPlayKaraoke(
                        neuralChart,
                        `${activeTrack.spec.name} · Vocal Neural`,
                        `karaoke_neural_${activeTrack.spec.id}`
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#51DED1] px-3 py-1.5 text-xs font-bold text-[#080B13]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Петь
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveKaraoke(
                        `${activeTrack.spec.name} · Vocal Neural (E${model.history.length})`,
                        neuralChart
                      );
                      setSaveNotice('Караоке-карта нейросети сохранена!');
                      window.setTimeout(() => setSaveNotice(''), 2500);
                    }}
                    aria-label="Сохранить вокальную карту нейросети"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#131B2E] px-2.5 py-1.5 text-xs font-semibold text-[#EBF1FD]"
                  >
                    <Save className="h-3.5 w-3.5 text-[#A88DFF]" />
                    Сохранить
                  </button>
                </div>
              </div>
            )}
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
