import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Camera,
  Check,
  ChevronRight,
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
import { WebAudioTransport, type LoadedAudioTrack } from '../game/audioEngine';
import { toDisplayTime, toInputTime } from '../game/calibration';
import {
  LANE_COLORS,
  PunchInEditor,
  eventToKeyName,
  getNoteInstrument,
  keyLabel,
  normalizeKeyName,
} from '../game/chart';
import { Judge, computeErrorStatistics, formatTimingText } from '../game/judge';
import { LiveRecorder } from '../game/liveRecorder';
import { createPerfSampleState, recordPerfSample, type PerfTier } from '../game/perfMetrics';
import {
  createPlayfieldVisualState,
  pushHitErrorMarker,
  renderGameplayCanvas,
  spawnParticles,
  stepVisualEffects,
  type PlayfieldVisualState,
} from '../game/renderer';
import { Runner3DScene, detectSoftwareWebGL } from '../game/runner3d';
import type { Chart, GameConfig, JudgmentGrade, JudgmentLabel, RunSummary } from '../game/types';
import { FullscreenButton } from './FullscreenButton';

interface PlaytestStageProps {
  mode: 'play' | 'record';
  track: LoadedAudioTrack;
  chart: Chart;
  chartTitle: string;
  config: GameConfig;
  bestScore?: number;
  initialRecordLane?: number | null;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onFinishedPlay: (summary: RunSummary, overdubChart: Chart | null) => void;
  onSaveRecordedChart: (name: string, chart: Chart) => void;
  onExit: () => void;
}

