import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Gauge,
  HelpCircle,
  Mic,
  MicOff,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { WebAudioTransport, type LoadedAudioTrack } from '../game/audioEngine';
import { toInputTime } from '../game/calibration';
import { KaraokeJudge, type KaraokeLiveFeedback } from '../game/karaokeJudge';
import { detectPitchYIN, midiToHz, midiToNoteName } from '../game/karaokePitch';
import { KaraokeRecorder } from '../game/karaokeRecorder';
import {
  createPerfSampleState,
  recordPerfSample,
  type PerfSampleState,
} from '../game/perfMetrics';
import type { GameConfig, KaraokeChart, RunSummary } from '../game/types';
import { FullscreenButton } from './FullscreenButton';
import { HotkeyHelpModal } from './HotkeyHelpModal';

interface KaraokeStageProps {
  mode: 'play' | 'record';
  track: LoadedAudioTrack;
  chart: KaraokeChart;
  chartTitle: string;
  config: GameConfig;
  bestScore: number;
  onUpdateConfig: (patch: Partial<GameConfig>) => void;
  onFinishedPlay: (summary: RunSummary) => void;
  onSaveRecordedChart: (name: string, chart: KaraokeChart) => void;
  onExit: () => void;
}

const WHITE_KEYS = [
  { code: 'KeyZ', label: 'Z', offset: 0 },
  { code: 'KeyX', label: 'X', offset: 2 },
  { code: 'KeyC', label: 'C', offset: 4 },
  { code: 'KeyV', label: 'V', offset: 5 },
  { code: 'KeyB', label: 'B', offset: 7 },
  { code: 'KeyN', label: 'N', offset: 9 },
  { code: 'KeyM', label: 'M', offset: 11 },
  { code: 'Comma', label: ',', offset: 12 },
] as const;

// Black # keys positioned between white keys: C#(0.5), D#(1.5), F#(3.5), G#(4.5), A#(5.5)
const BLACK_KEYS = [
  { code: 'KeyS', label: 'S', offset: 1, slotIndex: 0 },
  { code: 'KeyD', label: 'D', offset: 3, slotIndex: 1 },
  { code: 'KeyG', label: 'G', offset: 6, slotIndex: 3 },
  { code: 'KeyH', label: 'H', offset: 8, slotIndex: 4 },
  { code: 'KeyJ', label: 'J', offset: 10, slotIndex: 5 },
] as const;

const ALL_PIANO_KEYS = [...WHITE_KEYS, ...BLACK_KEYS];

interface PitchTrailPoint {
  time: number;
  midi: number;
  onPitch: boolean;
}

