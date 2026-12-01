import { useCallback, useEffect, useMemo, useState } from 'react';
import { BeatSnapStage } from './components/BeatSnapStage';
import { CalibrationStage } from './components/CalibrationStage';
import { KaraokeStage } from './components/KaraokeStage';
import { PlaytestStage } from './components/PlaytestStage';
import { ResultsModal } from './components/ResultsModal';
import { StudioHub, type StoredUserTrackMeta } from './components/StudioHub';
import { TitleScreen } from './components/TitleScreen';
import {
  BUILTIN_TRACKS,
  buildLoadedSyntheticTrack,
  decodeStoredAudioBlob,
  decodeUserAudioFile,
  type LoadedAudioTrack,
} from './game/audioEngine';
import { listStoredAudioMeta, loadAudioBlob } from './game/audioStore';
import { generateDemoChart } from './game/chart';
import { useFullscreen } from './game/fullscreen';
import {
  consumeStorageQuotaWarning,
  deleteChartRecord,
  deleteKaraokeChartRecord,
  duplicateChartRecord,
  duplicateKaraokeChartRecord,
  importLibraryBackupJson,
  loadBestScores,
  loadConfig,
  loadSavedCharts,
  loadSavedKaraokeCharts,
  renameChartRecord,
  renameKaraokeChartRecord,
  saveChartRecord,
  saveConfig,
  saveKaraokeChartRecord,
  updateBestScore,
  updateChartRecord,
  updateKaraokeChartRecord,
  type BestScoreRecord,
  type SavedChartRecord,
  type SavedKaraokeRecord,
} from './game/storage';
import type { AppScreen, Chart, GameConfig, KaraokeChart, RunSummary, TrackSpec } from './game/types';