interface HudSnapshot {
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

const NON_RHYTHM_KEYS = new Set([
  'escape',
  'p',
  'v',
  'm',
  'r',
  'tab',
  'enter',
  'shift',
  'control',
  'alt',
  'meta',
  'capslock',
  'contextmenu',
  'numlock',
  'scrolllock',
  'pause',
  'insert',
  'delete',
  'home',
  'end',
  'pageup',
  'pagedown',
  'printscreen',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
]);

export function PlaytestStage({
  mode,
  track,
  chart,
  chartTitle,
  config,
  bestScore = 0,
  initialRecordLane = null,
  onUpdateConfig,
  onFinishedPlay,
  onSaveRecordedChart,
  onExit,
}: PlaytestStageProps) {
  const [paused, setPaused] = useState(false);
  const [showRadar, setShowRadar] = useState(true);
  const [sessionNonce, setSessionNonce] = useState(0);
  const [toast, setToast] = useState('');
  const [contextLost, setContextLost] = useState(false);
  const [activeRecordLane, setActiveRecordLane] = useState<number | null>(initialRecordLane);
  const [passFinishedOpen, setPassFinishedOpen] = useState(false);
  const [laneCounts, setLaneCounts] = useState<number[]>(() =>
    new Array<number>(chart.lanes).fill(0)
  );
  const [hud, setHud] = useState<HudSnapshot>({
    score: 0,
    accuracy: 100,
    combo: 0,
    maxCombo: 0,
    lastLabel: 'Ready',
    lastTimingText: 'Приготовьтесь',
    lastKey: 0,
    recordedCount: chart.notes.length,
    rewindCount: 0,
    punchActive: false,
    punchCount: 0,
  });

  const mountRef = useRef<HTMLDivElement | null>(null);
  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const timeTextRef = useRef<HTMLSpanElement | null>(null);
  const fpsTextRef = useRef<HTMLSpanElement | null>(null);
  const msTextRef = useRef<HTMLSpanElement | null>(null);
  const perfDotRef = useRef<HTMLSpanElement | null>(null);
  const perfStateRef = useRef(createPerfSampleState());

  // Refs for decoupled 3D loop (prevent React state updates from tearing down WebGL)
  const configRef = useRef(config);
  configRef.current = config;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const showRadarRef = useRef(showRadar);
  showRadarRef.current = showRadar;
  const activeRecordLaneRef = useRef<number | null>(activeRecordLane);
  activeRecordLaneRef.current = activeRecordLane;
  const onFinishedRef = useRef(onFinishedPlay);
  onFinishedRef.current = onFinishedPlay;
  const onSaveRecordedRef = useRef(onSaveRecordedChart);
  onSaveRecordedRef.current = onSaveRecordedChart;

  const transportRef = useRef<WebAudioTransport | null>(null);
  const scene3dRef = useRef<Runner3DScene | null>(null);
  const vis2dRef = useRef<PlayfieldVisualState>(createPlayfieldVisualState(Math.max(8, chart.lanes)));
  const judgeRef = useRef<Judge | null>(null);
  const editorRef = useRef<PunchInEditor | null>(null);
  const punchRecorderRef = useRef<LiveRecorder | null>(null);
  const punchStartRef = useRef<number>(0);
  const liveRecorderRef = useRef<LiveRecorder | null>(null);
  const heldKeysRef = useRef<Set<string>>(new Set());
  const heldLanesRef = useRef<Set<number>>(new Set());
  const lastJudgedTickRef = useRef(0);
  const finishedEmittedRef = useRef(false);
  const prevPassTimeRef = useRef(-0.01);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    transportRef.current?.setVolume(config.volume, config.muted);
  }, [config.volume, config.muted]);

  // Keep live Judge & curved 3D Hold tubes synchronized if user toggles Free Rhythm / Strict Lanes
  useEffect(() => {
    const transport = transportRef.current;
    const judge = judgeRef.current;
    if (mode === 'play' && judge && transport) {
      const { songTime } = transport.snapshot();
      judge.setInputMode(config.inputMode, toInputTime(songTime, config));
      heldKeysRef.current.clear();
      heldLanesRef.current.clear();
    }
    const activeNotes =
      mode === 'play'
        ? editorRef.current?.chart.notes ?? chart.notes
        : liveRecorderRef.current?.notes ?? [];
    scene3dRef.current?.rebuildHoldMeshes(activeNotes, chart.lanes, config.inputMode);
  }, [config.inputMode, chart.lanes, chart.notes, mode]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.body.dataset.state = paused ? 'paused' : 'playing';
  }, [paused]);

  const showToastMsg = (msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast('');
      toastTimerRef.current = null;
    }, 2600);
  };

  const syncHudFromEngine = () => {
    const judge = judgeRef.current;
    const rec = liveRecorderRef.current;
    if (mode === 'play' && judge) {
      lastJudgedTickRef.current += 1;
      setHud({
        score: judge.score,
        accuracy: judge.accuracy,
        combo: judge.combo,
        maxCombo: judge.maxCombo,
        lastLabel: judge.last.label,
        lastTimingText:
          judge.last.label === 'Ready'
            ? 'Приготовьтесь'
            : judge.last.label === 'Empty'
              ? 'Мимо нот'
              : formatTimingText(judge.last.deltaMs),
        lastKey: lastJudgedTickRef.current,
        recordedCount: 0,
        rewindCount: 0,
        punchActive: punchRecorderRef.current !== null,
        punchCount: editorRef.current?.intervals.length ?? 0,
      });
    } else if (mode === 'record' && rec) {
      lastJudgedTickRef.current += 1;
      setLaneCounts(rec.countByLane());
      setHud((prev) => ({
        ...prev,
        recordedCount: rec.notes.length,
        rewindCount: rec.rewindCount,
        lastKey: lastJudgedTickRef.current,
      }));
    }
  };

  const switchRecordLane = (nextLane: number | null) => {
    const rec = liveRecorderRef.current;
    const transport = transportRef.current;
    if (rec && transport) {
      const { songTime } = transport.snapshot();
      rec.releaseAll(toInputTime(songTime, configRef.current));
    }
    heldLanesRef.current.clear();
    heldKeysRef.current.clear();
    activeRecordLaneRef.current = nextLane;
    setActiveRecordLane(nextLane);
    showToastMsg(
      nextLane === null
        ? 'Запись: Все кнопки сразу'
        : `Проход: Кнопка ${nextLane + 1} (${keyLabel(chart.keys[nextLane])})`
    );
  };

  const seekPassToStart = (nextLane?: number | null) => {
    const rec = liveRecorderRef.current;
    const transport = transportRef.current;
    if (rec && transport) {
      const { songTime } = transport.snapshot();
      rec.releaseAll(toInputTime(songTime, configRef.current));
    }
    heldLanesRef.current.clear();
    heldKeysRef.current.clear();
    if (nextLane !== undefined) {
      activeRecordLaneRef.current = nextLane;
      setActiveRecordLane(nextLane);
    }
    finishedEmittedRef.current = false;
    prevPassTimeRef.current = -0.01;
    setPassFinishedOpen(false);
    setPaused(false);
    if (transport) {
      transport.seek(0);
      transport.play(0.18);
    }
    const targetLane = nextLane !== undefined ? nextLane : activeRecordLaneRef.current;
    showToastMsg(
      targetLane === null
        ? 'Проход с 0:00 (все кнопки)'
        : `Проход с 0:00 · Кнопка ${targetLane + 1} (${keyLabel(chart.keys[targetLane])})`
    );
  };

  const clearActiveRecordLane = () => {
    const rec = liveRecorderRef.current;
    const target = activeRecordLaneRef.current;
    if (!rec || target === null) return;
    const removed = rec.clearLane(target);
    scene3dRef.current?.rebuildHoldMeshes(rec.notes, chart.lanes, configRef.current.inputMode);
    syncHudFromEngine();
    showToastMsg(
      `Очищена кнопка ${keyLabel(chart.keys[target])} (−${removed} нот)`
    );
  };

  const finishPunchIn = (endTime: number) => {
    const punchRec = punchRecorderRef.current;
    const editor = editorRef.current;
    const judge = judgeRef.current;
    if (!punchRec || !editor || !judge) return;

    const clampedEnd = Math.max(punchStartRef.current, Math.min(chart.track.duration, endTime));
    punchRec.releaseAll(clampedEnd);
    editor.replace(punchStartRef.current, clampedEnd, punchRec.notes);
    judgeRef.current = judge.syncPunchInReplacement(editor.chart, punchStartRef.current, clampedEnd);
    punchRecorderRef.current = null;
    heldKeysRef.current.clear();
    heldLanesRef.current.clear();
    scene3dRef.current?.rebuildHoldMeshes(
      editor.chart.notes,
      chart.lanes,
      configRef.current.inputMode
    );
    syncHudFromEngine();
    showToastMsg(`Punch-In записан (${punchRec.notes.length} нот)`);
  };

  const emit2DVisualEffect = (
    lane: number,
    grade: JudgmentGrade | 'Tap',
    deltaMs: number | null
  ) => {
    const vis = vis2dRef.current;
    if (lane >= 0 && lane < vis.laneFlash.length) {
      vis.laneFlash[lane] = 1.0;
      vis.receptorScale[lane] = grade === 'Miss' ? 0.92 : 0.82;
    }
    if (deltaMs !== null && grade !== 'Miss' && grade !== 'Tap') {
      pushHitErrorMarker(vis, deltaMs, grade);
    }
    if (grade === 'Miss') {
      vis.shakeTrauma = Math.min(0.65, vis.shakeTrauma + 0.35);
      return;
    }
    const rect = vis.receptorRects.find((r) => r.lane === lane);
    if (rect) {
      const cfg = configRef.current;
      const color =
        cfg.inputMode === 'any_key' && mode === 'play' && !punchRecorderRef.current
          ? getNoteInstrument(lane) === 'melody'
            ? '#A88DFF'
            : '#51DED1'
          : LANE_COLORS[lane % LANE_COLORS.length];
      const cx =
        cfg.orientation === 'horizontal' ? rect.x + 56 : rect.x + rect.w * 0.5;
      const cy =
        cfg.orientation === 'horizontal' ? rect.y + rect.h * 0.5 : rect.y + 28;
      spawnParticles(vis, cx, cy, color, grade === 'Perfect' ? 14 : 9, grade === 'Perfect' ? 1.15 : 0.9);
    }
  };

  const triggerAnyKeyDown = (inputKey: string) => {
    const transport = transportRef.current;
    if (!transport || pausedRef.current) return;
    transport.ensureAudioStarted();
    if (heldKeysRef.current.has(inputKey)) return;

    const { songTime, state } = transport.snapshot();
    if (state !== 'playing') return;

    heldKeysRef.current.add(inputKey);
    const cfg = configRef.current;
    const chartTime = toInputTime(songTime, cfg);
    const dispT = toDisplayTime(songTime, cfg);

    if (punchRecorderRef.current) {
      const laneIdx = heldKeysRef.current.size % Math.max(1, chart.lanes);
      if (punchRecorderRef.current.keyDown(laneIdx, chartTime)) {
        const inst = getNoteInstrument(laneIdx);
        if (cfg.hitSoundEnabled) {
          transport.triggerHitTick('Tap', inst);
        }
        scene3dRef.current?.triggerHitEffect(inst, 'Tap', dispT, laneIdx, chart.lanes, cfg.inputMode);
        emit2DVisualEffect(laneIdx, 'Tap', null);
      }
      return;
    }

    const judge = judgeRef.current;
    if (!judge) return;
    const result = judge.keyDown(inputKey, chartTime);

    if (result.noteIndex !== null && result.label !== 'Empty' && result.label !== 'Ready') {
      const hitNote = judge.notes[result.noteIndex];
      const inst = getNoteInstrument(hitNote.lane);
      if (cfg.hitSoundEnabled && result.label !== 'Miss') {
        transport.triggerHitTick(result.label, inst);
      }
      scene3dRef.current?.triggerHitEffect(
        inst,
        result.label,
        dispT,
        hitNote.lane,
        chart.lanes,
        cfg.inputMode
      );
      emit2DVisualEffect(hitNote.lane, result.label, result.deltaMs);
    }
    syncHudFromEngine();
  };

  const triggerAnyKeyUp = (inputKey: string) => {
    heldKeysRef.current.delete(inputKey);
    const transport = transportRef.current;
    if (!transport) return;
    const { songTime } = transport.snapshot();
    const cfg = configRef.current;
    const chartTime = toInputTime(songTime, cfg);
    const dispT = toDisplayTime(songTime, cfg);

    if (punchRecorderRef.current) {
      punchRecorderRef.current.releaseAll(chartTime);
      return;
    }

    const judge = judgeRef.current;
    if (!judge) return;
    const res = judge.keyUp(inputKey, chartTime);
    if (res && res.noteIndex !== null) {
      const hitNote = judge.notes[res.noteIndex];
      const inst = getNoteInstrument(hitNote.lane);
      const effGrade: JudgmentGrade | 'Tap' =
        res.label === 'Empty' || res.label === 'Ready' ? 'Tap' : res.label;
      if (res.label !== 'Miss' && res.label !== 'Empty' && res.label !== 'Ready') {
        if (cfg.hitSoundEnabled) {
          transport.triggerHitTick(res.label, inst);
        }
      }
      scene3dRef.current?.triggerHitEffect(
        inst,
        effGrade,
        dispT,
        hitNote.lane,
        chart.lanes,
        cfg.inputMode
      );
      emit2DVisualEffect(hitNote.lane, effGrade, res.deltaMs);
      syncHudFromEngine();
    }
  };

  const triggerLaneDown = (lane: number) => {
    const transport = transportRef.current;
    if (!transport || pausedRef.current) return;
    transport.ensureAudioStarted();
    if (heldLanesRef.current.has(lane)) return;

    const { songTime, state } = transport.snapshot();
    if (state !== 'playing') return;

    heldLanesRef.current.add(lane);
    const cfg = configRef.current;
    const chartTime = toInputTime(songTime, cfg);
    const dispT = toDisplayTime(songTime, cfg);
    const inst = getNoteInstrument(lane);

    if (mode === 'record') {
      const rec = liveRecorderRef.current;
      if (rec && rec.keyDown(lane, chartTime)) {
        if (cfg.hitSoundEnabled) {
          transport.triggerHitTick('Tap', inst);
        }
        scene3dRef.current?.triggerHitEffect(inst, 'Tap', dispT, lane, chart.lanes, cfg.inputMode);
        emit2DVisualEffect(lane, 'Tap', null);
        syncHudFromEngine();
      }
      return;
    }

    if (punchRecorderRef.current) {
      if (punchRecorderRef.current.keyDown(lane, chartTime)) {
        if (cfg.hitSoundEnabled) {
          transport.triggerHitTick('Tap', inst);
        }
        scene3dRef.current?.triggerHitEffect(inst, 'Tap', dispT, lane, chart.lanes, cfg.inputMode);
        emit2DVisualEffect(lane, 'Tap', null);
      }
      return;
    }

    const judge = judgeRef.current;
    if (!judge) return;
    const result = judge.keyDown(lane, chartTime);

    if (result.noteIndex !== null && result.label !== 'Empty' && result.label !== 'Ready') {
      const hitNote = judge.notes[result.noteIndex];
      const noteInst = getNoteInstrument(hitNote.lane);
      if (cfg.hitSoundEnabled && result.label !== 'Miss') {
        transport.triggerHitTick(result.label, noteInst);
      }
      scene3dRef.current?.triggerHitEffect(
        noteInst,
        result.label,
        dispT,
        hitNote.lane,
        chart.lanes,
        cfg.inputMode
      );
      emit2DVisualEffect(hitNote.lane, result.label, result.deltaMs);
    }
    syncHudFromEngine();
  };

  const triggerLaneUp = (lane: number) => {
    heldLanesRef.current.delete(lane);
    const transport = transportRef.current;
    if (!transport) return;
    const { songTime } = transport.snapshot();
    const cfg = configRef.current;
    const chartTime = toInputTime(songTime, cfg);
    const dispT = toDisplayTime(songTime, cfg);

    if (mode === 'record') {
      const rec = liveRecorderRef.current;
      if (rec) {
        const finished = rec.keyUp(lane, chartTime);
        if (finished?.type === 'Hold') {
          scene3dRef.current?.rebuildHoldMeshes(rec.notes, chart.lanes, cfg.inputMode);
        }
        syncHudFromEngine();
      }
      return;
    }

    if (punchRecorderRef.current) {
      punchRecorderRef.current.keyUp(lane, chartTime);
      return;
    }

    const judge = judgeRef.current;
    if (!judge) return;
    const res = judge.keyUp(lane, chartTime);
    if (res) {
      const noteInst =
        res.noteIndex !== null ? getNoteInstrument(judge.notes[res.noteIndex].lane) : getNoteInstrument(lane);
      const effGrade: JudgmentGrade | 'Tap' =
        res.label === 'Empty' || res.label === 'Ready' ? 'Tap' : res.label;
      if (res.label !== 'Miss' && res.label !== 'Empty' && res.label !== 'Ready') {
        if (cfg.hitSoundEnabled) {
          transport.triggerHitTick(res.label, noteInst);
        }
      }
      scene3dRef.current?.triggerHitEffect(
        noteInst,
        effGrade,
        dispT,
        lane,
        chart.lanes,
        cfg.inputMode
      );
      emit2DVisualEffect(lane, effGrade, res.deltaMs);
      syncHudFromEngine();
    }
  };

  const togglePause = () => {
    const transport = transportRef.current;
    if (!transport) return;
    const { songTime } = transport.snapshot();
    const chartTime = toInputTime(songTime, configRef.current);

    if (!pausedRef.current) {
      if (mode === 'play') judgeRef.current?.releaseAll(chartTime);
      else liveRecorderRef.current?.releaseAll(chartTime);
      heldKeysRef.current.clear();
      heldLanesRef.current.clear();
      transport.fadeOutAndPause(0.16);
      setPaused(true);
    } else {
      transport.play(0.2);
      setPaused(false);
    }
  };

  const handleRestart = () => {
    heldKeysRef.current.clear();
    heldLanesRef.current.clear();
    punchRecorderRef.current = null;
    setPaused(false);
    setSessionNonce((n) => n + 1);
  };

  const handleSaveRecording = () => {
    const transport = transportRef.current;
    const rec = liveRecorderRef.current;
    if (!rec) return;
    if (transport) {
      const { songTime } = transport.snapshot();
      rec.releaseAll(toInputTime(songTime, configRef.current));
      transport.pause();
    }
    if (rec.notes.length === 0) {
      showToastMsg('Запишите хотя бы одну ноту перед сохранением');
      return;
    }
    const built = rec.toChart(track.spec, {
      audio_offset_ms_used: configRef.current.audioOffsetMs,
      note: `Live-разметка (${rec.notes.length} нот)`,
    });
    const name = `${track.spec.name} · Live ${built.lanes}K`;
    onSaveRecordedRef.current(name, built);
    showToastMsg(`Сохранено ${built.notes.length} нот!`);
  };

  // 1) Initialize Judge / Recorder & Audio Transport once per sessionNonce (preserved when toggling 3D <-> 2D!)
  useEffect(() => {
    setContextLost(false);
    heldKeysRef.current.clear();
    heldLanesRef.current.clear();
    punchRecorderRef.current = null;
    lastJudgedTickRef.current = 0;
    finishedEmittedRef.current = false;
    prevPassTimeRef.current = -0.01;
    setPassFinishedOpen(false);
    setActiveRecordLane(initialRecordLane);
    activeRecordLaneRef.current = initialRecordLane;
    vis2dRef.current = createPlayfieldVisualState(Math.max(8, chart.lanes));

    if (mode === 'play') {
      judgeRef.current = new Judge(chart, configRef.current.inputMode);
      editorRef.current = new PunchInEditor(chart);
      liveRecorderRef.current = null;
      setLaneCounts(new Array<number>(chart.lanes).fill(0));
    } else {
      const rec = new LiveRecorder(
        chart.keys,
        track.spec.duration,
        configRef.current.holdThresholdMs / 1000,
        chart.notes
      );
      liveRecorderRef.current = rec;
      judgeRef.current = null;
      editorRef.current = null;
      setLaneCounts(rec.countByLane());
    }

    setHud({
      score: 0,
      accuracy: 100,
      combo: 0,
      maxCombo: 0,
      lastLabel: 'Ready',
      lastTimingText:
        mode === 'record'
          ? initialRecordLane !== null
            ? `Проход: кнопка ${keyLabel(chart.keys[initialRecordLane])}`
            : 'Нажимайте клавиши в такт музыке'
          : configRef.current.inputMode === 'any_key'
            ? 'Любая клавиша или клик в ритм'
            : 'Приготовьтесь',
      lastKey: 0,
      recordedCount: mode === 'record' ? chart.notes.length : 0,
      rewindCount: 0,
      punchActive: false,
      punchCount: 0,
    });

    const transport = new WebAudioTransport(
      track.buffer,
      track.spec.duration,
      configRef.current.volume,
      configRef.current.muted
    );
    transportRef.current = transport;
    transport.play(0.22);

    return () => {
      transport.dispose();
      transportRef.current = null;
    };
  }, [sessionNonce, chart, track, mode, initialRecordLane]);

  // 2) Mount Active Visual Renderer ('3d' Three.js OR 'classic_2d' Canvas2D)
  useEffect(() => {
    const mountEl = mountRef.current;
    const transport = transportRef.current;
    if (!mountEl || !transport) return;

    let prevTimeStr = '';
    let prevPct = -1;
    let prevFpsStr = '';
    let prevMsStr = '';
    let prevTier: PerfTier | '' = '';

    const updatePerfBadge = (frameDeltaMs: number, workMs: number) => {
      const nowMs = performance.now();
      const state = perfStateRef.current;
      if (!recordPerfSample(state, nowMs, frameDeltaMs, workMs)) return;

      const fpsStr = `${state.fps} fps`;
      const msStr = `${state.latencyMs.toFixed(1)} ms`;
      if (fpsTextRef.current && fpsStr !== prevFpsStr) {
        prevFpsStr = fpsStr;
        fpsTextRef.current.textContent = fpsStr;
      }
      if (msTextRef.current && msStr !== prevMsStr) {
        prevMsStr = msStr;
        msTextRef.current.textContent = msStr;
      }
      if (state.tier !== prevTier) {
        prevTier = state.tier;
        const accent =
          state.tier === 'good' ? '#51DED1' : state.tier === 'warn' ? '#FFCD6F' : '#FF718B';
        if (fpsTextRef.current) fpsTextRef.current.style.color = accent;
        if (perfDotRef.current) perfDotRef.current.style.backgroundColor = accent;
      }
    };

    const stepSimulation = (songTime: number, state: 'stopped' | 'playing' | 'paused' | 'finished') => {
      const cfg = configRef.current;
      const inputT = toInputTime(songTime, cfg);
      const dispT = toDisplayTime(songTime, cfg);

      if (mode === 'play') {
        if (state === 'finished' && punchRecorderRef.current) {
          finishPunchIn(inputT);
        }
        const judge = judgeRef.current;
        if (judge && state === 'playing' && !punchRecorderRef.current) {
          const misses = judge.update(inputT);
          if (misses.length > 0) {
            const firstIdx = misses[0].noteIndex;
            const missLane = firstIdx !== null ? judge.notes[firstIdx].lane : 0;
            scene3dRef.current?.triggerHitEffect(
              getNoteInstrument(missLane),
              'Miss',
              dispT,
              missLane,
              chart.lanes,
              cfg.inputMode
            );
            emit2DVisualEffect(missLane, 'Miss', null);
            syncHudFromEngine();
          }
        }
        if (judge && state === 'finished' && !finishedEmittedRef.current) {
          finishedEmittedRef.current = true;
          judge.finish();
          const stats = computeErrorStatistics(judge.hitErrorsMs);
          const summary: RunSummary = {
            chartName: chartTitle,
            trackName: track.spec.name,
            lanes: chart.lanes,
            score: judge.score,
            accuracy: judge.accuracy,
            maxCombo: judge.maxCombo,
            counts: { ...judge.counts },
            ghosts: judge.ghosts,
            stats,
            letterGrade: judge.letterGrade,
            isNewBest: judge.score > bestScore,
          };
          onFinishedRef.current(
            summary,
            editorRef.current?.changed ? editorRef.current.chart : null
          );
        }
      } else if (mode === 'record') {
        const rec = liveRecorderRef.current;
        const currTarget = activeRecordLaneRef.current;
        if (state === 'playing' && rec && currTarget !== null) {
          const prevT = prevPassTimeRef.current;
          if (inputT > prevT && inputT - prevT < 0.25) {
            for (const n of rec.notes) {
              if (n.lane !== currTarget && n.time > prevT && n.time <= inputT) {
                if (cfg.hitSoundEnabled) {
                  transport.triggerHitTick('Tap', getNoteInstrument(n.lane));
                }
                emit2DVisualEffect(n.lane, 'Tap', null);
              }
            }
          }
          prevPassTimeRef.current = inputT;
        } else {
          prevPassTimeRef.current = inputT;
        }

        if (state === 'finished' && !finishedEmittedRef.current) {
          finishedEmittedRef.current = true;
          if (currTarget !== null && chart.lanes > 1) {
            rec?.releaseAll(inputT);
            transport.pause();
            syncHudFromEngine();
            setPassFinishedOpen(true);
          } else {
            handleSaveRecording();
          }
        }
      }

      // Direct DOM updates for progress bar & clock (zero React re-render per frame)
      const pct = Math.max(0, Math.min(1, songTime / Math.max(0.01, track.spec.duration)));
      if (progressBarRef.current && Math.abs(pct - prevPct) > 0.001) {
        prevPct = pct;
        progressBarRef.current.style.transform = `scaleX(${pct})`;
      }
      const timeStr = `${songTime.toFixed(1)} / ${track.spec.duration.toFixed(1)}s`;
      if (timeTextRef.current && timeStr !== prevTimeStr) {
        prevTimeStr = timeStr;
        timeTextRef.current.textContent = timeStr;
      }

      const activeNotes =
        mode === 'play'
          ? punchRecorderRef.current
            ? punchRecorderRef.current.visibleNotes(inputT)
            : editorRef.current?.chart.notes ?? chart.notes
          : liveRecorderRef.current?.visibleNotes(inputT) ?? [];

      const activeJudge = mode === 'play' && !punchRecorderRef.current ? judgeRef.current : null;
      const isHoldingAny = activeJudge
        ? activeJudge.holding.size > 0 || activeJudge.holdingByKey.size > 0
        : heldLanesRef.current.size > 0 || heldKeysRef.current.size > 0;

      return { cfg, inputT, dispT, activeNotes, activeJudge, isHoldingAny };
    };

    if (config.visualMode === '3d') {
      const initialNotes =
        mode === 'play'
          ? editorRef.current?.chart.notes ?? chart.notes
          : liveRecorderRef.current?.notes ?? [];
      const scene3d = new Runner3DScene({
        container: mountEl,
        trackId: track.spec.id,
        duration: track.spec.duration,
        bpm: track.spec.bpm,
        leadIn: track.spec.leadIn ?? 0,
        notes: initialNotes,
        lanes: chart.lanes,
        inputMode: configRef.current.inputMode,
        radar: track.radar,
        onContextLost: () => setContextLost(true),
        onFrameMetrics: updatePerfBadge,
      });
      scene3dRef.current = scene3d;

      scene3d.startLoop(() => {
        const { songTime, state } = transport.snapshot();
        const { cfg, inputT, dispT, activeNotes, activeJudge, isHoldingAny } = stepSimulation(songTime, state);

        // Draw optional compact Rhythm Radar strip in Live Mapper mode
        if (mode === 'record' && showRadarRef.current && radarCanvasRef.current) {
          const rCanvas = radarCanvasRef.current;
          const rCtx = rCanvas.getContext('2d');
          if (rCtx) {
            const w = rCanvas.width;
            const h = rCanvas.height;
            rCtx.clearRect(0, 0, w, h);
            rCtx.fillStyle = '#090F1E';
            rCtx.fillRect(0, 0, w, h);
            const { rms, peaks, step } = track.radar;
            const span = 2.4;
            const nowX = w * 0.25;
            for (let px = 0; px < w; px += 3) {
              const t = dispT + ((px - nowX) / w) * span;
              if (t < 0 || t > track.spec.duration) continue;
              const bin = Math.min(rms.length - 1, Math.max(0, Math.floor(t / step)));
              const amp = (rms[bin] ?? 0) * h * 0.75;
              rCtx.fillStyle = peaks[bin] > 0.28 ? '#FFCD6F' : '#51DED1';
              rCtx.fillRect(px, h * 0.5 - amp * 0.5, 2, Math.max(2, amp));
            }
            rCtx.fillStyle = '#FFFFFF';
            rCtx.fillRect(nowX - 1, 0, 2, h);
          }
        }

        const activeHold = activeJudge ? activeJudge.getActiveHoldTrick(inputT) : null;

        return {
          notes: activeNotes,
          states: activeJudge?.states,
          displayTime: dispT,
          scrollSeconds: cfg.scrollSeconds,
          lanes: chart.lanes,
          inputMode: cfg.inputMode,
          cameraMode: cfg.cameraMode,
          bpm: track.spec.bpm,
          combo: activeJudge?.combo ?? 0,
          isHoldingAny,
          activeHold,
          paused: pausedRef.current,
          radar: track.radar,
        };
      });

      return () => {
        scene3d.dispose();
        scene3dRef.current = null;
      };
    }

    // Classic 2D Canvas Mode
    setContextLost(false);
    const canvas = document.createElement('canvas');
    canvas.dataset.testid = 'play-canvas';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    mountEl.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    const isSoftwareRender = detectSoftwareWebGL();
    let rafId = 0;
    let timerId = 0;
    let cancelled = false;
    let lastNow = performance.now();

    const resize = () => {
      const dpr = isSoftwareRender ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(320, mountEl.clientWidth || window.innerWidth);
      const h = Math.max(240, mountEl.clientHeight || window.innerHeight);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const tick2d = (now: number) => {
      if (cancelled) return;
      const frameStart = performance.now();
      const frameDeltaMs = Math.max(1, now - lastNow);
      const dt = Math.min(0.05, Math.max(0.001, frameDeltaMs / 1000));
      lastNow = now;

      const { songTime, state } = transport.snapshot();
      const { cfg, dispT, activeNotes, activeJudge } = stepSimulation(songTime, state);

      if (ctx) {
        if (!pausedRef.current) {
          stepVisualEffects(vis2dRef.current, dt, heldLanesRef.current);
        }
        const w = Math.max(320, mountEl.clientWidth || window.innerWidth);
        const h = Math.max(240, mountEl.clientHeight || window.innerHeight);
        renderGameplayCanvas(ctx, {
          width: w,
          height: h,
          keys: chart.keys,
          notes: activeNotes,
          states: activeJudge?.states,
          displayTime: dispT,
          scrollSeconds: cfg.scrollSeconds,
          orientation: cfg.orientation,
          inputMode: cfg.inputMode,
          heldLanes: heldLanesRef.current,
          bpm: track.spec.bpm,
          leadIn: track.spec.leadIn ?? 0,
          vis: vis2dRef.current,
          radar: track.radar,
          showRadar: mode === 'record' && showRadarRef.current,
          isRecording: mode === 'record',
          isPunchIn: punchRecorderRef.current !== null,
          activeRecordLane: mode === 'record' ? activeRecordLaneRef.current : null,
        });
      }

      updatePerfBadge(frameDeltaMs, Math.max(0.1, performance.now() - frameStart));

      if (isSoftwareRender) {
        timerId = window.setTimeout(() => {
          if (!cancelled) rafId = requestAnimationFrame(tick2d);
        }, 48);
      } else {
        rafId = requestAnimationFrame(tick2d);
      }
    };

    rafId = requestAnimationFrame(tick2d);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      window.removeEventListener('resize', resize);
      if (canvas.parentElement === mountEl) {
        mountEl.removeChild(canvas);
      }
    };
  }, [sessionNonce, chart, track, mode, chartTitle, bestScore, config.visualMode]);

  // Unified keyboard bindings (supports Free Rhythm any-key + Strict Lanes + Russian/English OS layouts)
  useEffect(() => {
    const keyToLane = new Map<string, number>();
    chart.keys.forEach((k, idx) => keyToLane.set(normalizeKeyName(k), idx));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const norm = eventToKeyName(e);

      if ((e.ctrlKey || e.metaKey) && norm === 'r') {
        e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      if (norm === 'escape' || norm === 'p') {
        e.preventDefault();
        togglePause();
        return;
      }
      if (norm === 'v') {
        e.preventDefault();
        if (configRef.current.visualMode === '3d') {
          const nextCam = configRef.current.cameraMode === 'chase' ? 'cinematic' : 'chase';
          onUpdateConfig({ cameraMode: nextCam });
          showToastMsg(nextCam === 'cinematic' ? 'Камера 3D: Панорама' : 'Камера 3D: Погоня');
        } else {
          const nextOri = configRef.current.orientation === 'vertical' ? 'horizontal' : 'vertical';
          onUpdateConfig({ orientation: nextOri });
          showToastMsg(nextOri === 'horizontal' ? 'Дорожки 2D: Горизонтально' : 'Дорожки 2D: Вертикально');
        }
        return;
      }
      if (norm === 'm') {
        e.preventDefault();
        onUpdateConfig({ muted: !configRef.current.muted });
        return;
      }
      if (norm === 'f3' || e.key === 'F3') {
        e.preventDefault();
        onUpdateConfig({
          scrollSeconds: Math.min(4.0, Math.round((configRef.current.scrollSeconds + 0.25) * 100) / 100),
        });
        return;
      }
      if (norm === 'f4' || e.key === 'F4') {
        e.preventDefault();
        onUpdateConfig({
          scrollSeconds: Math.max(0.5, Math.round((configRef.current.scrollSeconds - 0.25) * 100) / 100),
        });
        return;
      }

      if (mode === 'record') {
        if (norm === 'tab') {
          e.preventDefault();
          const cur = activeRecordLaneRef.current;
          const next =
            cur === null ? 0 : cur + 1 < chart.lanes ? cur + 1 : null;
          switchRecordLane(next);
          return;
        }
        if (norm === 'f5' || e.key === 'F5') {
          e.preventDefault();
          seekPassToStart();
          return;
        }
        if (norm === 'w') {
          e.preventDefault();
          setShowRadar((v) => !v);
          return;
        }
        if (norm === 's') {
          e.preventDefault();
          handleSaveRecording();
          return;
        }
        if (norm === 'f2' || e.key === 'F2' || (norm === 'arrowleft' && !keyToLane.has('arrowleft'))) {
          e.preventDefault();
          const t = transportRef.current?.rewind(5.0);
          if (t !== undefined) {
            const rec = liveRecorderRef.current;
            const corrected = toInputTime(t, configRef.current);
            rec?.rewindTo(corrected, activeRecordLaneRef.current);
            prevPassTimeRef.current = corrected;
            heldLanesRef.current.clear();
            if (rec) {
              scene3dRef.current?.rebuildHoldMeshes(rec.notes, chart.lanes, configRef.current.inputMode);
            }
            syncHudFromEngine();
          }
          return;
        }
        if (norm === 'backspace') {
          e.preventDefault();
          const rec = liveRecorderRef.current;
          rec?.undoLast(activeRecordLaneRef.current);
          if (rec) {
            scene3dRef.current?.rebuildHoldMeshes(rec.notes, chart.lanes, configRef.current.inputMode);
          }
          syncHudFromEngine();
          return;
        }

        // Quick 0 / 1..8 lane selector if key isn't bound as a playfield lane
        if (!keyToLane.has(norm)) {
          if (norm === '0') {
            e.preventDefault();
            switchRecordLane(null);
            return;
          }
          const digit = Number(norm);
          if (Number.isInteger(digit) && digit >= 1 && digit <= chart.lanes) {
            e.preventDefault();
            switchRecordLane(digit - 1);
            return;
          }
        }

        const targetLane = activeRecordLaneRef.current;
        if (targetLane !== null) {
          const lane = keyToLane.get(norm);
          if (lane === targetLane || (norm === 'space' && !keyToLane.has('space'))) {
            e.preventDefault();
            triggerLaneDown(targetLane);
          }
          return;
        }

        const lane = keyToLane.get(norm);
        if (lane !== undefined) {
          e.preventDefault();
          triggerLaneDown(lane);
        }
        return;
      }

      // Play mode system hotkeys
      if (norm === 'r') {
        e.preventDefault();
        const transport = transportRef.current;
        if (!transport || pausedRef.current) return;
        const { songTime } = transport.snapshot();
        const inputT = toInputTime(songTime, configRef.current);
        if (!punchRecorderRef.current) {
          punchStartRef.current = Math.max(0, Math.min(chart.track.duration, inputT));
          punchRecorderRef.current = new LiveRecorder(
            chart.keys,
            chart.track.duration,
            configRef.current.holdThresholdMs / 1000
          );
          heldKeysRef.current.clear();
          heldLanesRef.current.clear();
          syncHudFromEngine();
          showToastMsg('Punch-In запись начата · R для завершения');
        } else {
          finishPunchIn(inputT);
        }
        return;
      }
      if (norm === 'f5' || e.key === 'F5') {
        e.preventDefault();
        handleRestart();
        return;
      }

      if (configRef.current.inputMode === 'any_key' && !punchRecorderRef.current) {
        if (!NON_RHYTHM_KEYS.has(norm) && norm.length > 0) {
          e.preventDefault();
          triggerAnyKeyDown(norm);
        }
      } else {
        const lane = keyToLane.get(norm);
        if (lane !== undefined) {
          e.preventDefault();
          triggerLaneDown(lane);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const norm = eventToKeyName(e);
      if (mode === 'record' && activeRecordLaneRef.current !== null) {
        const targetLane = activeRecordLaneRef.current;
        const lane = keyToLane.get(norm);
        if (lane === targetLane || (norm === 'space' && !keyToLane.has('space'))) {
          e.preventDefault();
          triggerLaneUp(targetLane);
        }
        return;
      }
      if (mode === 'play' && configRef.current.inputMode === 'any_key' && !punchRecorderRef.current) {
        if (heldKeysRef.current.has(norm)) {
          e.preventDefault();
          triggerAnyKeyUp(norm);
        }
        return;
      }
      const lane = keyToLane.get(norm);
      if (lane !== undefined) {
        e.preventDefault();
        triggerLaneUp(lane);
      }
    };

    const onBlur = () => {
      const transport = transportRef.current;
      if (!transport) return;
      const { songTime } = transport.snapshot();
      const inputT = toInputTime(songTime, configRef.current);
      if (mode === 'play') judgeRef.current?.releaseAll(inputT);
      else liveRecorderRef.current?.releaseAll(inputT);
      heldKeysRef.current.clear();
      heldLanesRef.current.clear();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [mode, chart]);

  // Pointer / Touch interaction on the 3D stage
  const pointerKeyMap = useRef<Map<number, { type: 'any'; key: string } | { type: 'lane'; lane: number }>>(
    new Map()
  );

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pausedRef.current) return;
    if (mode === 'record' && activeRecordLaneRef.current !== null) {
      const targetLane = activeRecordLaneRef.current;
      pointerKeyMap.current.set(e.pointerId, { type: 'lane', lane: targetLane });
      triggerLaneDown(targetLane);
      return;
    }
    if (mode === 'play' && configRef.current.inputMode === 'any_key' && !punchRecorderRef.current) {
      const pKey = `ptr-${e.pointerId}`;
      pointerKeyMap.current.set(e.pointerId, { type: 'any', key: pKey });
      triggerAnyKeyDown(pKey);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    let lane: number | null = null;

    if (configRef.current.visualMode === 'classic_2d') {
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      for (const r of vis2dRef.current.receptorRects) {
        if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
          lane = r.lane;
          break;
        }
      }
      if (lane === null && configRef.current.orientation === 'horizontal') {
        const relY = Math.max(0, Math.min(0.9999, py / Math.max(1, rect.height)));
        lane = Math.floor(relY * chart.lanes);
      }
    }

    if (lane === null) {
      const relX = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / Math.max(1, rect.width)));
      lane = Math.floor(relX * chart.lanes);
    }

    pointerKeyMap.current.set(e.pointerId, { type: 'lane', lane });
    triggerLaneDown(lane);
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const entry = pointerKeyMap.current.get(e.pointerId);
    if (!entry) return;
    pointerKeyMap.current.delete(e.pointerId);
    if (entry.type === 'any') {
      triggerAnyKeyUp(entry.key);
    } else {
      triggerLaneUp(entry.lane);
    }
  };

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

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[#090D18] select-none">
      {/* Isolated WebGL mount container */}
      <div
        ref={mountRef}
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        className="absolute inset-0 h-full w-full touch-none"
      />

      {contextLost && (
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
              onClick={handleRestart}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-2.5 text-xs font-bold text-[#080B13]"
            >
              <RotateCcw className="h-4 w-4" />
              Восстановить сцену
            </button>
          </div>
        </div>
      )}

      {/* Perimeter HUD Overlay (no backdrop-blur over WebGL) */}
      <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          {/* Top-Left Cluster */}
          <div className="space-y-2">
            <div className="rounded-xl border border-[#24314E] bg-[#0D1324]/92 px-4 py-3 shadow-lg">
              <div className="flex items-center gap-2 text-xs font-medium text-[#92A1BD]">
                <span>{chartTitle}</span>
                <span className="text-[#4B5E82]">·</span>
                <span className="text-[#51DED1]">Ударные</span>
                <span className="text-[#4B5E82]">+</span>
                <span className="text-[#A88DFF]">Мелодия</span>
              </div>
              {mode === 'play' ? (
                <div className="mt-1 flex items-baseline gap-5">
                  <div>
                    <span
                      data-testid="hud-score"
                      className="font-mono-tabular text-2xl font-bold text-[#EBF1FD]"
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
                  <div className="flex items-baseline gap-4">
                    <span className="font-mono-tabular text-lg font-bold text-[#FF718B]">REC</span>
                    <span className="font-mono-tabular text-xl font-bold text-[#51DED1]">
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
                        switchRecordLane(null);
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
                            switchRecordLane(laneIdx);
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
                <canvas ref={radarCanvasRef} width={300} height={52} className="block h-[52px] w-[300px]" />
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
          <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
            {mode === 'record' && (
              <>
                {activeRecordLane !== null && (
                  <>
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        seekPassToStart();
                      }}
                      title="Перемотать проход в начало 0:00, сохранив все ноты (F5)"
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-3 text-xs font-semibold text-[#CBD5E1] hover:border-[#51DED1]/60"
                    >
                      <Play className="h-3.5 w-3.5 text-[#51DED1]" />
                      С 0:00 [F5]
                    </button>
                    {chart.lanes > 1 && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          const nextLane = (activeRecordLane + 1) % chart.lanes;
                          seekPassToStart(nextLane);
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
                        clearActiveRecordLane();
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
                    const t = transportRef.current?.rewind(5.0);
                    if (t !== undefined) {
                      const rec = liveRecorderRef.current;
                      const corrected = toInputTime(t, configRef.current);
                      rec?.rewindTo(corrected, activeRecordLaneRef.current);
                      prevPassTimeRef.current = corrected;
                      heldLanesRef.current.clear();
                      if (rec) {
                        scene3dRef.current?.rebuildHoldMeshes(
                          rec.notes,
                          chart.lanes,
                          configRef.current.inputMode
                        );
                      }
                      syncHudFromEngine();
                    }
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
                    const rec = liveRecorderRef.current;
                    rec?.undoLast(activeRecordLaneRef.current);
                    if (rec) {
                      scene3dRef.current?.rebuildHoldMeshes(
                        rec.notes,
                        chart.lanes,
                        configRef.current.inputMode
                      );
                    }
                    syncHudFromEngine();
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
                    handleSaveRecording();
                  }}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#51DED1] px-3.5 text-xs font-bold text-[#080B13]"
                >
                  <Save className="h-3.5 w-3.5" />
                  Сохранить [S]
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
                    showToastMsg(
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
                  {config.inputMode === 'any_key' ? 'Любая клавиша' : 'По линиям'}
                </button>

                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    const transport = transportRef.current;
                    if (!transport || paused) return;
                    const { songTime } = transport.snapshot();
                    const inputT = toInputTime(songTime, config);
                    if (!punchRecorderRef.current) {
                      punchStartRef.current = Math.max(0, Math.min(chart.track.duration, inputT));
                      punchRecorderRef.current = new LiveRecorder(
                        chart.keys,
                        chart.track.duration,
                        config.holdThresholdMs / 1000
                      );
                      heldKeysRef.current.clear();
                      heldLanesRef.current.clear();
                      syncHudFromEngine();
                    } else {
                      finishPunchIn(inputT);
                    }
                  }}
                  title="Punch-In Overdub (R)"
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold ${
                    hud.punchActive
                      ? 'border-[#FF718B] bg-[#FF718B]/20 text-[#FF718B]'
                      : 'border-[#2B3B5C] bg-[#0D1324]/92 text-[#A7B5D1] hover:text-[#EBF1FD]'
                  }`}
                >
                  <Radio className="h-3.5 w-3.5" />
                  {hud.punchActive ? 'Punch-In REC' : 'Overdub [R]'}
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
                showToastMsg(nextVis === '3d' ? 'Вид: 3D Трасса' : 'Вид: Классика 2D');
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
              {config.visualMode === '3d' ? '3D Трасса' : 'Классика 2D'}
            </button>

            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                if (config.visualMode === '3d') {
                  const nextCam = config.cameraMode === 'chase' ? 'cinematic' : 'chase';
                  onUpdateConfig({ cameraMode: nextCam });
                  showToastMsg(nextCam === 'cinematic' ? 'Камера 3D: Панорама' : 'Камера 3D: Погоня');
                } else {
                  const nextOri = config.orientation === 'vertical' ? 'horizontal' : 'vertical';
                  onUpdateConfig({ orientation: nextOri });
                  showToastMsg(nextOri === 'horizontal' ? 'Дорожки 2D: Горизонтально' : 'Дорожки 2D: Вертикально');
                }
              }}
              aria-label={config.visualMode === '3d' ? 'Переключить 3D камеру' : 'Переключить ориентацию дорожек'}
              title={config.visualMode === '3d' ? '3D Камера (V)' : 'Ориентация 2D (V)'}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-3 text-xs font-semibold text-[#EBF1FD] hover:border-[#51DED1]/60"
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

            <div className="flex h-10 items-center rounded-xl border border-[#2B3B5C] bg-[#0D1324]/92 px-1">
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

            <FullscreenButton compact tabIndex={-1} onNotice={showToastMsg} />

            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                togglePause();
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

        {/* Bottom Transport Bar + osu!-style Corner FPS/Latency Meter */}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-end justify-between gap-2 font-mono-tabular text-xs text-[#CBD5E1] drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
            <span ref={timeTextRef} className="rounded bg-[#090D18]/85 px-2 py-0.5">
              0.0 / {track.spec.duration.toFixed(1)}s
            </span>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="hidden rounded bg-[#090D18]/85 px-2 py-0.5 sm:inline">
                {mode === 'record'
                  ? activeRecordLane !== null
                    ? `${keyLabel(chart.keys[activeRecordLane])} / Space / Клик — запись кнопки ${activeRecordLane + 1} · Tab — смена кнопки · F5 — с 0:00 · S — сохранить · F11 — Экран`
                    : `${chart.keys.map(keyLabel).join(' ')} · Tab — выбор 1 кнопки · W — радар · F2 — −5с · S — сохранить · F11 — Экран`
                  : config.inputMode === 'any_key'
                    ? `Любая клавиша или клик в ритм · V — ${config.visualMode === '3d' ? '3D Камера' : 'Ориентация 2D'} · P — Пауза · F11 — Экран`
                    : `${chart.keys.map(keyLabel).join(' ')} · По линиям · V — ${config.visualMode === '3d' ? '3D Камера' : 'Ориентация 2D'} · P — Пауза · F11 — Экран`}
              </span>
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
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1C263E]">
            <div
              ref={progressBarRef}
              className="h-full w-full origin-left bg-[#51DED1]"
              style={{ transform: 'scaleX(0)' }}
            />
          </div>
        </div>
      </div>

      {/* Pause Modal */}
      {paused && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#080B13]/85 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Пауза"
            className="w-full max-w-sm rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-6 text-center shadow-2xl"
          >
            <p className="font-mono-tabular text-xs text-[#FFCD6F] uppercase">Пауза</p>
            <h2 className="font-display mt-1 text-2xl font-bold text-[#EBF1FD]">{chartTitle}</h2>
            <p className="mt-1 text-xs text-[#92A1BD]">
              Нажмите P или Esc, чтобы продолжить
            </p>

            <div className="mt-4 rounded-xl border border-[#222F4D] bg-[#0B101E] px-4 py-3 text-left">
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

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={togglePause}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-5 py-3 text-sm font-bold text-[#080B13]"
              >
                <Play className="h-4 w-4 fill-current" />
                Продолжить
              </button>
              {mode === 'record' && (
                <>
                  <button
                    type="button"
                    onClick={() => seekPassToStart()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#EBF1FD] hover:border-[#51DED1]/50"
                  >
                    <Play className="h-4 w-4 text-[#51DED1]" />
                    Проход с 0:00 (сохранить ноты)
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveRecording}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#51DED1]/40 bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#51DED1]"
                  >
                    <Save className="h-4 w-4" />
                    Сохранить карту ({hud.recordedCount} нот)
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleRestart}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3 text-sm font-semibold text-[#EBF1FD] hover:border-[#FF718B]/50"
              >
                <RotateCcw className="h-4 w-4" />
                {mode === 'record' ? 'Сбросить запись и начать заново' : 'Перезапустить'}
              </button>
              <FullscreenButton showLabel fullWidth onNotice={showToastMsg} />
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
      )}
      {/* Pass Finished Modal (Multi-Pass Per-Button Live Mapping) */}
      {mode === 'record' && passFinishedOpen && activeRecordLane !== null && (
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
                    onClick={() => seekPassToStart(laneIdx)}
                    className="rounded-xl border bg-[#0B101E] px-2 py-2 text-center transition-colors hover:bg-[#162038]"
                    style={{
                      borderColor: laneIdx === activeRecordLane ? color : '#24314E',
                    }}
                  >
                    <div className="font-mono-tabular text-xs font-bold" style={{ color }}>
                      {laneIdx + 1}·{keyLabel(k)}
                    </div>
                    <div className="font-mono-tabular text-[11px] text-[#CBD5E1]">
                      {count} нот
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2.5">
              {(() => {
                const nextEmpty = laneCounts.findIndex((c, idx) => idx !== activeRecordLane && c === 0);
                const nextLane =
                  nextEmpty >= 0 ? nextEmpty : (activeRecordLane + 1) % chart.lanes;
                return (
                  <button
                    type="button"
                    onClick={() => seekPassToStart(nextLane)}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-5 py-3 text-sm font-bold text-[#080B13]"
                  >
                    <ChevronRight className="h-4 w-4" />
                    Записать кнопку {nextLane + 1} ({keyLabel(chart.keys[nextLane])}) с 0:00
                  </button>
                );
              })()}
              <button
                type="button"
                onClick={() => {
                  liveRecorderRef.current?.clearLane(activeRecordLane);
                  scene3dRef.current?.rebuildHoldMeshes(
                    liveRecorderRef.current?.notes ?? [],
                    chart.lanes,
                    configRef.current.inputMode
                  );
                  syncHudFromEngine();
                  seekPassToStart(activeRecordLane);
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-2.5 text-sm font-semibold text-[#EBF1FD] hover:border-[#FFCD6F]/60"
              >
                <RotateCcw className="h-4 w-4 text-[#FFCD6F]" />
                Перезаписать кнопку {keyLabel(chart.keys[activeRecordLane])} с 0:00
              </button>
              <button
                type="button"
                onClick={handleSaveRecording}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#51DED1]/50 bg-[#131B2E] px-5 py-2.5 text-sm font-bold text-[#51DED1]"
              >
                <Check className="h-4 w-4" />
                Сохранить готовую карту ({hud.recordedCount} нот)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