export function KaraokeStage({
  mode,
  track,
  chart,
  chartTitle,
  config,
  bestScore,
  onUpdateConfig,
  onFinishedPlay,
  onSaveRecordedChart,
  onExit,
}: KaraokeStageProps) {
  const [paused, setPaused] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micError, setMicError] = useState('');
  const [octaveFree, setOctaveFree] = useState(config.karaokeOctaveFree ?? true);
  const [transpose, setTranspose] = useState(config.karaokeTranspose ?? 0);
  const [pianoOctaveShift, setPianoOctaveShift] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(config.playbackRate ?? 1.0);
  const [vocalCut, setVocalCut] = useState(Boolean(config.karaokeVocalCut));
  const [guideEnabled, setGuideEnabled] = useState((config.karaokeGuideVolume ?? 0.3) > 0.02);
  const [activeKeyCode, setActiveKeyCode] = useState<string | null>(null);
  const [pointerMidi, setPointerMidi] = useState<number>(0);
  const [statusNotice, setStatusNotice] = useState('');

  const [hud, setHud] = useState<{
    songTime: number;
    feedback: KaraokeLiveFeedback;
    recordedCount: number;
    rewinds: number;
    fps: number;
    latencyMs: number;
    perfTier: PerfSampleState['tier'];
  }>({
    songTime: 0,
    feedback: {
      activeNoteIndex: null,
      lastGrade: 'Ready',
      lastCents: null,
      currentMidi: 0,
      onPitch: false,
      score: 0,
      accuracy: 100,
      combo: 0,
      maxCombo: 0,
    },
    recordedCount: chart.notes.length,
    rewinds: 0,
    fps: 60,
    latencyMs: 2.0,
    perfTier: 'good',
  });

  const baseMidiAnchor = useMemo(() => {
    if (chart.notes.length === 0) return 60;
    const sorted = chart.notes.map((n) => n.midi).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    return Math.max(48, Math.min(72, Math.floor(med / 12) * 12));
  }, [chart.notes]);

  const effectiveBaseMidi = Math.max(36, Math.min(84, baseMidiAnchor + pianoOctaveShift + transpose));

  const pitchBounds = useMemo(() => {
    if (chart.notes.length === 0) return { minMidi: 48, maxMidi: 74 };
    let lo = 127;
    let hi = 0;
    for (const n of chart.notes) {
      const m = n.midi + transpose;
      if (m < lo) lo = m;
      if (m > hi) hi = m;
    }
    return {
      minMidi: Math.max(36, lo - 5),
      maxMidi: Math.min(86, Math.max(lo + 14, hi + 5)),
    };
  }, [chart.notes, transpose]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transportRef = useRef<WebAudioTransport | null>(null);
  const judgeRef = useRef<KaraokeJudge | null>(null);
  const recorderRef = useRef<KaraokeRecorder | null>(null);
  const finishedRef = useRef(false);
  const pausedRef = useRef(false);
  const lastGuidedPhraseRef = useRef<number>(-1);
  const canvasDraggingRef = useRef(false);
  const configRef = useRef(config);
  configRef.current = config;

  const guideStateRef = useRef({ guideEnabled, guideVol: config.karaokeGuideVolume ?? 0.3, transpose });
  guideStateRef.current = {
    guideEnabled,
    guideVol: config.karaokeGuideVolume ?? 0.3,
    transpose,
  };

  const manualMidiRef = useRef<number>(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micTimeBufRef = useRef<Float32Array | null>(null);
  const micWorkBufRef = useRef<Float32Array | null>(null);
  const monitorOscRef = useRef<{ ctx: AudioContext; osc: OscillatorNode; gain: GainNode } | null>(
    null
  );
  const pitchTrailRef = useRef<PitchTrailPoint[]>([]);
  const perfRef = useRef<PerfSampleState>(createPerfSampleState());

  const onFinishedRef = useRef(onFinishedPlay);
  onFinishedRef.current = onFinishedPlay;

  useEffect(() => {
    document.body.dataset.state = paused
      ? 'paused'
      : mode === 'record'
        ? 'karaoke_record'
        : 'karaoke_play';
  }, [paused, mode]);

  const stopMonitorTone = useCallback(() => {
    const mon = monitorOscRef.current;
    if (!mon) return;
    try {
      mon.gain.gain.setTargetAtTime(0.0001, mon.ctx.currentTime, 0.02);
    } catch {
      // ignore
    }
  }, []);

  const playMonitorTone = useCallback((midi: number) => {
    if (configRef.current.muted || midi <= 0) return;
    try {
      let mon = monitorOscRef.current;
      if (!mon) {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        gain.gain.value = 0.0001;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        mon = { ctx, osc, gain };
        monitorOscRef.current = mon;
      }
      if (mon.ctx.state === 'suspended') {
        void mon.ctx.resume();
      }
      mon.osc.frequency.setValueAtTime(midiToHz(midi), mon.ctx.currentTime);
      mon.gain.gain.setTargetAtTime(
        Math.min(0.12, configRef.current.volume * 0.16),
        mon.ctx.currentTime,
        0.015
      );
    } catch {
      // ignore
    }
  }, []);

  const stopMicrophone = useCallback(() => {
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    micAnalyserRef.current = null;
    setMicActive(false);
  }, []);

  const toggleMicrophone = useCallback(async () => {
    if (micActive) {
      stopMicrophone();
      return;
    }
    setMicError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('Микрофон недоступен в этом браузере. Используйте клавиатуру Z..M / S D G H J.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      if (ctx.state === 'suspended') await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      micAnalyserRef.current = analyser;
      micTimeBufRef.current = new Float32Array(analyser.fftSize);
      micWorkBufRef.current = new Float32Array(Math.ceil(ctx.sampleRate / 75) + 4);
      setMicActive(true);
      setStatusNotice('Микрофон активен · Пойте в такт нотам!');
      window.setTimeout(() => setStatusNotice(''), 2500);
    } catch {
      setMicError('Доступ к микрофону отклонён или устройство не найдено. Доступна игра с клавиш или пиано-ролла.');
      stopMicrophone();
    }
  }, [micActive, stopMicrophone]);

  // Initialize transport + judge/recorder
  useEffect(() => {
    finishedRef.current = false;
    pausedRef.current = false;
    lastGuidedPhraseRef.current = -1;
    setPaused(false);
    pitchTrailRef.current = [];
    perfRef.current = createPerfSampleState();

    const transport = new WebAudioTransport(
      track.buffer,
      track.spec.duration,
      config.volume,
      config.muted,
      playbackRate,
      vocalCut
    );
    transportRef.current = transport;
    judgeRef.current = new KaraokeJudge(chart, octaveFree, transpose);
    recorderRef.current = new KaraokeRecorder(
      track.spec.duration,
      chart.notes,
      chart.notes.map((n) => n.lyric).filter(Boolean)
    );
    transport.play(0.2);

    return () => {
      transport.dispose();
      transportRef.current = null;
      stopMicrophone();
      stopMonitorTone();
      if (monitorOscRef.current) {
        void monitorOscRef.current.ctx.close().catch(() => {});
        monitorOscRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, chart, mode]);

  useEffect(() => {
    transportRef.current?.setVolume(config.volume, config.muted);
  }, [config.volume, config.muted]);

  useEffect(() => {
    transportRef.current?.setPlaybackRate(playbackRate);
    onUpdateConfig({ playbackRate });
  }, [playbackRate, onUpdateConfig]);

  useEffect(() => {
    transportRef.current?.setVocalCut(vocalCut);
    onUpdateConfig({ karaokeVocalCut: vocalCut });
  }, [vocalCut, onUpdateConfig]);

  useEffect(() => {
    if (judgeRef.current) {
      judgeRef.current.transposeSemitones = transpose;
    }
    onUpdateConfig({ karaokeTranspose: transpose });
  }, [transpose, onUpdateConfig]);

  useEffect(() => {
    onUpdateConfig({ karaokeOctaveFree: octaveFree });
    if (judgeRef.current && judgeRef.current.octaveFree !== octaveFree) {
      const prev = judgeRef.current;
      const next = new KaraokeJudge(prev.chart, octaveFree, transpose);
      next.score = prev.score;
      next.combo = prev.combo;
      next.maxCombo = prev.maxCombo;
      next.counts = { ...prev.counts };
      next.pitchErrorsCents = [...prev.pitchErrorsCents];
      for (let i = 0; i < prev.phrases.length && i < next.phrases.length; i++) {
        next.phrases[i] = { ...prev.phrases[i] };
      }
      judgeRef.current = next;
    }
  }, [octaveFree, transpose, onUpdateConfig]);

  const handleTogglePause = useCallback(() => {
    const t = transportRef.current;
    if (!t || finishedRef.current) return;
    setPaused((prev) => {
      const next = !prev;
      pausedRef.current = next;
      if (next) {
        t.pause();
        stopMonitorTone();
        manualMidiRef.current = 0;
        setActiveKeyCode(null);
        setPointerMidi(0);
      } else {
        t.play(0.12);
      }
      return next;
    });
  }, [stopMonitorTone]);

  const seekToTime = useCallback(
    (targetSec: number) => {
      const t = transportRef.current;
      if (!t || finishedRef.current) return;
      const clamped = Math.max(0, Math.min(track.spec.duration - 0.1, targetSec));
      t.seek(clamped);
      pitchTrailRef.current = [];
      lastGuidedPhraseRef.current = -1;
      if (mode === 'play' && judgeRef.current) {
        judgeRef.current.seekTo(clamped);
      } else if (mode === 'record' && recorderRef.current) {
        recorderRef.current.rewindTo(clamped);
      }
      setStatusNotice(`Перемотка: ${clamped.toFixed(1)}с`);
      window.setTimeout(() => setStatusNotice(''), 1500);
    },
    [mode, track.spec.duration]
  );

  const handleRewind5s = useCallback(() => {
    if (mode !== 'record') return;
    const t = transportRef.current;
    const rec = recorderRef.current;
    if (!t || !rec) return;
    const target = Math.max(0, t.snapshot().songTime - 5);
    rec.rewindTo(target);
    t.seek(target);
    pitchTrailRef.current = [];
    setStatusNotice(`Перемотка −5с (${rec.notes.length} фраз)`);
    window.setTimeout(() => setStatusNotice(''), 2000);
  }, [mode]);

  const handleUndoLast = useCallback(() => {
    if (mode !== 'record') return;
    const rec = recorderRef.current;
    if (!rec) return;
    const removed = rec.undoLast();
    if (removed) {
      setStatusNotice(`Удалена фраза "${removed.lyric}"`);
      window.setTimeout(() => setStatusNotice(''), 2000);
    }
  }, [mode]);

  const handleRestartFromZero = useCallback(
    (keepRecordedNotes: boolean) => {
      const t = transportRef.current;
      if (!t) return;
      finishedRef.current = false;
      pausedRef.current = false;
      lastGuidedPhraseRef.current = -1;
      setPaused(false);
      pitchTrailRef.current = [];
      t.seek(0);
      t.play(0.15);

      if (mode === 'play') {
        judgeRef.current = new KaraokeJudge(chart, octaveFree, transpose);
      } else if (recorderRef.current && !keepRecordedNotes) {
        recorderRef.current = new KaraokeRecorder(track.spec.duration, []);
      }
    },
    [mode, chart, octaveFree, transpose, track.spec.duration]
  );

  const handleSaveRecord = useCallback(() => {
    const rec = recorderRef.current;
    const t = transportRef.current;
    if (!rec || !t) return;
    const snap = t.snapshot();
    rec.releaseAll(snap.songTime);
    const saved = rec.toChart(track.spec, `Live-вокал (${rec.notes.length} фраз)`);
    onSaveRecordedChart(`${track.spec.name} · Live-вокал`, saved);
  }, [track.spec, onSaveRecordedChart]);

  const toggleHelpModal = useCallback(
    (force?: boolean) => {
      setHelpOpen((prev) => {
        const next = force !== undefined ? force : !prev;
        const t = transportRef.current;
        if (next && t && !pausedRef.current) {
          t.pause();
        } else if (!next && t && !pausedRef.current) {
          t.play(0.12);
        }
        return next;
      });
    },
    []
  );

  // Keyboard shortcuts & 12-semitone chromatic piano strip controls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === '?' || e.code === 'F1' || (e.code === 'Slash' && e.shiftKey)) {
        e.preventDefault();
        toggleHelpModal();
        return;
      }
      if (helpOpen && e.code === 'Escape') {
        e.preventDefault();
        toggleHelpModal(false);
        return;
      }
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        handleTogglePause();
        return;
      }
      if (e.code === 'KeyM') {
        e.preventDefault();
        onUpdateConfig({ muted: !configRef.current.muted });
        return;
      }
      if (e.code === 'BracketLeft') {
        e.preventDefault();
        setPianoOctaveShift((s) => Math.max(-24, s - 12));
        return;
      }
      if (e.code === 'BracketRight') {
        e.preventDefault();
        setPianoOctaveShift((s) => Math.min(24, s + 12));
        return;
      }
      if (pausedRef.current || helpOpen) return;

      if (mode === 'record') {
        if (e.code === 'F2') {
          e.preventDefault();
          handleRewind5s();
          return;
        }
        if (e.code === 'Backspace') {
          e.preventDefault();
          handleUndoLast();
          return;
        }
        if (e.code === 'F5') {
          e.preventDefault();
          handleRestartFromZero(true);
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
          e.preventDefault();
          handleSaveRecord();
          return;
        }
      }

      const binding = ALL_PIANO_KEYS.find((b) => b.code === e.code);
      if (binding) {
        e.preventDefault();
        const targetMidi = Math.max(36, Math.min(84, effectiveBaseMidi + binding.offset));
        manualMidiRef.current = targetMidi;
        setActiveKeyCode(binding.code);
        playMonitorTone(targetMidi);

        if (mode === 'record' && recorderRef.current && transportRef.current) {
          const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
          recorderRef.current.manualNoteDown(t, targetMidi, e.shiftKey);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const binding = ALL_PIANO_KEYS.find((b) => b.code === e.code);
      if (binding) {
        if (activeKeyCode === binding.code) {
          manualMidiRef.current = 0;
          setActiveKeyCode(null);
          stopMonitorTone();
        }
        if (mode === 'record' && recorderRef.current && transportRef.current) {
          const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
          recorderRef.current.manualNoteUp(t);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    mode,
    effectiveBaseMidi,
    activeKeyCode,
    helpOpen,
    onUpdateConfig,
    handleTogglePause,
    handleRewind5s,
    handleUndoLast,
    handleRestartFromZero,
    handleSaveRecord,
    playMonitorTone,
    stopMonitorTone,
    toggleHelpModal,
  ]);

  // Main 60 FPS Karaoke Render & Pitch Loop
  useEffect(() => {
    let rafId = 0;
    let prevMs = performance.now();
    let lastHudFlushMs = 0;

    const frame = (nowMs: number) => {
      const workStart = performance.now();
      const dtMs = Math.max(4, Math.min(64, nowMs - prevMs));
      const dtSec = dtMs / 1000;
      prevMs = nowMs;

      const transport = transportRef.current;
      const judge = judgeRef.current;
      const rec = recorderRef.current;
      const canvas = canvasRef.current;

      if (transport && canvas) {
        const snap = transport.snapshot();
        const songTime = snap.songTime;
        const speedMul = transport.getPlaybackRate();

        // 1. Sample Vocal Pitch (Manual synth key/pointer takes immediate priority, else live Mic YIN with noiseGate)
        let sungHz = 0;
        let confidence = 0;
        let fromMic = false;
        if (!pausedRef.current) {
          if (manualMidiRef.current > 0) {
            sungHz = midiToHz(manualMidiRef.current);
            confidence = 1.0;
          } else if (
            micAnalyserRef.current &&
            micTimeBufRef.current &&
            micCtxRef.current
          ) {
            micAnalyserRef.current.getFloatTimeDomainData(
              micTimeBufRef.current as Float32Array<ArrayBuffer>
            );
            const est = detectPitchYIN(
              micTimeBufRef.current,
              micCtxRef.current.sampleRate,
              micWorkBufRef.current ?? undefined
            );
            const gate = configRef.current.micNoiseGate ?? 0.008;
            if (est.rms >= gate) {
              sungHz = est.hz;
              confidence = est.confidence;
              fromMic = true;
            }
          }
        }

        // 2. Judge or Record + Guide Synth on phrase entry
        let liveFb: KaraokeLiveFeedback = {
          activeNoteIndex: null,
          lastGrade: judge?.lastGrade ?? 'Ready',
          lastCents: judge?.lastCents ?? null,
          currentMidi: sungHz > 0 ? 69 + 12 * Math.log2(sungHz / 440) : 0,
          onPitch: false,
          score: judge?.score ?? 0,
          accuracy: judge?.accuracy ?? 100,
          combo: judge?.combo ?? 0,
          maxCombo: judge?.maxCombo ?? 0,
        };

        if (!pausedRef.current && !finishedRef.current) {
          const micCompSec = fromMic ? (configRef.current.micOffsetMs ?? 0) / 1000 : 0;
          const inputTime = toInputTime(songTime, configRef.current) + micCompSec;
          const judgeDt = dtSec * speedMul;

          if (mode === 'play' && judge) {
            liveFb = judge.updateFrame(inputTime, sungHz, confidence, judgeDt);
            const gs = guideStateRef.current;
            if (
              gs.guideEnabled &&
              liveFb.activeNoteIndex !== null &&
              liveFb.activeNoteIndex !== lastGuidedPhraseRef.current
            ) {
              lastGuidedPhraseRef.current = liveFb.activeNoteIndex;
              const targetNote = chart.notes[liveFb.activeNoteIndex];
              if (targetNote) {
                transport.triggerGuideMidi(
                  targetNote.midi + gs.transpose,
                  Math.min(0.45, targetNote.duration / Math.max(0.5, speedMul)),
                  Math.max(0.25, gs.guideVol)
                );
              }
            }
          } else if (mode === 'record' && rec && manualMidiRef.current <= 0 && micActive) {
            const estMidi = sungHz > 0 ? 69 + 12 * Math.log2(sungHz / 440) : 0;
            rec.feedVoiceFrame(inputTime, estMidi, confidence);
          }

          if (liveFb.currentMidi > 0 && confidence >= 0.45) {
            pitchTrailRef.current.push({
              time: songTime,
              midi: liveFb.currentMidi,
              onPitch: liveFb.onPitch,
            });
            if (pitchTrailRef.current.length > 260) {
              pitchTrailRef.current.shift();
            }
          }
        }

        // 3. Finish song cleanly
        if (
          !finishedRef.current &&
          !pausedRef.current &&
          (snap.state === 'finished' || songTime >= track.spec.duration - 0.04)
        ) {
          finishedRef.current = true;
          stopMonitorTone();
          if (mode === 'play' && judge) {
            const summary = judge.buildSummary(chartTitle, bestScore);
            onFinishedRef.current({ ...summary, playbackRate: speedMul });
          } else if (mode === 'record' && rec) {
            rec.releaseAll(track.spec.duration);
          }
        }

        // 4. Draw SingStar-Style Piano Roll Canvas
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
          bgGrad.addColorStop(0, '#090D18');
          bgGrad.addColorStop(1, '#10182B');
          ctx.fillStyle = bgGrad;
          ctx.fillRect(0, 0, w, h);

          const { minMidi, maxMidi } = pitchBounds;
          const midiSpan = Math.max(8, maxMidi - minMidi);
          const padY = 26;
          const plotH = h - padY * 2;
          const midiToY = (m: number) =>
            padY + (1 - Math.max(0, Math.min(1, (m - minMidi) / midiSpan))) * plotH;

          ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
          for (let m = Math.ceil(minMidi / 2) * 2; m <= maxMidi; m += 2) {
            const y = midiToY(m);
            const isC = m % 12 === 0;
            ctx.strokeStyle = isC ? 'rgba(81, 222, 209, 0.20)' : 'rgba(146, 161, 189, 0.09)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(46, y);
            ctx.lineTo(w, y);
            ctx.stroke();

            ctx.fillStyle = isC ? '#51DED1' : '#64748B';
            ctx.fillText(midiToNoteName(m), 8, y + 4);
          }

          const pastWindow = 1.6;
          const futureWindow = 5.4;
          const totalWindow = pastWindow + futureWindow;
          const playheadX = Math.round(w * 0.26);
          const pxPerSec = (w - 46) / totalWindow;
          const timeToX = (t: number) => playheadX + (t - songTime) * pxPerSec;

          ctx.strokeStyle = 'rgba(235, 241, 253, 0.45)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(playheadX, 12);
          ctx.lineTo(playheadX, h - 12);
          ctx.stroke();

          const notesToDraw = mode === 'record' && rec ? rec.notes : chart.notes;

          for (let i = 0; i < notesToDraw.length; i++) {
            const n = notesToDraw[i];
            if (n.time + n.duration < songTime - pastWindow - 0.5) continue;
            if (n.time > songTime + futureWindow + 0.5) break;

            const x1 = Math.max(46, timeToX(n.time));
            const x2 = timeToX(n.time + n.duration);
            const barW = Math.max(12, x2 - x1);
            const cy = midiToY(n.midi + transpose);
            const barH = 22;
            const y = cy - barH / 2;

            const isCurrent = liveFb.activeNoteIndex === i;
            const phraseState = judge?.phrases[i];
            const fillRatio =
              phraseState && phraseState.totalSampledSec > 0
                ? Math.min(1, phraseState.matchedSec / phraseState.totalSampledSec)
                : 0;

            const baseColor = n.isGolden ? '#FFCD6F' : '#51DED1';
            ctx.fillStyle = n.isGolden
              ? 'rgba(255, 205, 111, 0.22)'
              : 'rgba(81, 222, 209, 0.20)';
            ctx.beginPath();
            ctx.roundRect(x1, y, barW, barH, 11);
            ctx.fill();

            if (fillRatio > 0.02) {
              ctx.fillStyle = baseColor;
              ctx.beginPath();
              ctx.roundRect(x1, y, Math.max(10, barW * fillRatio), barH, 11);
              ctx.fill();
            }

            ctx.strokeStyle = isCurrent ? '#FFFFFF' : baseColor;
            ctx.lineWidth = isCurrent ? 2.2 : 1.4;
            ctx.beginPath();
            ctx.roundRect(x1, y, barW, barH, 11);
            ctx.stroke();

            ctx.fillStyle = fillRatio > 0.55 ? '#080B13' : '#EBF1FD';
            ctx.font = 'bold 12px Inter, system-ui, sans-serif';
            ctx.fillText(n.lyric, x1 + 8, y + 15);
          }

          const trail = pitchTrailRef.current;
          if (trail.length > 1) {
            ctx.lineWidth = 3;
            ctx.beginPath();
            let started = false;
            for (let k = 0; k < trail.length; k++) {
              const pt = trail[k];
              if (songTime - pt.time > pastWindow + 0.3) continue;
              const px = timeToX(pt.time);
              if (px < 46) continue;
              const py = midiToY(pt.midi);
              if (!started) {
                ctx.moveTo(px, py);
                started = true;
              } else {
                ctx.lineTo(px, py);
              }
            }
            ctx.strokeStyle = liveFb.onPitch ? '#9AE489' : '#FF9EB4';
            ctx.stroke();
          }

          if (liveFb.currentMidi > 0) {
            const cy = midiToY(liveFb.currentMidi);
            ctx.fillStyle = liveFb.onPitch ? '#51DED1' : '#FFCD6F';
            ctx.beginPath();
            ctx.arc(playheadX, cy, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#FFFFFF';
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }

        // 5. Perf telemetry + throttled HUD update
        const workMs = performance.now() - workStart;
        const shouldFlush = recordPerfSample(perfRef.current, nowMs, dtMs, workMs, 75);
        if (shouldFlush || nowMs - lastHudFlushMs > 85) {
          lastHudFlushMs = nowMs;
          setHud({
            songTime,
            feedback: liveFb,
            recordedCount: rec?.notes.length ?? chart.notes.length,
            rewinds: rec?.rewindCount ?? 0,
            fps: perfRef.current.fps,
            latencyMs: perfRef.current.latencyMs,
            perfTier: perfRef.current.tier,
          });
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [mode, chart, chartTitle, bestScore, pitchBounds, transpose, micActive, track.spec.duration, stopMonitorTone]);

  const activeNotes = mode === 'record' && recorderRef.current ? recorderRef.current.notes : chart.notes;
  const currentPhraseIdx = useMemo(() => {
    if (hud.feedback.activeNoteIndex !== null) return hud.feedback.activeNoteIndex;
    const idx = activeNotes.findIndex((n) => n.time >= hud.songTime - 0.15);
    return idx >= 0 ? idx : Math.max(0, activeNotes.length - 1);
  }, [activeNotes, hud.feedback.activeNoteIndex, hud.songTime]);

  const lyricWindow = useMemo(
    () => activeNotes.slice(Math.max(0, currentPhraseIdx - 1), currentPhraseIdx + 9),
    [activeNotes, currentPhraseIdx]
  );

  const handlePianoDown = (code: string, offset: number) => {
    if (pausedRef.current) return;
    const midi = Math.max(36, Math.min(84, effectiveBaseMidi + offset));
    manualMidiRef.current = midi;
    setActiveKeyCode(code);
    playMonitorTone(midi);
    if (mode === 'record' && recorderRef.current && transportRef.current) {
      const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
      recorderRef.current.manualNoteDown(t, midi, false);
    }
  };

  const handlePianoUp = () => {
    manualMidiRef.current = 0;
    setActiveKeyCode(null);
    setPointerMidi(0);
    stopMonitorTone();
    if (mode === 'record' && recorderRef.current && transportRef.current) {
      const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
      recorderRef.current.manualNoteUp(t);
    }
  };

  // Pointer-on-Canvas Piano Roll Pitch Control
  const yClientToMidi = (clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return 60;
    const rect = canvas.getBoundingClientRect();
    const yCanvas = ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    const padY = 26;
    const plotH = Math.max(1, canvas.height - padY * 2);
    const norm = 1 - Math.max(0, Math.min(1, (yCanvas - padY) / plotH));
    const { minMidi, maxMidi } = pitchBounds;
    return Math.round(minMidi + norm * Math.max(8, maxMidi - minMidi));
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (pausedRef.current) return;
    canvasDraggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const midi = yClientToMidi(e.clientY);
    manualMidiRef.current = midi;
    setPointerMidi(midi);
    playMonitorTone(midi);
    if (mode === 'record' && recorderRef.current && transportRef.current) {
      const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
      recorderRef.current.manualNoteDown(t, midi, e.shiftKey);
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canvasDraggingRef.current || pausedRef.current) return;
    const midi = yClientToMidi(e.clientY);
    if (midi !== manualMidiRef.current) {
      manualMidiRef.current = midi;
      setPointerMidi(midi);
      playMonitorTone(midi);
      if (mode === 'record' && recorderRef.current && transportRef.current) {
        const t = toInputTime(transportRef.current.snapshot().songTime, configRef.current);
        recorderRef.current.manualNoteDown(t, midi, e.shiftKey);
      }
    }
  };

  const handleCanvasPointerUp = () => {
    if (!canvasDraggingRef.current) return;
    canvasDraggingRef.current = false;
    handlePianoUp();
  };

  const cycleRate = () => {
    setPlaybackRate((r) => (r < 0.9 ? 1.0 : r < 1.1 ? 1.25 : 0.75));
  };

  const progressPct = Math.max(
    0,
    Math.min(100, (hud.songTime / Math.max(0.1, track.spec.duration)) * 100)
  );

  return (
    <div className="flex min-h-dvh w-full flex-col justify-between bg-[#080B13] px-4 py-4 sm:px-6">
      {/* Top HUD */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#222F4D] bg-[#10172A]/95 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={`rounded-md px-2 py-0.5 font-mono-tabular text-[10px] font-bold uppercase ${
                mode === 'record'
                  ? 'bg-[#FF718B]/20 text-[#FF718B]'
                  : 'bg-[#51DED1]/20 text-[#51DED1]'
              }`}
            >
              {mode === 'record' ? 'LIVE-ВОКАЛ · ЗАПИСЬ' : 'КАРАОКЕ · ПЕНИЕ'}
            </span>
            <h1 className="truncate font-display text-sm font-bold text-[#EBF1FD] sm:text-base">
              {chartTitle}
            </h1>
          </div>
          <div className="mt-1 font-mono-tabular text-xs text-[#92A1BD]">
            Нота:{' '}
            <strong className="text-[#51DED1]">
              {hud.feedback.currentMidi > 0 ? midiToNoteName(hud.feedback.currentMidi) : '—'}
            </strong>
            {pointerMidi > 0 && (
              <span className="ml-2 text-[#A88DFF]">(Roll {midiToNoteName(pointerMidi)})</span>
            )}
            {hud.feedback.lastCents !== null && Math.abs(hud.feedback.lastCents) <= 200 && (
              <span className="ml-2 text-[#FFCD6F]">
                ({hud.feedback.lastCents >= 0 ? '+' : ''}
                {hud.feedback.lastCents.toFixed(0)} c)
              </span>
            )}
            <span className="ml-3 text-[#CBD5E1]">{hud.feedback.lastGrade}</span>
          </div>
        </div>

        {/* Score / Record Counters */}
        {mode === 'play' ? (
          <div className="flex items-center gap-5 font-mono-tabular">
            <div className="text-right">
              <div className="text-[10px] text-[#7E8EAC]">СЧЁТ</div>
              <div className="text-lg font-extrabold text-[#EBF1FD]">
                {hud.feedback.score.toLocaleString('ru-RU')}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] text-[#7E8EAC]">ТОЧНОСТЬ</div>
              <div className="text-lg font-extrabold text-[#51DED1]">
                {hud.feedback.accuracy.toFixed(1)}%
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] text-[#7E8EAC]">КОМБО</div>
              <div className="text-lg font-extrabold text-[#FFCD6F]">{hud.feedback.combo}x</div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-xs">
            <span className="rounded-lg bg-[#0B101E] px-2.5 py-1.5 text-[#51DED1]">
              Фраз: <strong>{hud.recordedCount}</strong>
            </span>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                handleRewind5s();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-2.5 py-1.5 text-[#EBF1FD]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#FFCD6F]" />
              −5с (F2)
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                handleUndoLast();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#2B3B5C] bg-[#161F36] px-2.5 py-1.5 text-[#EBF1FD]"
            >
              <Undo2 className="h-3.5 w-3.5 text-[#A88DFF]" />
              Отмена
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                handleSaveRecord();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#51DED1] px-3 py-1.5 font-bold text-[#080B13]"
            >
              <Save className="h-3.5 w-3.5" />
              Сохранить
            </button>
          </div>
        )}

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              void toggleMicrophone();
            }}
            className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold ${
              micActive
                ? 'bg-[#FF718B] text-[#080B13]'
                : 'border border-[#2B3B5C] bg-[#161F36] text-[#EBF1FD]'
            }`}
          >
            {micActive ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
            {micActive ? 'Мик: Вкл' : 'Микрофон'}
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              setVocalCut((v) => !v);
            }}
            title={
              track.buffer && track.buffer.numberOfChannels >= 2
                ? 'Подавить центральный вокал (L-R минусовка)'
                : 'Моно/синтез-трек: подавление вокала работает только со стереотреками'
            }
            className={`inline-flex h-9 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold ${
              vocalCut
                ? 'border-[#FF9EB4] bg-[#2C1421] text-[#FF9EB4]'
                : 'border-[#2B3B5C] bg-[#161F36] text-[#CBD5E1]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {vocalCut ? 'Минусовка' : 'Оригинал'}
          </button>

          {mode === 'play' && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                const next = !guideEnabled;
                setGuideEnabled(next);
                onUpdateConfig({ karaokeGuideVolume: next ? Math.max(0.3, config.karaokeGuideVolume ?? 0.3) : 0 });
              }}
              title="Мягкая подсказка мелодии на входе во фразу"
              className={`inline-flex h-9 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold ${
                guideEnabled
                  ? 'border-[#51DED1] bg-[#102631] text-[#51DED1]'
                  : 'border-[#2B3B5C] bg-[#161F36] text-[#92A1BD]'
              }`}
            >
              <Music2 className="h-3.5 w-3.5" />
              Гид
            </button>
          )}

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              cycleRate();
            }}
            data-testid="karaoke-rate-btn"
            title="Скорость практики (0.75x / 1.0x / 1.25x)"
            className="inline-flex h-9 items-center gap-1 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-2.5 font-mono-tabular text-xs font-semibold text-[#A88DFF]"
          >
            <Gauge className="h-3.5 w-3.5" />
            {playbackRate === 1 ? '1.0x' : `${playbackRate}x`}
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              setOctaveFree((v) => !v);
            }}
            className="h-9 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-2.5 text-xs font-semibold text-[#CBD5E1]"
          >
            Октава: {octaveFree ? 'Любая' : 'Точная'}
          </button>

          <div className="flex h-9 items-center gap-1 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-1.5 font-mono-tabular text-xs">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Понизить тональность"
              onClick={(e) => {
                e.currentTarget.blur();
                setTranspose((v) => Math.max(-12, v - 1));
              }}
              className="px-1 text-[#CBD5E1] hover:text-[#51DED1]"
            >
              −
            </button>
            <span className="min-w-[2.6rem] text-center text-[#FFCD6F]">
              {transpose >= 0 ? `+${transpose}` : transpose} st
            </span>
            <button
              type="button"
              tabIndex={-1}
              aria-label="Повысить тональность"
              onClick={(e) => {
                e.currentTarget.blur();
                setTranspose((v) => Math.min(12, v + 1));
              }}
              className="px-1 text-[#CBD5E1] hover:text-[#51DED1]"
            >
              +
            </button>
          </div>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onUpdateConfig({ muted: !config.muted });
            }}
            aria-label={config.muted ? 'Включить звук' : 'Выключить звук'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#161F36] text-[#CBD5E1]"
          >
            {config.muted ? <VolumeX className="h-4 w-4 text-[#FF718B]" /> : <Volume2 className="h-4 w-4 text-[#51DED1]" />}
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              toggleHelpModal(true);
            }}
            aria-label="Справка по клавишам"
            title="Горячие клавиши (?)"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#2B3B5C] bg-[#161F36] font-mono-tabular text-xs font-bold text-[#A7B5D1] hover:text-[#51DED1]"
          >
            <HelpCircle className="h-4 w-4" />
          </button>

          <FullscreenButton compact />

          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              handleTogglePause();
            }}
            aria-label="Пауза"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-3 text-xs font-semibold text-[#EBF1FD]"
          >
            <Pause className="h-3.5 w-3.5" />
            Пауза
          </button>
        </div>
      </header>

      {micError && (
        <div className="mt-2 rounded-xl border border-[#FFCD6F]/50 bg-[#1B2133] px-4 py-2 text-xs text-[#FFCD6F]">
          {micError}
        </div>
      )}
      {statusNotice && (
        <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-[#51DED1]/40 bg-[#0F1E2E] px-4 py-2 text-xs font-semibold text-[#51DED1]">
          <Check className="h-3.5 w-3.5" />
          {statusNotice}
        </div>
      )}

      {/* Main Scrolling Piano Roll (Interactive Pointer Pitch Input) */}
      <div className="my-3 flex flex-1 flex-col gap-3">
        <div className="relative flex-1 overflow-hidden rounded-2xl border border-[#222F4D] bg-[#090D18]">
          <canvas
            ref={canvasRef}
            data-testid="karaoke-canvas"
            width={1280}
            height={380}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            title="Зажмите и двигайте вверх/вниз по полю для пения курсором"
            className="h-full min-h-[280px] w-full cursor-ns-resize touch-none"
          />
        </div>

        {/* Synchronized Lyrics Teleprompter */}
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-[#222F4D] bg-[#10172A] px-5 py-3">
          {lyricWindow.length > 0 ? (
            lyricWindow.map((n, idx) => {
              const globalIdx = Math.max(0, currentPhraseIdx - 1) + idx;
              const isCurrent =
                hud.songTime >= n.time - 0.05 && hud.songTime <= n.time + n.duration + 0.08;
              const isPast = hud.songTime > n.time + n.duration + 0.08;
              return (
                <span
                  key={`${n.time}-${globalIdx}`}
                  className={`font-display text-lg transition-all sm:text-2xl ${
                    isCurrent
                      ? n.isGolden
                        ? 'scale-110 font-extrabold text-[#FFCD6F]'
                        : 'scale-110 font-extrabold text-[#51DED1]'
                      : isPast
                        ? 'font-medium text-[#64748B]'
                        : 'font-semibold text-[#CBD5E1]'
                  }`}
                >
                  {n.lyric}
                </span>
              );
            })
          ) : (
            <span className="text-sm text-[#92A1BD]">
              Нажмите «Микрофон», водите курсором по полю выше или играйте ноты на клавиатуре Z..M / S D G H J
            </span>
          )}
        </div>

        {/* 12-Semitone Chromatic Keyboard Piano Strip */}
        <div className="rounded-2xl border border-[#222F4D] bg-[#0F1526] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#92A1BD]">
            <span>
              Хроматическое пианино (<strong className="text-[#EBF1FD]">Z–M / ,</strong> белые ·{' '}
              <strong className="text-[#FFCD6F]">S D · G H J</strong> диезы #)
            </span>
            <div className="flex items-center gap-2 font-mono-tabular">
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setPianoOctaveShift((s) => Math.max(-24, s - 12));
                }}
                className="rounded border border-[#2B3B5C] bg-[#161F36] px-2 py-0.5 text-[#CBD5E1] hover:text-[#51DED1]"
              >
                Окт − [
              </button>
              <span className="text-[#EBF1FD]">
                {midiToNoteName(effectiveBaseMidi)} – {midiToNoteName(effectiveBaseMidi + 12)}
              </span>
              <button
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  setPianoOctaveShift((s) => Math.min(24, s + 12));
                }}
                className="rounded border border-[#2B3B5C] bg-[#161F36] px-2 py-0.5 text-[#CBD5E1] hover:text-[#51DED1]"
              >
                + ]
              </button>
            </div>
          </div>

          {/* White + Black # Piano Layout */}
          <div className="relative select-none">
            <div className="grid grid-cols-8 gap-1.5">
              {WHITE_KEYS.map((b) => {
                const midi = effectiveBaseMidi + b.offset;
                const active = activeKeyCode === b.code;
                return (
                  <button
                    key={b.code}
                    type="button"
                    tabIndex={-1}
                    onMouseDown={() => handlePianoDown(b.code, b.offset)}
                    onMouseUp={handlePianoUp}
                    onMouseLeave={() => {
                      if (active) handlePianoUp();
                    }}
                    onTouchStart={(e) => {
                      e.preventDefault();
                      handlePianoDown(b.code, b.offset);
                    }}
                    onTouchEnd={handlePianoUp}
                    className={`flex h-16 flex-col items-center justify-end rounded-xl border pb-1.5 font-mono-tabular transition-all ${
                      active
                        ? 'border-[#51DED1] bg-[#51DED1] text-[#080B13] scale-[0.98]'
                        : 'border-[#273554] bg-[#151F36] text-[#EBF1FD] hover:border-[#51DED1]/50'
                    }`}
                  >
                    <span className="text-xs font-bold">{midiToNoteName(midi)}</span>
                    <span className={`text-[10px] ${active ? 'text-[#080B13]/80' : 'text-[#8E9EBA]'}`}>
                      {b.label}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Black Sharp Keys Overlay */}
            {BLACK_KEYS.map((bk) => {
              const midi = effectiveBaseMidi + bk.offset;
              const active = activeKeyCode === bk.code;
              const leftPct = ((bk.slotIndex + 1) / 8) * 100;
              return (
                <button
                  key={bk.code}
                  type="button"
                  tabIndex={-1}
                  onMouseDown={() => handlePianoDown(bk.code, bk.offset)}
                  onMouseUp={handlePianoUp}
                  onMouseLeave={() => {
                    if (active) handlePianoUp();
                  }}
                  onTouchStart={(e) => {
                    e.preventDefault();
                    handlePianoDown(bk.code, bk.offset);
                  }}
                  onTouchEnd={handlePianoUp}
                  style={{ left: `calc(${leftPct}% - 4.2%)`, width: '8.4%' }}
                  className={`absolute top-0 z-10 flex h-9 flex-col items-center justify-center rounded-b-lg border font-mono-tabular text-[10px] shadow-md transition-all ${
                    active
                      ? 'border-[#FFCD6F] bg-[#FFCD6F] text-[#080B13]'
                      : 'border-[#334366] bg-[#0B0F1A] text-[#CBD5E1] hover:border-[#FFCD6F]/70'
                  }`}
                >
                  <span className="font-bold leading-tight">{midiToNoteName(midi)}</span>
                  <span className="text-[9px] opacity-75">{bk.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Scrubbable Progress Bar & Perf Bar */}
      <footer className="space-y-1.5">
        <div
          role="slider"
          aria-label="Перемотка караоке"
          aria-valuemin={0}
          aria-valuemax={Math.round(track.spec.duration)}
          aria-valuenow={Math.round(hud.songTime)}
          tabIndex={-1}
          data-testid="karaoke-scrub-bar"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            seekToTime(frac * track.spec.duration);
          }}
          className="relative h-2.5 w-full cursor-pointer overflow-hidden rounded-full bg-[#182238]"
        >
          {/* Phrase marker ticks */}
          {chart.notes.slice(0, 120).map((n, idx) => (
            <div
              key={`${n.time}-${idx}`}
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#A88DFF]/35"
              style={{
                left: `${Math.min(100, (n.time / Math.max(0.1, track.spec.duration)) * 100)}%`,
              }}
            />
          ))}
          <div
            className="h-full bg-[#51DED1] transition-[width] duration-75"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-xs text-[#7E8EAC]">
          <span>
            {hud.songTime.toFixed(1)}s / {track.spec.duration.toFixed(1)}s · Клик по полосе — перемотка · ? — Справка клавиш
          </span>
          <span
            className={
              hud.perfTier === 'good'
                ? 'text-[#51DED1]'
                : hud.perfTier === 'warn'
                  ? 'text-[#FFCD6F]'
                  : 'text-[#FF718B]'
            }
          >
            {hud.fps} FPS · {hud.latencyMs.toFixed(1)} ms
          </span>
        </div>
      </footer>

      <HotkeyHelpModal
        open={helpOpen}
        mode={mode === 'record' ? 'karaoke_record' : 'karaoke_play'}
        onClose={() => toggleHelpModal(false)}
      />

      {/* Pause Modal */}
      {paused && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-[#080B13]/85 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Пауза караоке"
            className="w-full max-w-md rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-6 shadow-2xl space-y-4"
          >
            <div>
              <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">Пауза</p>
              <h2 className="font-display mt-1 text-xl font-bold text-[#EBF1FD]">{chartTitle}</h2>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#1E2A45] bg-[#0B101E] px-3 py-2 text-xs">
              <span className="text-[#92A1BD]">Скорость:</span>
              <div className="flex gap-1">
                {[0.75, 1.0, 1.25].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setPlaybackRate(r)}
                    className={`rounded-md px-2.5 py-1 font-mono-tabular font-bold ${
                      Math.abs(playbackRate - r) < 0.02
                        ? 'bg-[#A88DFF] text-[#080B13]'
                        : 'bg-[#161F36] text-[#CBD5E1]'
                    }`}
                  >
                    {r === 1 ? '1.0x' : `${r}x`}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleTogglePause}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#51DED1] px-4 py-3 text-sm font-bold text-[#080B13]"
              >
                <Play className="h-4 w-4 fill-current" />
                Продолжить
              </button>
              <button
                type="button"
                onClick={() => handleRestartFromZero(true)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#161F36] px-4 py-3 text-sm font-semibold text-[#EBF1FD]"
              >
                <RotateCcw className="h-4 w-4 text-[#FFCD6F]" />
                Начать с 0:00
              </button>
              {mode === 'record' && (
                <button
                  type="button"
                  onClick={handleSaveRecord}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#51DED1]/50 bg-[#122234] px-4 py-3 text-sm font-semibold text-[#51DED1]"
                >
                  <Save className="h-4 w-4" />
                  Сохранить партию в библиотеку
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  stopMicrophone();
                  stopMonitorTone();
                  onExit();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#0B101E] px-4 py-3 text-sm font-semibold text-[#CBD5E1]"
              >
                Выйти в студию
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
