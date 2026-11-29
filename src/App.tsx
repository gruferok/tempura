import { useCallback, useEffect, useMemo, useState } from 'react';
import { BeatSnapStage } from './components/BeatSnapStage';
import { CalibrationStage } from './components/CalibrationStage';
import { PlaytestStage } from './components/PlaytestStage';
import { ResultsModal } from './components/ResultsModal';
import { StudioHub } from './components/StudioHub';
import { TitleScreen } from './components/TitleScreen';
import {
  BUILTIN_TRACKS,
  buildLoadedSyntheticTrack,
  decodeUserAudioFile,
  type LoadedAudioTrack,
} from './game/audioEngine';
import { generateDemoChart } from './game/chart';
import { useFullscreen } from './game/fullscreen';
import {
  deleteChartRecord,
  loadBestScores,
  loadConfig,
  loadSavedCharts,
  saveChartRecord,
  saveConfig,
  updateBestScore,
  type BestScoreRecord,
  type SavedChartRecord,
} from './game/storage';
import type { AppScreen, Chart, GameConfig, RunSummary, TrackSpec } from './game/types';

export default function App() {
  const [config, setConfig] = useState<GameConfig>(() => loadConfig());
  const [savedCharts, setSavedCharts] = useState<SavedChartRecord[]>(() => loadSavedCharts());
  const [bestScores, setBestScores] = useState<Record<string, BestScoreRecord>>(() =>
    loadBestScores()
  );

  // Lazy-build initial synthetic track once
  const [activeTrack, setActiveTrack] = useState<LoadedAudioTrack>(() =>
    buildLoadedSyntheticTrack(BUILTIN_TRACKS[0])
  );
  const [uploadError, setUploadError] = useState('');

  // Check ?autostart=1
  const autostart = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('autostart') === '1';
  }, []);

  const initialDemoChart = useMemo(
    () => generateDemoChart(activeTrack.spec, 4),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [screen, setScreen] = useState<AppScreen>(autostart ? 'playing' : 'title');
  const [playMode, setPlayMode] = useState<'play' | 'record'>('play');
  const [activeChart, setActiveChart] = useState<Chart>(initialDemoChart);
  const [activeChartTitle, setActiveChartTitle] = useState<string>(
    `${BUILTIN_TRACKS[0].name} · Demo 4K`
  );
  const [activeBestKey, setActiveBestKey] = useState<string>(
    `demo_${BUILTIN_TRACKS[0].id}_4K`
  );
  const [playTrack, setPlayTrack] = useState<LoadedAudioTrack>(activeTrack);
  const [recordInitialLane, setRecordInitialLane] = useState<number | null>(null);
  const [lastSummary, setLastSummary] = useState<RunSummary | null>(null);
  const [autoOffsetApplied, setAutoOffsetApplied] = useState(false);
  const [fullscreenNotice, setFullscreenNotice] = useState('');

  useFullscreen({
    bindHotkey: true,
    onNotice: (msg) => {
      setFullscreenNotice(msg);
      window.setTimeout(() => setFullscreenNotice(''), 2800);
    },
  });

  // Mirror state to document.body.dataset.state
  useEffect(() => {
    if (screen !== 'playing' && screen !== 'paused') {
      document.body.dataset.state = screen;
    }
  }, [screen]);

  const handleUpdateConfig = useCallback((patch: Partial<GameConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveConfig(next);
      return next;
    });
  }, []);

  const handleSelectBuiltinTrack = useCallback((spec: TrackSpec) => {
    setUploadError('');
    setActiveTrack(buildLoadedSyntheticTrack(spec));
  }, []);

  const handleUploadAudio = useCallback(async (file: File) => {
    setUploadError('');
    try {
      const loaded = await decodeUserAudioFile(file);
      setActiveTrack(loaded);
      setScreen('hub');
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Не удалось декодировать аудиофайл.'
      );
      setScreen('hub');
    }
  }, []);

  const startDemoOnTrack = useCallback(
    (track: LoadedAudioTrack, lanes = 4) => {
      const demo = generateDemoChart(track.spec, lanes);
      setPlayTrack(track);
      setActiveChart(demo);
      setActiveChartTitle(`${track.spec.name} · Demo ${lanes}K`);
      setActiveBestKey(`demo_${track.spec.id}_${lanes}K`);
      setPlayMode('play');
      setLastSummary(null);
      setAutoOffsetApplied(false);
      setScreen('playing');
    },
    []
  );

  const handleStartFromTitle = useCallback(() => {
    startDemoOnTrack(activeTrack, 4);
  }, [activeTrack, startDemoOnTrack]);

  const handlePlaySavedChart = useCallback(
    (chart: Chart, title: string, bestKey: string) => {
      let targetTrack = activeTrack;
      if (chart.track.id !== activeTrack.spec.id) {
        const builtin = BUILTIN_TRACKS.find((t) => t.id === chart.track.id);
        if (builtin) {
          targetTrack = buildLoadedSyntheticTrack(builtin);
          setActiveTrack(targetTrack);
        } else if (chart.track.kind === 'synthetic') {
          targetTrack = buildLoadedSyntheticTrack(chart.track);
          setActiveTrack(targetTrack);
        }
      }
      setPlayTrack(targetTrack);
      setActiveChart(chart);
      setActiveChartTitle(title);
      setActiveBestKey(bestKey);
      setPlayMode('play');
      setLastSummary(null);
      setAutoOffsetApplied(false);
      setScreen('playing');
    },
    [activeTrack]
  );

  const handleStartLiveMapper = useCallback(
    (
      keys: string[],
      options?: { initialLane?: number | null; existingChart?: Chart; title?: string }
    ) => {
      const existing = options?.existingChart;
      let targetTrack = activeTrack;
      if (existing && existing.track.id !== activeTrack.spec.id) {
        const builtin = BUILTIN_TRACKS.find((t) => t.id === existing.track.id);
        if (builtin) {
          targetTrack = buildLoadedSyntheticTrack(builtin);
          setActiveTrack(targetTrack);
        } else if (existing.track.kind === 'synthetic') {
          targetTrack = buildLoadedSyntheticTrack(existing.track);
          setActiveTrack(targetTrack);
        }
      }
      const baseChart: Chart = existing
        ? {
            ...existing,
            notes: existing.notes.map((n) => ({ ...n })),
            keys: [...existing.keys],
            metadata: { ...existing.metadata },
          }
        : {
            schema_version: 1,
            time_unit: 'seconds',
            track: targetTrack.spec,
            lanes: keys.length,
            keys: [...keys],
            notes: [],
            metadata: {},
          };
      setPlayTrack(targetTrack);
      setActiveChart(baseChart);
      setActiveChartTitle(
        options?.title
          ? `${options.title} (Live)`
          : `${targetTrack.spec.name} · Live ${baseChart.lanes}K`
      );
      setRecordInitialLane(options?.initialLane ?? null);
      setPlayMode('record');
      setLastSummary(null);
      setScreen('playing');
    },
    [activeTrack]
  );

  const handleFinishedPlay = useCallback(
    (summary: RunSummary, overdubChart: Chart | null) => {
      if (overdubChart) {
        const updated = saveChartRecord(
          `${activeChartTitle} (Overdub)`,
          overdubChart
        );
        setSavedCharts(updated);
      }
      const { bests, isNewBest } = updateBestScore(activeBestKey, {
        score: summary.score,
        accuracy: summary.accuracy,
        maxCombo: summary.maxCombo,
        grade: summary.letterGrade,
      });
      setBestScores(bests);
      setLastSummary({ ...summary, isNewBest });
      setScreen('gameover');
    },
    [activeBestKey, activeChartTitle]
  );

  const handleSaveRecordedChart = useCallback((name: string, chart: Chart) => {
    const updated = saveChartRecord(name, chart);
    setSavedCharts(updated);
  }, []);

  const handleDeleteChart = useCallback((id: string) => {
    setSavedCharts(deleteChartRecord(id));
  }, []);

  const demoBestKey = `demo_${BUILTIN_TRACKS[0].id}_4K`;

  return (
    <main className="min-h-dvh w-full bg-[#0B0F1A] text-[#EBF1FD]">
      {screen === 'title' && (
        <TitleScreen
          onStartDemo={handleStartFromTitle}
          onOpenStudio={() => setScreen('hub')}
          onUploadFile={handleUploadAudio}
          bestDemoScore={bestScores[demoBestKey]?.score}
        />
      )}

      {screen === 'hub' && (
        <StudioHub
          activeTrack={activeTrack}
          savedCharts={savedCharts}
          bestScores={bestScores}
          config={config}
          onSelectBuiltinTrack={handleSelectBuiltinTrack}
          onUploadAudio={handleUploadAudio}
          onPlayDemo={(lanes) => startDemoOnTrack(activeTrack, lanes)}
          onPlaySavedChart={handlePlaySavedChart}
          onStartLiveMapper={handleStartLiveMapper}
          onOpenBeatSnap={() => setScreen('beat_snap')}
          onOpenCalibration={() => setScreen('calibration')}
          onImportChart={(chart, name) => setSavedCharts(saveChartRecord(name, chart))}
          onDeleteChart={handleDeleteChart}
          onUpdateConfig={handleUpdateConfig}
          onBackToTitle={() => setScreen('title')}
          uploadError={uploadError}
        />
      )}

      {(screen === 'playing' || screen === 'gameover') && (
        <PlaytestStage
          mode={playMode}
          track={playTrack}
          chart={activeChart}
          chartTitle={activeChartTitle}
          config={config}
          bestScore={bestScores[activeBestKey]?.score ?? 0}
          initialRecordLane={recordInitialLane}
          onUpdateConfig={handleUpdateConfig}
          onFinishedPlay={handleFinishedPlay}
          onSaveRecordedChart={(name, chart) => {
            handleSaveRecordedChart(name, chart);
            setScreen('hub');
          }}
          onExit={() => setScreen('hub')}
        />
      )}

      {screen === 'gameover' && lastSummary && (
        <ResultsModal
          summary={lastSummary}
          autoOffsetApplied={autoOffsetApplied}
          onApplyAutoOffset={(meanMs) => {
            const nextOffset = Math.max(-500, Math.min(500, config.audioOffsetMs + meanMs));
            handleUpdateConfig({
              audioOffsetMs: Math.round(nextOffset * 10) / 10,
              calibrated: true,
            });
            setAutoOffsetApplied(true);
          }}
          onReplay={() => {
            setLastSummary(null);
            setAutoOffsetApplied(false);
            setScreen('playing');
          }}
          onOpenStudio={() => {
            setLastSummary(null);
            setScreen('hub');
          }}
        />
      )}

      {screen === 'calibration' && (
        <CalibrationStage
          initialAudioOffsetMs={config.audioOffsetMs}
          initialVisualOffsetMs={config.visualOffsetMs}
          volume={config.volume}
          muted={config.muted}
          onUpdateVolume={handleUpdateConfig}
          onApply={(audioOffsetMs, visualOffsetMs) => {
            handleUpdateConfig({
              audioOffsetMs,
              visualOffsetMs,
              calibrated: true,
            });
            setScreen('hub');
          }}
          onBack={() => setScreen('hub')}
        />
      )}

      {screen === 'beat_snap' && (
        <BeatSnapStage
          track={activeTrack}
          savedCharts={savedCharts}
          onPlayChart={(chart, title) =>
            handlePlaySavedChart(chart, title, `snap_${chart.track.id}_${chart.lanes}K`)
          }
          onSaveChart={handleSaveRecordedChart}
          onBack={() => setScreen('hub')}
        />
      )}
      {fullscreenNotice && (
        <div
          role="status"
          className="pointer-events-none fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-[#FFCD6F]/50 bg-[#0D1324]/95 px-4 py-2 text-xs font-semibold text-[#FFCD6F] shadow-xl"
        >
          {fullscreenNotice}
        </div>
      )}
    </main>
  );
}
