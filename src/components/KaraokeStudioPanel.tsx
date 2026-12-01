import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Brain,
  Check,
  Copy,
  Download,
  Edit3,
  FileUp,
  Filter,
  GitMerge,
  Mic,
  Pencil,
  Play,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type { LoadedAudioTrack } from '../game/audioEngine';
import { getTrackVocalRadar, getTrackVocalRadarAsync, hasCachedVocalRadar } from '../game/karaokeCache';
import { averageKaraokeCharts } from '../game/karaokeConsensus';
import {
  BUILTIN_KARAOKE_LYRICS,
  applyLyricsToKaraokeChart,
  autoGenerateKaraokeChart,
  computeKaraokeDifficulty,
  midiToNoteName,
  parseKaraokeLyricsText,
  snapKaraokeChart,
} from '../game/karaokePitch';
import {
  downloadKaraokeChartJson,
  parseKaraokeChartJson,
  type BestScoreRecord,
  type SavedKaraokeRecord,
} from '../game/storage';
import type {
  GameConfig,
  HubSection,
  KaraokeChart,
  KaraokeDifficulty,
  VocalRadarData,
} from '../game/types';
import { KaraokeNeuralPanel } from './KaraokeNeuralPanel';

interface KaraokeStudioPanelProps {
  section?: HubSection;
  onChangeSection?: (s: HubSection) => void;
  activeTrack: LoadedAudioTrack;
  savedKaraokeCharts: SavedKaraokeRecord[];
  bestScores: Record<string, BestScoreRecord>;
  config: GameConfig;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onPlayKaraoke: (chart: KaraokeChart, title: string, bestKey: string) => void;
  onStartLiveKaraoke: (chart: KaraokeChart, title: string) => void;
  onSaveKaraoke: (name: string, chart: KaraokeChart) => void;
  onRenameKaraoke?: (id: string, nextName: string) => void;
  onDuplicateKaraoke?: (id: string) => void;
  onDeleteKaraoke: (id: string) => void;
  onOpenEditor?: (chart: KaraokeChart, title: string, savedId?: string) => void;
}

interface KaraokeEntry {
  id: string;
  kind: 'auto' | 'saved';
  title: string;
  subtitle: string;
  chart: KaraokeChart;
  diff: KaraokeDifficulty;
  bestKey: string;
  savedId?: string;
  matchesTrack: boolean;
}

const PRESET_SENSITIVITIES = [
  { id: 'easy', label: 'Лёгкий вокал', sens: 0.35 },
  { id: 'normal', label: 'Основной', sens: 0.58 },
  { id: 'hard', label: 'Подробный', sens: 0.78 },
  { id: 'expert', label: 'Эксперт YIN', sens: 0.94 },
] as const;