export default function App() {
  const [config, setConfig] = useState<GameConfig>(() => loadConfig());
  const [savedCharts, setSavedCharts] = useState<SavedChartRecord[]>(() => loadSavedCharts());
  const [savedKaraokeCharts, setSavedKaraokeCharts] = useState<SavedKaraokeRecord[]>(() =>
    loadSavedKaraokeCharts()
  );
  const [bestScores, setBestScores] = useState<Record<string, BestScoreRecord>>(() =>
    loadBestScores()
  );
  const [storedUserTracks, setStoredUserTracks] = useState<StoredUserTrackMeta[]>([]);
  const [restoringTrack, setRestoringTrack] = useState(false);
  const [quotaWarning, setQuotaWarning] = useState(false);

  const [activeTrack, setActiveTrack] = useState<LoadedAudioTrack>(() =>
    buildLoadedSyntheticTrack(BUILTIN_TRACKS[0])
  );
  const [uploadError, setUploadError] = useState('');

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
  const [karaokeMode, setKaraokeMode] = useState<'play' | 'record'>('play');
  const [activeKaraokeChart, setActiveKaraokeChart] = useState<KaraokeChart | null>(null);
  const [activeKaraokeTitle, setActiveKaraokeTitle] = useState<string>('');
  const [activeKaraokeBestKey, setActiveKaraokeBestKey] = useState<string>('');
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

  const refreshStoredTracks = useCallback(async () => {
    const meta = await listStoredAudioMeta();
    setStoredUserTracks(
      meta.map((m) => ({
        trackId: m.trackId,
        name: m.name,
        spec: m.spec,
        savedAt: m.savedAt,
      }))
    );
  }, []);

  // Load persisted user tracks list from IndexedDB on boot
  useEffect(() => {
    void refreshStoredTracks();
  }, [refreshStoredTracks]);

  const checkQuota = useCallback(() => {
    if (consumeStorageQuotaWarning()) {
      setQuotaWarning(true);
    }
  }, []);

  // Mirror state to document.body.dataset.state
  useEffect(() => {
    if (screen !== 'playing' && screen !== 'paused' && screen !== 'karaoke_play') {
      document.body.dataset.state = screen;
    }
  }, [screen]);

  const handleUpdateConfig = useCallback(
    (patch: Partial<GameConfig>) => {
      setConfig((prev) => {
        const next = { ...prev, ...patch };
        saveConfig(next);
        return next;
      });
      checkQuota();
    },
    [checkQuota]
  );

  const handleSelectBuiltinTrack = useCallback((spec: TrackSpec) => {
    setUploadError('');
    setActiveTrack(buildLoadedSyntheticTrack(spec));
  }, []);

  const handleSelectStoredUserTrack = useCallback(async (trackId: string) => {
    setUploadError('');
    setRestoringTrack(true);
    try {
      const rec = await loadAudioBlob(trackId);
      if (!rec) {
        setUploadError('Сохранённый аудиофайл больше не найден в IndexedDB.');
        return;
      }
      const loaded = await decodeStoredAudioBlob(rec.blob, rec.spec);
      setActiveTrack(loaded);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Не удалось восстановить сохранённое аудио.'
      );
    } finally {
      setRestoringTrack(false);
    }
  }, []);

  const handleUploadAudio = useCallback(
    async (file: File) => {
      setUploadError('');
      try {
        const loaded = await decodeUserAudioFile(file);
        setActiveTrack(loaded);
        await refreshStoredTracks();
        setScreen('hub');
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : 'Не удалось декодировать аудиофайл.'
        );
        setScreen('hub');
      }
    },
    [refreshStoredTracks]
  );

  const resolveTrackForSpecAsync = useCallback(
    async (spec: TrackSpec): Promise<LoadedAudioTrack> => {
      if (spec.id === activeTrack.spec.id) return activeTrack;
      const builtin = BUILTIN_TRACKS.find((t) => t.id === spec.id);
      if (builtin) {
        const built = buildLoadedSyntheticTrack(builtin);
        setActiveTrack(built);
        return built;
      }
      if (spec.kind === 'synthetic') {
        const built = buildLoadedSyntheticTrack(spec);
        setActiveTrack(built);
        return built;
      }
      setRestoringTrack(true);
      try {
        const rec = await loadAudioBlob(spec.id);
        if (rec) {
          const decoded = await decodeStoredAudioBlob(rec.blob, rec.spec);
          setActiveTrack(decoded);
          return decoded;
        }
      } catch {
        // fallback below
      } finally {
        setRestoringTrack(false);
      }
      setUploadError(
        `Оригинальный аудиофайл «${spec.name}» отсутствует локально (загрузите его снова или используйте текущий трек).`
      );
      return activeTrack;
    },
    [activeTrack]
  );

  const startDemoOnTrack = useCallback((track: LoadedAudioTrack, lanes = 4) => {
    const demo = generateDemoChart(track.spec, lanes);
    setPlayTrack(track);
    setActiveChart(demo);
    setActiveChartTitle(`${track.spec.name} · Demo ${lanes}K`);
    setActiveBestKey(`demo_${track.spec.id}_${lanes}K`);
    setPlayMode('play');
    setLastSummary(null);
    setAutoOffsetApplied(false);
    setScreen('playing');
  }, []);

  const handleStartFromTitle = useCallback(() => {
    startDemoOnTrack(activeTrack, 4);
  }, [activeTrack, startDemoOnTrack]);

  const handlePlaySavedChart = useCallback(
    async (chart: Chart, title: string, bestKey: string) => {
      const targetTrack = await resolveTrackForSpecAsync(chart.track);
      setPlayTrack(targetTrack);
      setActiveChart(chart);
      setActiveChartTitle(title);
      setActiveBestKey(bestKey);
      setPlayMode('play');
      setLastSummary(null);
      setAutoOffsetApplied(false);
      setScreen('playing');
    },
    [resolveTrackForSpecAsync]
  );

  const handleStartLiveMapper = useCallback(
    async (
      keys: string[],
      options?: { initialLane?: number | null; existingChart?: Chart; title?: string }
    ) => {
      const existing = options?.existingChart;
      const targetTrack = existing ? await resolveTrackForSpecAsync(existing.track) : activeTrack;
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
    [activeTrack, resolveTrackForSpecAsync]
  );

  const handlePlayKaraoke = useCallback(
    async (chart: KaraokeChart, title: string, bestKey: string) => {
      const targetTrack = await resolveTrackForSpecAsync(chart.track);
      setPlayTrack(targetTrack);
      setActiveKaraokeChart(chart);
      setActiveKaraokeTitle(title);
      setActiveKaraokeBestKey(bestKey);
      setKaraokeMode('play');
      setLastSummary(null);
      setScreen('karaoke_play');
    },
    [resolveTrackForSpecAsync]
  );

  const handleStartLiveKaraoke = useCallback(
    async (chart: KaraokeChart, title: string) => {
      const targetTrack = await resolveTrackForSpecAsync(chart.track);
      setPlayTrack(targetTrack);
      setActiveKaraokeChart({
        ...chart,
        notes: chart.notes.map((n) => ({ ...n })),
        metadata: { ...chart.metadata },
      });
      setActiveKaraokeTitle(title);
      setActiveKaraokeBestKey(`karaoke_live_${targetTrack.spec.id}`);
      setKaraokeMode('record');
      setLastSummary(null);
      setScreen('karaoke_play');
    },
    [resolveTrackForSpecAsync]
  );

  // Chart CRUD handlers
  const handleSaveRecordedChart = useCallback(
    (name: string, chart: Chart) => {
      setSavedCharts(saveChartRecord(name, chart));
      checkQuota();
    },
    [checkQuota]
  );

  const handleUpdateChart = useCallback(
    (id: string, chart: Chart, name?: string) => {
      setSavedCharts(updateChartRecord(id, chart, name));
      checkQuota();
    },
    [checkQuota]
  );

  const handleRenameChart = useCallback(
    (id: string, nextName: string) => {
      setSavedCharts(renameChartRecord(id, nextName));
      checkQuota();
    },
    [checkQuota]
  );

  const handleDuplicateChart = useCallback(
    (id: string) => {
      setSavedCharts(duplicateChartRecord(id));
      checkQuota();
    },
    [checkQuota]
  );

  const handleDeleteChart = useCallback((id: string) => {
    setSavedCharts(deleteChartRecord(id));
  }, []);

  // Karaoke CRUD handlers
  const handleSaveKaraokeChart = useCallback(
    (name: string, chart: KaraokeChart) => {
      setSavedKaraokeCharts(saveKaraokeChartRecord(name, chart));
      checkQuota();
    },
    [checkQuota]
  );

  const handleUpdateKaraokeChart = useCallback(
    (id: string, chart: KaraokeChart, name?: string) => {
      setSavedKaraokeCharts(updateKaraokeChartRecord(id, chart, name));
      checkQuota();
    },
    [checkQuota]
  );

  const handleRenameKaraokeChart = useCallback(
    (id: string, nextName: string) => {
      setSavedKaraokeCharts(renameKaraokeChartRecord(id, nextName));
      checkQuota();
    },
    [checkQuota]
  );

  const handleDuplicateKaraokeChart = useCallback(
    (id: string) => {
      setSavedKaraokeCharts(duplicateKaraokeChartRecord(id));
      checkQuota();
    },
    [checkQuota]
  );

  const handleDeleteKaraokeChart = useCallback((id: string) => {
    setSavedKaraokeCharts(deleteKaraokeChartRecord(id));
  }, []);

  const handleRestoreLibraryBackup = useCallback(
    (rawJson: string) => {
      const res = importLibraryBackupJson(rawJson);
      setSavedCharts(res.charts);
      setSavedKaraokeCharts(res.karaokeCharts);
      setBestScores(res.bestScores);
      checkQuota();
      return { addedCharts: res.addedCharts, addedKaraoke: res.addedKaraoke };
    },
    [checkQuota]
  );

  const handleFinishedPlay = useCallback(
    (summary: RunSummary, overdubChart: Chart | null) => {
      if (overdubChart) {
        const updated = saveChartRecord(`${activeChartTitle} (Overdub)`, overdubChart);
        setSavedCharts(updated);
      }
      const key = summary.mode === 'karaoke' ? activeKaraokeBestKey : activeBestKey;
      const { bests, isNewBest } = updateBestScore(key, {
        score: summary.score,
        accuracy: summary.accuracy,
        maxCombo: summary.maxCombo,
        grade: summary.letterGrade,
      });
      setBestScores(bests);
      checkQuota();
      setLastSummary({ ...summary, isNewBest });
      setScreen('gameover');
    },
    [activeBestKey, activeChartTitle, activeKaraokeBestKey, checkQuota]
  );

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
          storedUserTracks={storedUserTracks}
          restoringTrack={restoringTrack}
          savedCharts={savedCharts}
          bestScores={bestScores}
          config={config}
          quotaWarning={quotaWarning}
          onDismissQuotaWarning={() => setQuotaWarning(false)}
          onSelectBuiltinTrack={handleSelectBuiltinTrack}
          onSelectStoredUserTrack={(id) => void handleSelectStoredUserTrack(id)}
          onUploadAudio={(file) => void handleUploadAudio(file)}
          onPlayDemo={(lanes) => startDemoOnTrack(activeTrack, lanes)}
          onPlaySavedChart={(c, t, k) => void handlePlaySavedChart(c, t, k)}
          onStartLiveMapper={(keys, opts) => void handleStartLiveMapper(keys, opts)}
          onOpenCalibration={() => setScreen('calibration')}
          onImportChart={(chart, name) => handleSaveRecordedChart(name, chart)}
          onUpdateChart={handleUpdateChart}
          onRenameChart={handleRenameChart}
          onDuplicateChart={handleDuplicateChart}
          onDeleteChart={handleDeleteChart}
          savedKaraokeCharts={savedKaraokeCharts}
          onPlayKaraoke={(c, t, k) => void handlePlayKaraoke(c, t, k)}
          onStartLiveKaraoke={(c, t) => void handleStartLiveKaraoke(c, t)}
          onSaveKaraoke={handleSaveKaraokeChart}
          onUpdateKaraoke={handleUpdateKaraokeChart}
          onRenameKaraoke={handleRenameKaraokeChart}
          onDuplicateKaraoke={handleDuplicateKaraokeChart}
          onDeleteKaraoke={handleDeleteKaraokeChart}
          onRestoreLibraryBackup={handleRestoreLibraryBackup}
          onUpdateConfig={handleUpdateConfig}
          onBackToTitle={() => setScreen('title')}
          uploadError={uploadError}
        />
      )}

      {(screen === 'playing' || (screen === 'gameover' && lastSummary?.mode !== 'karaoke')) && (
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

      {(screen === 'karaoke_play' ||
        (screen === 'gameover' && lastSummary?.mode === 'karaoke')) &&
        activeKaraokeChart && (
          <KaraokeStage
            mode={karaokeMode}
            track={playTrack}
            chart={activeKaraokeChart}
            chartTitle={activeKaraokeTitle}
            config={config}
            bestScore={bestScores[activeKaraokeBestKey]?.score ?? 0}
            onUpdateConfig={handleUpdateConfig}
            onFinishedPlay={(summary) => handleFinishedPlay(summary, null)}
            onSaveRecordedChart={(name, chart) => {
              handleSaveKaraokeChart(name, chart);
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
            const isKaraoke = lastSummary.mode === 'karaoke';
            setLastSummary(null);
            setAutoOffsetApplied(false);
            setScreen(isKaraoke ? 'karaoke_play' : 'playing');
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
          micNoiseGate={config.micNoiseGate}
          micOffsetMs={config.micOffsetMs}
          karaokeTranspose={config.karaokeTranspose}
          onUpdateVolume={handleUpdateConfig}
          onSaveMicSettings={handleUpdateConfig}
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
            void handlePlaySavedChart(chart, title, `snap_${chart.track.id}_${chart.lanes}K`)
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