export function KaraokeStudioPanel({
  section = 'select',
  onChangeSection,
  activeTrack,
  savedKaraokeCharts,
  bestScores,
  config,
  onUpdateConfig,
  onPlayKaraoke,
  onStartLiveKaraoke,
  onSaveKaraoke,
  onRenameKaraoke,
  onDuplicateKaraoke,
  onDeleteKaraoke,
  onOpenEditor,
}: KaraokeStudioPanelProps) {
  const [vocalRadar, setVocalRadar] = useState<VocalRadarData | null>(() =>
    hasCachedVocalRadar(activeTrack) ? getTrackVocalRadar(activeTrack) : null
  );
  const [radarProgress, setRadarProgress] = useState<number>(vocalRadar ? 1 : 0);

  useEffect(() => {
    if (hasCachedVocalRadar(activeTrack)) {
      setVocalRadar(getTrackVocalRadar(activeTrack));
      setRadarProgress(1);
      return;
    }
    let cancelled = false;
    setVocalRadar(null);
    setRadarProgress(0.05);
    void getTrackVocalRadarAsync(activeTrack, (p) => {
      if (!cancelled) setRadarProgress(p);
    }).then((data) => {
      if (!cancelled) {
        setVocalRadar(data);
        setRadarProgress(1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTrack]);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'stars' | 'phrases' | 'name'>('stars');
  const [selectedEntryId, setSelectedEntryId] = useState('auto-normal');
  const [importError, setImportError] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [lyricsText, setLyricsText] = useState(() => {
    const preset = activeTrack.spec.preset;
    const pool = (preset && BUILTIN_KARAOKE_LYRICS[preset]) || [
      'Свет в но чи зо вёт впе рёд сквозь ритм ог ней',
    ];
    return pool.join(' ');
  });
  const [lyricsNotice, setLyricsNotice] = useState('');

  // Auto-Chart & Beat-Snap state
  const [autoSens, setAutoSens] = useState(0.62);
  const [snapMaxMs, setSnapMaxMs] = useState(30);
  const [snapActive, setSnapActive] = useState(true);

  // Consensus state
  const [selectedConsensusIds, setSelectedConsensusIds] = useState<string[]>([
    'auto-normal',
    'auto-hard',
  ]);
  const [mergeWindowMs, setMergeWindowMs] = useState(110);
  const [minAgreement, setMinAgreement] = useState(2);
  const [consensusNotice, setConsensusNotice] = useState('');

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const customLyrics = useMemo(() => parseKaraokeLyricsText(lyricsText), [lyricsText]);
  const onlyActiveTrack = Boolean(config.onlyActiveTrackFilter);

  const entries = useMemo<KaraokeEntry[]>(() => {
    const autoEntries: KaraokeEntry[] = vocalRadar
      ? PRESET_SENSITIVITIES.map((p) => {
          const chart = autoGenerateKaraokeChart(
            activeTrack.spec,
            vocalRadar,
            p.sens,
            customLyrics
          );
          const diff = computeKaraokeDifficulty(chart);
          return {
            id: `auto-${p.id}`,
            kind: 'auto',
            title: `${activeTrack.spec.name} · ${p.label}`,
            subtitle: `${diff.phraseCount} фраз · ${midiToNoteName(diff.minMidi)}–${midiToNoteName(diff.maxMidi)} · ${diff.goldenCount}★`,
            chart,
            diff,
            bestKey: `karaoke_auto_${activeTrack.spec.id}_${p.id}`,
            matchesTrack: true,
          };
        })
      : [];

    const savedEntries: KaraokeEntry[] = savedKaraokeCharts.map((rec) => {
      const diff = computeKaraokeDifficulty(rec.chart);
      return {
        id: `saved-${rec.id}`,
        kind: 'saved',
        title: rec.name,
        subtitle: `${diff.phraseCount} фраз · ${midiToNoteName(diff.minMidi)}–${midiToNoteName(diff.maxMidi)} · ${diff.goldenCount}★`,
        chart: rec.chart,
        diff,
        bestKey: rec.id,
        savedId: rec.id,
        matchesTrack: rec.chart.track.id === activeTrack.spec.id,
      };
    });

    const q = searchQuery.trim().toLowerCase();
    const list = [...savedEntries, ...autoEntries].filter((e) => {
      if (onlyActiveTrack && !e.matchesTrack) return false;
      if (!q) return true;
      return (
        e.title.toLowerCase().includes(q) ||
        e.chart.track.name.toLowerCase().includes(q) ||
        e.diff.tier.toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      if (a.matchesTrack !== b.matchesTrack) return a.matchesTrack ? -1 : 1;
      if (sortBy === 'stars') return a.diff.stars - b.diff.stars;
      if (sortBy === 'phrases') return b.diff.phraseCount - a.diff.phraseCount;
      return a.title.localeCompare(b.title);
    });
    return list;
  }, [activeTrack.spec, vocalRadar, customLyrics, savedKaraokeCharts, searchQuery, sortBy, onlyActiveTrack]);

  const activeEntry =
    entries.find((e) => e.id === selectedEntryId) ??
    entries.find((e) => e.id === 'auto-normal') ??
    entries[0] ??
    null;

  // Auto-Chart + Optional Vocal Beat-Snap preview
  const autoSnappedPreview = useMemo(() => {
    if (!vocalRadar) return null;
    const raw = autoGenerateKaraokeChart(activeTrack.spec, vocalRadar, autoSens, customLyrics);
    if (!snapActive) return { chart: raw, movedCount: 0 };
    return snapKaraokeChart(raw, activeTrack.grid, snapMaxMs);
  }, [activeTrack.spec, activeTrack.grid, vocalRadar, autoSens, snapActive, snapMaxMs, customLyrics]);

  const autoSnappedDiff = useMemo(
    () => (autoSnappedPreview ? computeKaraokeDifficulty(autoSnappedPreview.chart) : null),
    [autoSnappedPreview]
  );

  const consensusSourceCharts = useMemo(() => {
    const map = new Map(entries.map((e) => [e.id, e.chart]));
    const selected: KaraokeChart[] = [];
    for (const id of selectedConsensusIds) {
      const ch = map.get(id);
      if (ch && ch.notes.length > 0) selected.push(ch);
    }
    return selected;
  }, [entries, selectedConsensusIds]);

  const consensusResult = useMemo(() => {
    if (consensusSourceCharts.length === 0) return null;
    return averageKaraokeCharts(consensusSourceCharts, {
      mergeWindowMs,
      minAgreement: Math.min(minAgreement, consensusSourceCharts.length),
    });
  }, [consensusSourceCharts, mergeWindowMs, minAgreement]);

  const octaveFree = config.karaokeOctaveFree ?? true;
  const transpose = config.karaokeTranspose ?? 0;
  const playbackRate = config.playbackRate ?? 1.0;
  const vocalCut = Boolean(config.karaokeVocalCut);
  const guideVol = config.karaokeGuideVolume ?? 0.3;

  return (
    <div className="space-y-5">
      {!vocalRadar && (
        <div
          data-testid="vocal-worker-progress"
          className="rounded-2xl border border-[#51DED1]/40 bg-[#0F1B2C] p-4 space-y-2"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-[#51DED1]">
            <span>Анализ вокального контура YIN f0 (в фоновом Web Worker)…</span>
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

      {section === 'neural' && (
        <KaraokeNeuralPanel
          activeTrack={activeTrack}
          vocalRadar={vocalRadar}
          savedKaraokeCharts={savedKaraokeCharts}
          customLyrics={customLyrics}
          onPlayKaraoke={onPlayKaraoke}
          onSaveKaraoke={onSaveKaraoke}
        />
      )}

      {section === 'consensus' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4 lg:col-span-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                  Вокальный Auto-Chart + Beat-Snap
                </h3>
                <p className="text-xs text-[#92A1BD]">
                  Автовыделение мелодических фраз по YIN f0 с привязкой слогов к атакам трека
                </p>
              </div>
              <Wand2 className="h-4 w-4 text-[#51DED1]" />
            </div>

            <div className="space-y-3 rounded-xl border border-[#23304C] bg-[#0B101E] p-4">
              <div>
                <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                  <span>Чувствительность фраз (YIN)</span>
                  <span className="font-mono-tabular text-[#51DED1]">{autoSens.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  value={autoSens}
                  onChange={(e) => setAutoSens(Number(e.target.value))}
                  aria-label="Чувствительность вокального авточарта"
                  className="w-full accent-[#51DED1]"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs text-[#CBD5E1]">
                  <input
                    type="checkbox"
                    checked={snapActive}
                    onChange={(e) => setSnapActive(e.target.checked)}
                    className="accent-[#FFCD6F]"
                  />
                  Включить Beat-Snap к транзиентам
                </label>
                <span className="font-mono-tabular text-xs text-[#FFCD6F]">±{snapMaxMs} ms</span>
              </div>

              {snapActive && (
                <input
                  type="range"
                  min={10}
                  max={60}
                  step={5}
                  value={snapMaxMs}
                  onChange={(e) => setSnapMaxMs(Number(e.target.value))}
                  aria-label="Окно Beat-Snap для караоке"
                  className="w-full accent-[#FFCD6F]"
                />
              )}
            </div>

            {autoSnappedPreview && autoSnappedDiff && (
              <>
                <div className="grid grid-cols-3 gap-2.5 text-center font-mono-tabular text-xs">
                  <div className="rounded-xl bg-[#0B101E] p-2.5">
                    <div className="text-[10px] text-[#7E8EAC]">Фраз</div>
                    <div className="text-base font-bold text-[#EBF1FD]">{autoSnappedDiff.phraseCount}</div>
                  </div>
                  <div className="rounded-xl bg-[#0B101E] p-2.5">
                    <div className="text-[10px] text-[#7E8EAC]">Сдвинуто Snap</div>
                    <div className="text-base font-bold text-[#FFCD6F]">
                      {autoSnappedPreview.movedCount}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#0B101E] p-2.5">
                    <div className="text-[10px] text-[#7E8EAC]">Диапазон</div>
                    <div className="text-base font-bold text-[#51DED1]">
                      {midiToNoteName(autoSnappedDiff.minMidi)}–{midiToNoteName(autoSnappedDiff.maxMidi)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      onPlayKaraoke(
                        autoSnappedPreview.chart,
                        `${activeTrack.spec.name} · Auto+Snap`,
                        `karaoke_autosnap_${activeTrack.spec.id}`
                      )
                    }
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-2.5 text-xs font-bold text-[#080B13]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Спеть Auto-Chart
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveKaraoke(
                        `${activeTrack.spec.name} · Vocal Auto+Snap`,
                        autoSnappedPreview.chart
                      );
                      setConsensusNotice('Auto+Snap караоке-карта сохранена!');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-4 py-2.5 text-xs font-semibold text-[#EBF1FD]"
                  >
                    <Save className="h-3.5 w-3.5 text-[#A88DFF]" />
                    Сохранить
                  </button>
                </div>
              </>
            )}
          </section>

          <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4 lg:col-span-7">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-[#EBF1FD]">
                  Усреднение вокальных дублей (Vocal Consensus)
                </h3>
                <p className="text-xs text-[#92A1BD]">
                  Выберите 2+ вокальных карт (живые дубли и/или авторазметки) для кворума и медианной высоты тона
                </p>
              </div>
              <GitMerge className="h-4 w-4 text-[#FFCD6F]" />
            </div>

            <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
              {entries
                .filter((e) => e.matchesTrack)
                .map((e) => {
                  const checked = selectedConsensusIds.includes(e.id);
                  return (
                    <label
                      key={e.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#24314E] bg-[#0B101E] px-3.5 py-2 text-xs text-[#EBF1FD]"
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(ev) =>
                            setSelectedConsensusIds((prev) =>
                              ev.target.checked ? [...prev, e.id] : prev.filter((x) => x !== e.id)
                            )
                          }
                          className="accent-[#FFCD6F]"
                        />
                        <span className="font-semibold">{e.title}</span>
                      </span>
                      <span className="font-mono-tabular text-[#8E9EBA]">
                        {e.diff.phraseCount} фраз · ★{e.diff.stars.toFixed(1)}
                      </span>
                    </label>
                  );
                })}
            </div>

            <div className="grid gap-4 sm:grid-cols-2 rounded-xl border border-[#23304C] bg-[#0B101E] p-3.5">
              <div>
                <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                  <span>Окно кластеризации фраз</span>
                  <span className="font-mono-tabular text-[#FFCD6F]">±{mergeWindowMs} ms</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={220}
                  step={10}
                  value={mergeWindowMs}
                  onChange={(e) => setMergeWindowMs(Number(e.target.value))}
                  aria-label="Окно кластеризации вокала"
                  className="w-full accent-[#FFCD6F]"
                />
              </div>
              <div>
                <div className="mb-1 flex justify-between text-xs text-[#92A1BD]">
                  <span>Мин. кворум дублей</span>
                  <span className="font-mono-tabular text-[#51DED1]">
                    {Math.min(minAgreement, Math.max(1, consensusSourceCharts.length))} /{' '}
                    {consensusSourceCharts.length}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={Math.max(1, consensusSourceCharts.length)}
                  step={1}
                  value={Math.min(minAgreement, Math.max(1, consensusSourceCharts.length))}
                  onChange={(e) => setMinAgreement(Number(e.target.value))}
                  aria-label="Минимальный кворум вокальных дублей"
                  className="w-full accent-[#51DED1]"
                />
              </div>
            </div>

            {consensusResult && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FFCD6F]/40 bg-[#141A2C] p-3.5">
                <div className="font-mono-tabular text-xs space-y-0.5">
                  <div className="font-bold text-[#EBF1FD]">
                    Итого: {consensusResult.keptNotes} опорных фраз · Согласие{' '}
                    {Math.round(consensusResult.consensusRatio * 100)}%
                  </div>
                  <div className="text-[#92A1BD]">
                    Ср. разброс тайминга: ±{consensusResult.avgTimingSpreadMs.toFixed(1)} ms
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onPlayKaraoke(
                        consensusResult.chart,
                        `${activeTrack.spec.name} · Vocal Consensus`,
                        `karaoke_consensus_${activeTrack.spec.id}`
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFCD6F] px-3.5 py-2 text-xs font-bold text-[#080B13]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Спеть
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onSaveKaraoke(
                        `${activeTrack.spec.name} · Vocal Consensus (${consensusResult.inputCount})`,
                        consensusResult.chart
                      );
                      setConsensusNotice('Усреднённая караоке-карта сохранена в библиотеку!');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-2 text-xs font-semibold text-[#EBF1FD]"
                  >
                    <Save className="h-3.5 w-3.5 text-[#51DED1]" />
                    Сохранить
                  </button>
                </div>
              </div>
            )}

            {consensusNotice && (
              <div className="text-xs font-semibold text-[#51DED1]">{consensusNotice}</div>
            )}
          </section>
        </div>
      )}

      {section === 'select' && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* LEFT 5 COLS: Active Karaoke Map + Vocal Settings + Lyrics */}
          <div className="min-w-0 space-y-5 lg:col-span-5">
            {activeEntry && (
              <section
                className="relative overflow-hidden rounded-2xl border bg-[#111728] p-5 shadow-xl"
                style={{
                  borderColor: `${activeEntry.diff.tierColor}66`,
                  boxShadow: `0 0 32px -12px ${activeEntry.diff.tierColor}45`,
                }}
              >
                <div
                  className="absolute inset-y-0 left-0 w-1.5"
                  style={{ backgroundColor: activeEntry.diff.tierColor }}
                />
                <div className="pl-2 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="font-mono-tabular rounded-md px-2 py-0.5 text-[11px] font-bold uppercase text-[#080B13]"
                          style={{ backgroundColor: activeEntry.diff.tierColor }}
                        >
                          {activeEntry.diff.tier}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono-tabular text-sm font-bold text-[#FFCD6F]">
                          <Star className="h-3.5 w-3.5 fill-current" />
                          {activeEntry.diff.stars.toFixed(2)}★
                        </span>
                        <span className="font-mono-tabular text-xs text-[#92A1BD]">
                          {midiToNoteName(activeEntry.diff.minMidi)}–
                          {midiToNoteName(activeEntry.diff.maxMidi)}
                        </span>
                      </div>
                      <h3 className="mt-1.5 break-words font-display text-lg font-bold text-[#EBF1FD]">
                        {activeEntry.title}
                      </h3>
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

                  <div className="grid grid-cols-3 gap-2 text-center font-mono-tabular text-xs">
                    <div className="rounded-lg bg-[#0B101E] p-2">
                      <div className="text-[10px] text-[#7E8EAC]">Фраз</div>
                      <div className="font-bold text-[#51DED1]">{activeEntry.diff.phraseCount}</div>
                    </div>
                    <div className="rounded-lg bg-[#0B101E] p-2">
                      <div className="text-[10px] text-[#7E8EAC]">Golden 2x</div>
                      <div className="font-bold text-[#FFCD6F]">{activeEntry.diff.goldenCount}</div>
                    </div>
                    <div className="rounded-lg bg-[#0B101E] p-2">
                      <div className="text-[10px] text-[#7E8EAC]">Темп фраз</div>
                      <div className="font-bold text-[#A88DFF]">
                        {activeEntry.diff.notesPerMin.toFixed(0)}/мин
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      data-testid="karaoke-start-play"
                      onClick={() =>
                        onPlayKaraoke(activeEntry.chart, activeEntry.title, activeEntry.bestKey)
                      }
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-3 text-sm font-bold text-[#080B13] shadow-lg hover:brightness-105"
                    >
                      <Play className="h-4 w-4 fill-current" />
                      Петь сейчас
                    </button>
                    <button
                      type="button"
                      data-testid="karaoke-start-record"
                      onClick={() =>
                        onStartLiveKaraoke(activeEntry.chart, `${activeTrack.spec.name} · Live-вокал`)
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#FFCD6F]/60 bg-[#171D31] px-4 py-3 text-xs font-bold text-[#FFCD6F] hover:bg-[#1E2740]"
                    >
                      <Mic className="h-4 w-4" />
                      Live-дозапись
                    </button>
                    {onOpenEditor && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenEditor(activeEntry.chart, activeEntry.title, activeEntry.savedId)
                        }
                        title="Открыть в Piano-Roll редакторе"
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-3.5 py-3 text-xs font-semibold text-[#A88DFF] hover:border-[#A88DFF]"
                      >
                        <Edit3 className="h-4 w-4" />
                        Редактор
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Vocal Playback Preferences */}
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-3">
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-[#92A1BD]">
                Настройки вокала и практики
              </h3>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[#EBF1FD]">Октавная свобода</div>
                  <div className="text-[11px] text-[#7E8EAC]">
                    Засчитывать чистую ноту в любой удобной октаве
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ karaokeOctaveFree: !octaveFree })}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                    octaveFree ? 'bg-[#51DED1] text-[#080B13]' : 'bg-[#1D2842] text-[#CBD5E1]'
                  }`}
                >
                  {octaveFree ? 'Вкл' : 'Точная'}
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[#EBF1FD]">Минусовка (Vocal Cut)</div>
                  <div className="text-[11px] text-[#7E8EAC]">
                    Подавление центрального вокала в стереотреках (L−R)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ karaokeVocalCut: !vocalCut })}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                    vocalCut ? 'bg-[#FF9EB4] text-[#080B13]' : 'bg-[#1D2842] text-[#CBD5E1]'
                  }`}
                >
                  {vocalCut ? 'Минус' : 'Оригинал'}
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="font-semibold text-[#EBF1FD]">Тональность</span>
                    <span className="font-mono-tabular font-bold text-[#FFCD6F]">
                      {transpose >= 0 ? `+${transpose}` : transpose} st
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={transpose}
                    onChange={(e) => onUpdateConfig({ karaokeTranspose: Number(e.target.value) })}
                    aria-label="Транспонирование караоке"
                    className="w-full accent-[#FFCD6F]"
                  />
                </div>

                <div className="rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2.5">
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="font-semibold text-[#EBF1FD]">Гид-мелодия</span>
                    <span className="font-mono-tabular font-bold text-[#51DED1]">
                      {Math.round(guideVol * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.8}
                    step={0.05}
                    value={guideVol}
                    onChange={(e) => onUpdateConfig({ karaokeGuideVolume: Number(e.target.value) })}
                    aria-label="Громкость гид-мелодии"
                    className="w-full accent-[#51DED1]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#23304C] bg-[#0B101E] px-3.5 py-2 text-xs">
                <span className="font-semibold text-[#EBF1FD]">Темп практики</span>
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
            </section>

            {/* Lyrics Editor */}
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold uppercase tracking-wider text-[#92A1BD]">
                  Слоги и текст песни
                </h3>
                <span className="font-mono-tabular text-[11px] text-[#7E8EAC]">
                  {customLyrics.length} слогов
                </span>
              </div>
              <textarea
                rows={3}
                value={lyricsText}
                onChange={(e) => setLyricsText(e.target.value)}
                aria-label="Текст и слоги для караоке"
                placeholder="Вводите слова или слоги через пробел..."
                className="w-full rounded-xl border border-[#2B3B5C] bg-[#0B101E] p-3 text-xs leading-relaxed text-[#EBF1FD] focus:border-[#51DED1] focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={!activeEntry}
                  onClick={() => {
                    if (!activeEntry) return;
                    const withLyrics = applyLyricsToKaraokeChart(activeEntry.chart, lyricsText);
                    onSaveKaraoke(`${activeEntry.title} (Текст)`, withLyrics);
                    setLyricsNotice('Текст привязан к нотам и сохранён!');
                    window.setTimeout(() => setLyricsNotice(''), 2500);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-3 py-1.5 text-xs font-semibold text-[#51DED1] hover:border-[#51DED1]/60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Применить к активной карте
                </button>
                {lyricsNotice && <span className="text-xs text-[#51DED1]">{lyricsNotice}</span>}
              </div>
            </section>
          </div>

          {/* RIGHT 7 COLS: Karaoke Navigator + Creation Tools */}
          <div className="min-w-0 space-y-5 lg:col-span-7">
            <section className="rounded-2xl border border-[#24314E] bg-[#111728] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-lg font-bold text-[#EBF1FD]">
                    Навигатор караоке-карт · Star Rating (★)
                  </h3>
                  <p className="text-xs text-[#92A1BD]">
                    Вокальные партии по контуру YIN f0, нейросети или живой записи микрофоном/клавишами
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[#7E8EAC]" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Поиск партии..."
                      aria-label="Поиск вокальной партии"
                      className="h-9 w-36 rounded-lg border border-[#2B3B5C] bg-[#0B101E] pr-2.5 pl-8 text-xs text-[#EBF1FD] placeholder-[#64748B] focus:border-[#51DED1] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ onlyActiveTrackFilter: !onlyActiveTrack })}
                    title="Фильтровать по выбранному треку"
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
                      setSortBy((p) => (p === 'stars' ? 'phrases' : p === 'phrases' ? 'name' : 'stars'))
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#0B101E] px-2.5 text-xs font-semibold text-[#CBD5E1]"
                  >
                    <ArrowUpDown className="h-3.5 w-3.5 text-[#51DED1]" />
                    {sortBy === 'stars' ? 'По ★' : sortBy === 'phrases' ? 'По фразам' : 'По имени'}
                  </button>

                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#EBF1FD]"
                  >
                    <FileUp className="h-3.5 w-3.5 text-[#51DED1]" />
                    JSON
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      try {
                        const text = await file.text();
                        const parsed = parseKaraokeChartJson(JSON.parse(text));
                        onSaveKaraoke(file.name.replace(/\.json$/i, ''), parsed);
                        setImportError('');
                      } catch (err) {
                        setImportError(err instanceof Error ? err.message : 'Ошибка импорта JSON');
                      }
                    }}
                  />
                </div>
              </div>

              {importError && <p className="text-xs text-[#FF718B]">{importError}</p>}

              <div className="max-h-[410px] space-y-2.5 overflow-y-auto pr-1.5">
                {entries.map((entry) => {
                  const isSelected = activeEntry?.id === entry.id;
                  const best = bestScores[entry.bestKey];
                  const tierColor = entry.diff.tierColor;
                  const isRenaming = entry.savedId && renamingId === entry.savedId;
                  return (
                    <div
                      key={entry.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-all ${
                        isSelected
                          ? 'bg-[#16223A] ring-1 ring-inset ring-white/15'
                          : 'border-[#222F4D] bg-[#0C111E] hover:border-[#3A4E7A] hover:bg-[#11192D]'
                      }`}
                      style={
                        isSelected
                          ? {
                              borderColor: tierColor,
                              boxShadow: `0 0 22px -10px ${tierColor}88`,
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
                                onRenameKaraoke?.(entry.savedId, renameDraft);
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
                              if (entry.savedId) onRenameKaraoke?.(entry.savedId, renameDraft);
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
                          onClick={() => setSelectedEntryId(entry.id)}
                          onDoubleClick={() =>
                            onPlayKaraoke(entry.chart, entry.title, entry.bestKey)
                          }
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
                              ★ {entry.diff.stars.toFixed(1)}
                            </span>
                            <span className="text-[10px] font-semibold text-[#CBD5E1]">
                              {entry.diff.phraseCount}ф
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
                              {entry.subtitle}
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
                          onClick={() => onPlayKaraoke(entry.chart, entry.title, entry.bestKey)}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#51DED1] px-3 text-xs font-bold text-[#080B13]"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          Петь
                        </button>
                        {onOpenEditor && (
                          <button
                            type="button"
                            onClick={() => onOpenEditor(entry.chart, entry.title, entry.savedId)}
                            title="Редактировать в Piano-Roll"
                            aria-label={`Редактировать ${entry.title}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A88DFF] hover:border-[#A88DFF]/70"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {entry.kind === 'saved' && entry.savedId && (
                          <>
                            <button
                              type="button"
                              onClick={() => onStartLiveKaraoke(entry.chart, entry.title)}
                              title="Дописать в Live"
                              aria-label={`Дописать ${entry.title}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#FFCD6F]"
                            >
                              <Mic className="h-3.5 w-3.5" />
                            </button>
                            {onRenameKaraoke && (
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
                            )}
                            {onDuplicateKaraoke && (
                              <button
                                type="button"
                                onClick={() => onDuplicateKaraoke(entry.savedId!)}
                                title="Дублировать"
                                aria-label={`Дублировать ${entry.title}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1] hover:text-[#51DED1]"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => downloadKaraokeChartJson(entry.chart, entry.title)}
                              aria-label={`Экспорт ${entry.title}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#A7B5D1]"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteKaraoke(entry.savedId!)}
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

            {/* Creation Strip */}
            <section className="grid gap-3 sm:grid-cols-3">
              <button
                type="button"
                onClick={() =>
                  onStartLiveKaraoke(
                    {
                      schema_version: 1,
                      kind: 'karaoke',
                      time_unit: 'seconds',
                      track: activeTrack.spec,
                      notes: [],
                      metadata: { octave_free: true, transpose_semitones: 0 },
                    },
                    `${activeTrack.spec.name} · Чистый Live-вокал`
                  )
                }
                className="flex flex-col justify-between rounded-2xl border border-[#FFCD6F]/50 bg-[#151A2B] p-4 text-left hover:border-[#FFCD6F]"
              >
                <Mic className="h-4 w-4 text-[#FFCD6F]" />
                <div className="mt-2.5">
                  <div className="text-sm font-bold text-[#EBF1FD]">Live-разметка вокала</div>
                  <div className="text-[11px] text-[#CBD5E1]">
                    Напевайте в микрофон или играйте нотами клавиш с перемоткой −5s
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onChangeSection?.('consensus')}
                className="flex flex-col justify-between rounded-2xl border border-[#2B3B5C] bg-[#111728] p-4 text-left hover:border-[#51DED1]"
              >
                <GitMerge className="h-4 w-4 text-[#51DED1]" />
                <div className="mt-2.5">
                  <div className="text-sm font-bold text-[#EBF1FD]">Auto-Chart и Консенсус</div>
                  <div className="text-[11px] text-[#92A1BD]">
                    YIN авторазметка, Beat-Snap и усреднение нескольких дублей
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onChangeSection?.('neural')}
                className="flex flex-col justify-between rounded-2xl border border-[#2B3B5C] bg-[#111728] p-4 text-left hover:border-[#A88DFF]"
              >
                <Brain className="h-4 w-4 text-[#A88DFF]" />
                <div className="mt-2.5">
                  <div className="text-sm font-bold text-[#EBF1FD]">Вокальная нейросеть</div>
                  <div className="text-[11px] text-[#92A1BD]">
                    Обучение VocalPitchCRNN и генерация карт P(sing)/P(golden)
                  </div>
                </div>
              </button>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
