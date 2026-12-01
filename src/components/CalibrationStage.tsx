import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Eye,
  Mic,
  MicOff,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { WebAudioTransport } from '../game/audioEngine';
import {
  MIN_TAPS,
  TapCollector,
  estimateOffsets,
  type CalibrationEstimate,
} from '../game/calibration';
import { eventToKeyName } from '../game/chart';
import { detectPitchYIN, midiToNoteName } from '../game/karaokePitch';
import { FullscreenButton } from './FullscreenButton';

interface CalibrationStageProps {
  initialAudioOffsetMs: number;
  initialVisualOffsetMs: number;
  volume: number;
  muted: boolean;
  micNoiseGate?: number;
  micOffsetMs?: number;
  karaokeTranspose?: number;
  onUpdateVolume?: (patch: { volume?: number; muted?: boolean }) => void;
  onSaveMicSettings?: (patch: {
    micNoiseGate?: number;
    micOffsetMs?: number;
    karaokeTranspose?: number;
  }) => void;
  onApply: (audioOffsetMs: number, visualOffsetMs: number) => void;
  onBack: () => void;
}

type CalibTab = 'timing' | 'mic';
type CalibPhase = 'intro' | 'audio' | 'between' | 'visual' | 'result';

export function CalibrationStage({
  initialAudioOffsetMs,
  initialVisualOffsetMs,
  volume,
  muted,
  micNoiseGate = 0.008,
  micOffsetMs = 0,
  karaokeTranspose = 0,
  onUpdateVolume,
  onSaveMicSettings,
  onApply,
  onBack,
}: CalibrationStageProps) {
  const [calibTab, setCalibTab] = useState<CalibTab>('timing');

  // Timing calibration state
  const [phase, setPhase] = useState<CalibPhase>('intro');
  const [tapsCount, setTapsCount] = useState(0);
  const [rejectedCount, setRejectedCount] = useState(0);
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const [estimate, setEstimate] = useState<CalibrationEstimate | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const isSilent = muted || volume < 0.05;

  // Mic & Vocal calibration state
  const [noiseGate, setNoiseGate] = useState(micNoiseGate);
  const [localMicOffset, setLocalMicOffset] = useState(micOffsetMs);
  const [localTranspose, setLocalTranspose] = useState(karaokeTranspose);
  const [micActive, setMicActive] = useState(false);
  const [micError, setMicError] = useState('');
  const [micMeter, setMicMeter] = useState({ rms: 0, midi: 0, hz: 0, conf: 0 });
  const [rangeSampling, setRangeSampling] = useState(false);
  const [rangeCountdown, setRangeCountdown] = useState(0);
  const [detectedRange, setDetectedRange] = useState<{
    minMidi: number;
    maxMidi: number;
    medianMidi: number;
    recommendedTranspose: number;
  } | null>(null);
  const [micSavedNotice, setMicSavedNotice] = useState('');

  const collectorRef = useRef<TapCollector>(new TapCollector(120, 2.0));
  const audioErrorsRef = useRef<number[]>([]);
  const visualCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pulseRef = useRef<HTMLDivElement | null>(null);
  const transportRef = useRef<WebAudioTransport | null>(null);

  // Mic audio refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micBufRef = useRef<Float32Array | null>(null);
  const micWorkRef = useRef<Float32Array | null>(null);
  const rangeSamplesRef = useRef<number[]>([]);
  const rangeEndMsRef = useRef<number>(0);

  const stopMicMonitor = useCallback(() => {
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    micAnalyserRef.current = null;
    setMicActive(false);
    setRangeSampling(false);
  }, []);

  const startMicMonitor = useCallback(async (): Promise<boolean> => {
    if (micActive) return true;
    setMicError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicError('Микрофон недоступен в этом браузере. Ползунки Noise Gate и смещения можно настроить вручную.');
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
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
      micBufRef.current = new Float32Array(analyser.fftSize);
      micWorkRef.current = new Float32Array(Math.ceil(ctx.sampleRate / 75) + 4);
      setMicActive(true);
      return true;
    } catch {
      setMicError('Доступ к микрофону отклонён или устройство не подключено.');
      stopMicMonitor();
      return false;
    }
  }, [micActive, stopMicMonitor]);

  // Live microphone metering & 4-second range sampling RAF loop
  useEffect(() => {
    if (!micActive || calibTab !== 'mic') return;
    let raf = 0;
    let lastFlush = 0;

    const tick = (now: number) => {
      const analyser = micAnalyserRef.current;
      const buf = micBufRef.current;
      const ctx = micCtxRef.current;
      if (analyser && buf && ctx) {
        analyser.getFloatTimeDomainData(buf as Float32Array<ArrayBuffer>);
        const est = detectPitchYIN(buf, ctx.sampleRate, micWorkRef.current ?? undefined);
        const passedGate = est.rms >= noiseGate;

        if (rangeSampling) {
          const remain = Math.max(0, (rangeEndMsRef.current - now) / 1000);
          if (passedGate && est.midi >= 36 && est.midi <= 84 && est.confidence >= 0.52) {
            rangeSamplesRef.current.push(Math.round(est.midi));
          }
          if (remain <= 0) {
            setRangeSampling(false);
            setRangeCountdown(0);
            const pts = [...rangeSamplesRef.current].sort((a, b) => a - b);
            if (pts.length >= 6) {
              const lo = pts[Math.floor(pts.length * 0.08)];
              const hi = pts[Math.floor(pts.length * 0.92)];
              const med = pts[Math.floor(pts.length * 0.5)];
              // Chart melody center defaults around C4..E4 (~62)
              const recTrans = Math.max(-12, Math.min(12, Math.round(med - 62)));
              setDetectedRange({
                minMidi: lo,
                maxMidi: hi,
                medianMidi: med,
                recommendedTranspose: recTrans,
              });
            } else {
              setMicError('Слишком мало устойчивого голоса за 4с — поднесите микрофон ближе и спойте "Ааа".');
            }
          } else if (now - lastFlush > 100) {
            setRangeCountdown(Number(remain.toFixed(1)));
          }
        }

        if (now - lastFlush > 60) {
          lastFlush = now;
          setMicMeter({
            rms: est.rms,
            midi: passedGate ? est.midi : 0,
            hz: passedGate ? est.hz : 0,
            conf: est.confidence,
          });
        }
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [micActive, calibTab, noiseGate, rangeSampling]);

  const startRangeTest = async () => {
    const ok = await startMicMonitor();
    if (!ok) return;
    rangeSamplesRef.current = [];
    rangeEndMsRef.current = performance.now() + 4000;
    setDetectedRange(null);
    setMicError('');
    setRangeCountdown(4.0);
    setRangeSampling(true);
  };

  const startPass = (nextPhase: 'audio' | 'visual') => {
    setErrorMsg('');
    collectorRef.current = new TapCollector(120, 2.0);
    setTapsCount(0);
    setRejectedCount(0);
    setLastDelta(null);

    if (transportRef.current) {
      transportRef.current.dispose();
    }
    const transport = new WebAudioTransport(null, 90.0, volume, muted);
    transport.play();
    transportRef.current = transport;
    setPhase(nextPhase);
  };

  useEffect(() => {
    transportRef.current?.setVolume(volume, muted);
  }, [volume, muted]);

  useEffect(() => {
    return () => {
      transportRef.current?.dispose();
      stopMicMonitor();
    };
  }, [stopMicMonitor]);

  const handleUnmuteCalibration = () => {
    const nextVolume = volume < 0.25 ? 0.8 : volume;
    onUpdateVolume?.({ muted: false, volume: nextVolume });
    transportRef.current?.setVolume(nextVolume, false);
    transportRef.current?.ensureAudioStarted();
  };

  // Metronome + Visual smooth pendulum animation loop
  useEffect(() => {
    if (calibTab !== 'timing' || (phase !== 'audio' && phase !== 'visual')) return;

    let rafId = 0;
    let lastBeatIdx = -1;
    const interval = 60 / 120;
    const firstBeat = 2.0;

    const tick = () => {
      const transport = transportRef.current;
      if (!transport) return;
      const { songTime } = transport.snapshot();

      if (songTime >= firstBeat - 0.01) {
        const beatIdx = Math.floor((songTime - firstBeat + 0.005) / interval);
        if (beatIdx > lastBeatIdx && beatIdx >= 0) {
          lastBeatIdx = beatIdx;
          if (phase === 'audio') {
            transport.triggerMetronomeTick(beatIdx % 4 === 0);
          }
        }
      }

      if (phase === 'audio' && pulseRef.current) {
        const countInRemaining = Math.max(0, firstBeat - songTime);
        pulseRef.current.style.opacity = countInRemaining > 0 ? '0.95' : '0.35';
      }

      if (phase === 'visual' && visualCanvasRef.current) {
        const canvas = visualCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          ctx.fillStyle = '#0F1526';
          ctx.fillRect(0, 0, w, h);

          const cx = w / 2;
          const cy = h / 2;
          const amplitude = Math.min(240, w * 0.38);

          ctx.strokeStyle = '#A88DFF';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(cx, 16);
          ctx.lineTo(cx, h - 16);
          ctx.stroke();

          const phaseRad = (Math.PI * (songTime - firstBeat)) / interval;
          const normX = Math.sin(phaseRad);
          const orbX = cx + normX * amplitude;
          const nearCenter = Math.max(0, 1 - Math.abs(normX) * 4);

          if (nearCenter > 0) {
            ctx.fillStyle = `rgba(81, 222, 209, ${0.22 * nearCenter})`;
            ctx.beginPath();
            ctx.arc(cx, cy, 26 + nearCenter * 10, 0, Math.PI * 2);
            ctx.fill();
          }

          ctx.strokeStyle = 'rgba(146, 161, 189, 0.22)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - amplitude, cy);
          ctx.lineTo(cx + amplitude, cy);
          ctx.stroke();

          ctx.fillStyle = '#51DED1';
          ctx.beginPath();
          ctx.arc(orbX, cy, 15, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#EBF1FD';
          ctx.beginPath();
          ctx.arc(orbX - 3, cy - 3, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [calibTab, phase]);

  const registerTap = () => {
    if (calibTab !== 'timing' || (phase !== 'audio' && phase !== 'visual')) return;
    const transport = transportRef.current;
    if (!transport) return;
    const { songTime } = transport.snapshot();
    const res = collectorRef.current.add(songTime);
    setTapsCount(collectorRef.current.errorsMs.length);
    setRejectedCount(collectorRef.current.rejected);
    if (res.accepted && res.deltaMs !== null) {
      setLastDelta(res.deltaMs);
    }

    if (collectorRef.current.complete) {
      transport.pause();
      if (phase === 'audio') {
        audioErrorsRef.current = [...collectorRef.current.errorsMs];
        setPhase('between');
      } else {
        try {
          const est = estimateOffsets(audioErrorsRef.current, collectorRef.current.errorsMs);
          setEstimate(est);
          setPhase('result');
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Ошибка расчёта смещения');
          setPhase('intro');
        }
      }
    }
  };

  const keyActionRef = useRef({ registerTap, startPass, onBack });
  keyActionRef.current = { registerTap, startPass, onBack };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const norm = eventToKeyName(e);
      if (norm === 'escape') {
        e.preventDefault();
        keyActionRef.current.onBack();
        return;
      }
      if (calibTab !== 'timing') return;
      if (norm === 'r') {
        if (phase === 'audio' || phase === 'visual') {
          e.preventDefault();
          keyActionRef.current.startPass(phase);
        }
        return;
      }
      if (norm === 'space') {
        if (phase === 'audio' || phase === 'visual') {
          e.preventDefault();
          keyActionRef.current.registerTap();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [calibTab, phase]);

  const rmsPct = Math.min(100, Math.round((micMeter.rms / 0.08) * 100));
  const gatePct = Math.min(100, Math.round((noiseGate / 0.08) * 100));

  return (
    <div className="flex min-h-dvh w-full flex-col justify-between bg-[#0B0F1A] px-6 py-8 md:px-14">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            stopMicMonitor();
            onBack();
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2 text-sm font-medium text-[#EBF1FD] transition-colors hover:border-[#51DED1]/60"
        >
          <ArrowLeft className="h-4 w-4" />
          Назад в студию
        </button>

        {/* Calibration Tab Switch */}
        <div className="flex items-center gap-1 rounded-xl bg-[#131B2E] p-1">
          <button
            type="button"
            onClick={() => {
              stopMicMonitor();
              setCalibTab('timing');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              calibTab === 'timing'
                ? 'bg-[#51DED1] text-[#080B13]'
                : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5" />
            Звук и экран
          </button>
          <button
            type="button"
            data-testid="calib-tab-mic"
            onClick={() => setCalibTab('mic')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              calibTab === 'mic'
                ? 'bg-[#FF9EB4] text-[#080B13]'
                : 'text-[#A7B5D1] hover:text-[#EBF1FD]'
            }`}
          >
            <Mic className="h-3.5 w-3.5" />
            Микрофон и вокал
          </button>
        </div>

        <div className="flex items-center gap-3">
          <div className="font-mono-tabular text-xs text-[#92A1BD]">
            Audio {initialAudioOffsetMs >= 0 ? '+' : ''}
            {initialAudioOffsetMs.toFixed(1)} ms · Mic {localMicOffset >= 0 ? '+' : ''}
            {localMicOffset} ms
          </div>
          <FullscreenButton compact />
        </div>
      </div>

      <div className="mx-auto my-6 flex w-full max-w-2xl flex-col items-center text-center">
        {calibTab === 'mic' ? (
          <div className="w-full space-y-5 rounded-2xl border border-[#24314E] bg-[#111728] p-6 sm:p-8 text-left">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-mono-tabular text-xs text-[#FF9EB4] uppercase">
                  Калибровка караоке и микрофона
                </p>
                <h2 className="font-display mt-1 text-2xl font-bold text-[#EBF1FD]">
                  Шумоподавление (Noise Gate), задержка и диапазон голоса
                </h2>
              </div>

              <button
                type="button"
                onClick={() => (micActive ? stopMicMonitor() : void startMicMonitor())}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold ${
                  micActive
                    ? 'bg-[#FF718B] text-[#080B13]'
                    : 'bg-[#51DED1] text-[#080B13]'
                }`}
              >
                {micActive ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                {micActive ? 'Выключить тест' : 'Проверить микрофон'}
              </button>
            </div>

            {micError && (
              <div className="rounded-xl border border-[#FFCD6F]/50 bg-[#221D15] px-4 py-2.5 text-xs text-[#FFE2A6]">
                {micError}
              </div>
            )}

            {/* Live RMS Meter + Noise Gate Marker */}
            <div className="space-y-2 rounded-xl border border-[#23304C] bg-[#0B101E] p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#CBD5E1]">Уровень сигнала микрофона (RMS)</span>
                <span className="font-mono-tabular text-[#51DED1]">
                  {micMeter.midi > 0
                    ? `${midiToNoteName(micMeter.midi)} · ${micMeter.hz.toFixed(0)} Hz`
                    : micActive
                      ? 'Ниже порога / тишина'
                      : 'Тест не запущен'}
                </span>
              </div>

              <div className="relative h-5 w-full overflow-hidden rounded-lg bg-[#161F36]">
                <div
                  className="h-full transition-[width] duration-75"
                  style={{
                    width: `${rmsPct}%`,
                    backgroundColor: micMeter.rms >= noiseGate ? '#51DED1' : '#64748B',
                  }}
                />
                {/* Noise Gate threshold marker */}
                <div
                  className="absolute inset-y-0 w-0.5 bg-[#FFCD6F]"
                  style={{ left: `${gatePct}%` }}
                  title={`Порог Noise Gate: ${noiseGate.toFixed(3)}`}
                />
              </div>
              <div className="flex justify-between font-mono-tabular text-[11px] text-[#7E8EAC]">
                <span>0.000</span>
                <span className="text-[#FFCD6F]">Порог отсечения шума: {noiseGate.toFixed(3)}</span>
                <span>0.080</span>
              </div>
            </div>

            {/* Sliders */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-[#23304C] bg-[#0B101E] p-4 space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold text-[#EBF1FD]">Noise Gate (RMS)</span>
                  <span className="font-mono-tabular font-bold text-[#FFCD6F]">
                    {noiseGate.toFixed(3)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.002}
                  max={0.05}
                  step={0.001}
                  value={noiseGate}
                  onChange={(e) => setNoiseGate(Number(e.target.value))}
                  aria-label="Порог шума микрофона"
                  className="w-full accent-[#FFCD6F]"
                />
                <p className="text-[11px] text-[#7E8EAC]">
                  Поставьте чуть выше фонового шума комнаты в тишине.
                </p>
              </div>

              <div className="rounded-xl border border-[#23304C] bg-[#0B101E] p-4 space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold text-[#EBF1FD]">Компенсация входа (Mic Offset)</span>
                  <span className="font-mono-tabular font-bold text-[#51DED1]">
                    {localMicOffset >= 0 ? `+${localMicOffset}` : localMicOffset} ms
                  </span>
                </div>
                <input
                  type="range"
                  min={-250}
                  max={250}
                  step={5}
                  value={localMicOffset}
                  onChange={(e) => setLocalMicOffset(Number(e.target.value))}
                  aria-label="Компенсация задержки микрофона"
                  className="w-full accent-[#51DED1]"
                />
                <p className="text-[11px] text-[#7E8EAC]">
                  Отрицательное значение компенсирует буфер гарнитуры/Bluetooth.
                </p>
              </div>
            </div>

            {/* Vocal Range Auto-Detector */}
            <div className="rounded-xl border border-[#2B3B5C] bg-[#0D1322] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-[#EBF1FD]">
                    Определение вашего вокального диапазона (4с)
                  </div>
                  <div className="text-xs text-[#92A1BD]">
                    Спойте комфортный звук или короткую фразу — мы подберём оптимальную тональность.
                  </div>
                </div>

                <button
                  type="button"
                  disabled={rangeSampling}
                  onClick={() => void startRangeTest()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#A88DFF] px-4 py-2 text-xs font-bold text-[#080B13] disabled:opacity-60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {rangeSampling ? `Пойте... (${rangeCountdown.toFixed(1)}с)` : 'Замерить 4с'}
                </button>
              </div>

              {detectedRange && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#51DED1]/40 bg-[#0B1822] px-3.5 py-2.5 text-xs">
                  <div className="font-mono-tabular">
                    Диапазон:{' '}
                    <strong className="text-[#51DED1]">
                      {midiToNoteName(detectedRange.minMidi)} – {midiToNoteName(detectedRange.maxMidi)}
                    </strong>{' '}
                    (центр {midiToNoteName(detectedRange.medianMidi)}) · Рекомендуем:{' '}
                    <strong className="text-[#FFCD6F]">
                      {detectedRange.recommendedTranspose >= 0
                        ? `+${detectedRange.recommendedTranspose}`
                        : detectedRange.recommendedTranspose}{' '}
                      st
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalTranspose(detectedRange.recommendedTranspose)}
                    className="rounded-lg bg-[#51DED1] px-3 py-1 font-bold text-[#080B13]"
                  >
                    Применить тональность
                  </button>
                </div>
              )}

              <div className="pt-1">
                <div className="mb-1 flex justify-between text-xs">
                  <span className="text-[#CBD5E1]">Базовая тональность караоке (Transpose)</span>
                  <span className="font-mono-tabular font-bold text-[#FFCD6F]">
                    {localTranspose >= 0 ? `+${localTranspose}` : localTranspose} st
                  </span>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={localTranspose}
                  onChange={(e) => setLocalTranspose(Number(e.target.value))}
                  aria-label="Базовая тональность караоке"
                  className="w-full accent-[#A88DFF]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {micSavedNotice ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#51DED1]">
                  <Check className="h-4 w-4" />
                  {micSavedNotice}
                </span>
              ) : (
                <span />
              )}

              <button
                type="button"
                onClick={() => {
                  onSaveMicSettings?.({
                    micNoiseGate: noiseGate,
                    micOffsetMs: localMicOffset,
                    karaokeTranspose: localTranspose,
                  });
                  setMicSavedNotice('Настройки микрофона и вокала сохранены!');
                  window.setTimeout(() => setMicSavedNotice(''), 2500);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#51DED1] px-6 py-3 text-sm font-bold text-[#080B13]"
              >
                <Check className="h-4 w-4" />
                Сохранить параметры вокала
              </button>
            </div>
          </div>
        ) : (
          <>
            {phase === 'intro' && (
              <div className="w-full space-y-6 rounded-2xl border border-[#24314E] bg-[#111728] p-8">
                <div className="space-y-2">
                  <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">
                    Двухпроходная калибровка
                  </p>
                  <h2 className="font-display text-3xl font-bold text-[#EBF1FD]">
                    Точная синхронизация звука и экрана
                  </h2>
                  <p className="mx-auto max-w-lg text-sm leading-relaxed text-[#A7B5D1]">
                    Сделайте два коротких прохода по 16 нажатий клавиши Space. Медианный MAD-фильтр
                    автоматически отбросит случайные промахи.
                  </p>
                </div>

                {errorMsg && <p className="text-sm text-[#FF718B]">{errorMsg}</p>}

                {isSilent && (
                  <div
                    data-testid="calibration-muted-warning"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FFCD6F]/55 bg-[#221E17] px-4 py-3 text-left"
                  >
                    <div className="flex items-center gap-2.5 text-xs text-[#FFE2A6]">
                      <VolumeX className="h-4 w-4 shrink-0 text-[#FFCD6F]" />
                      <span>
                        Звук сейчас отключён или слишком тихий — метроном на 1-м проходе не будет слышен.
                      </span>
                    </div>
                    {onUpdateVolume && (
                      <button
                        type="button"
                        onClick={handleUnmuteCalibration}
                        className="rounded-lg bg-[#FFCD6F] px-3 py-1.5 text-xs font-bold text-[#080B13] hover:brightness-105"
                      >
                        Включить звук (80%)
                      </button>
                    )}
                  </div>
                )}

                <div className="grid gap-4 text-left sm:grid-cols-2">
                  <div className="rounded-xl border border-[#23304C] bg-[#0D1220] p-4">
                    <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-[#51DED1]">
                      <Volume2 className="h-4 w-4" />
                      Проход 1 · По звуку
                    </div>
                    <p className="text-xs leading-relaxed text-[#92A1BD]">
                      Слушайте метроном 120 BPM без визуальной подсказки и нажимайте Space в такт.
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#23304C] bg-[#0D1220] p-4">
                    <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-[#A88DFF]">
                      <Eye className="h-4 w-4" />
                      Проход 2 · По экрану
                    </div>
                    <p className="text-xs leading-relaxed text-[#92A1BD]">
                      Звук выключен. Нажимайте Space в момент пересечения маятником центральной линии.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => startPass('audio')}
                  className="inline-flex items-center justify-center rounded-xl bg-[#51DED1] px-7 py-3.5 text-sm font-bold text-[#080B13] transition-transform hover:scale-[1.02]"
                >
                  Начать проход 1 (Звук)
                </button>
              </div>
            )}

            {(phase === 'audio' || phase === 'visual') && (
              <div className="w-full space-y-6 rounded-2xl border border-[#24314E] bg-[#111728] p-8">
                <div className="space-y-1">
                  <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">
                    {phase === 'audio' ? 'Проход 1 / 2 · Только звук' : 'Проход 2 / 2 · Только экран'}
                  </p>
                  <div className="font-mono-tabular text-5xl font-bold text-[#EBF1FD]">
                    {String(tapsCount).padStart(2, '0')}{' '}
                    <span className="text-2xl text-[#6A7A99]">/ {MIN_TAPS}</span>
                  </div>
                  <p className="text-xs text-[#92A1BD]">
                    {lastDelta !== null
                      ? `Последнее нажатие: ${lastDelta >= 0 ? '+' : ''}${lastDelta.toFixed(1)} ms`
                      : 'Первые 2 секунды — подготовка темпа 120 BPM'}
                  </p>
                </div>

                {phase === 'audio' ? (
                  <div className="space-y-3">
                    {isSilent && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FF718B]/55 bg-[#281520] px-4 py-2.5 text-xs text-[#FFC4D0]">
                        <span>Метроном не слышен: звук выключен!</span>
                        {onUpdateVolume && (
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={(e) => {
                              e.currentTarget.blur();
                              handleUnmuteCalibration();
                            }}
                            className="rounded-lg bg-[#FF718B] px-3 py-1 font-bold text-[#080B13]"
                          >
                            Включить звук
                          </button>
                        )}
                      </div>
                    )}
                    <div
                      ref={pulseRef}
                      className="mx-auto flex h-32 w-full max-w-md flex-col items-center justify-center rounded-xl border border-[#24314E] bg-[#0D1220]"
                    >
                      <Volume2 className="mb-2 h-8 w-8 text-[#51DED1]" />
                      <div className="text-sm font-medium text-[#EBF1FD]">Слушайте метроном · 120 BPM</div>
                      <div className="text-xs text-[#7E8EAC]">Не пытайтесь предугадывать задержку</div>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-xl border border-[#24314E]">
                    <canvas ref={visualCanvasRef} width={560} height={140} className="h-[140px] w-full" />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      registerTap();
                    }}
                    className="rounded-xl bg-[#51DED1] px-8 py-3.5 text-sm font-bold text-[#080B13] active:scale-[0.97]"
                  >
                    Нажать в такт [Space]
                  </button>
                  <button
                    type="button"
                    onClick={() => startPass(phase)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-3.5 text-sm font-medium text-[#EBF1FD] hover:border-[#51DED1]/50"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Сбросить [R]
                  </button>
                </div>

                <div className="font-mono-tabular text-xs text-[#7E8EAC]">
                  Отклонено ранних/дублей: {rejectedCount}
                </div>
              </div>
            )}

            {phase === 'between' && (
              <div className="w-full space-y-5 rounded-2xl border border-[#24314E] bg-[#111728] p-8">
                <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">Проход 1 завершён</p>
                <h2 className="font-display text-2xl font-bold text-[#EBF1FD]">
                  Теперь только изображение
                </h2>
                <p className="text-sm text-[#A7B5D1]">
                  Метроном будет отключён. Нажимайте Space точно в момент, когда светящийся шарик
                  пересекает фиолетовую линию по центру.
                </p>
                <button
                  type="button"
                  onClick={() => startPass('visual')}
                  className="rounded-xl bg-[#A88DFF] px-7 py-3.5 text-sm font-bold text-[#080B13] transition-transform hover:scale-[1.02]"
                >
                  Начать проход 2 (Экран)
                </button>
              </div>
            )}

            {phase === 'result' && estimate && (
              <div className="w-full space-y-6 rounded-2xl border border-[#24314E] bg-[#111728] p-8">
                <div className="space-y-1">
                  <p className="font-mono-tabular text-xs text-[#51DED1] uppercase">
                    Калибровка готова
                  </p>
                  <h2 className="font-display text-3xl font-bold text-[#EBF1FD]">
                    Рекомендуемые поправки
                  </h2>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-[#23304C] bg-[#0D1220] p-4">
                    <div className="text-xs text-[#92A1BD]">Audio Offset (ввод)</div>
                    <div className="font-mono-tabular mt-1 text-3xl font-bold text-[#51DED1]">
                      {estimate.audioOffsetMs >= 0 ? '+' : ''}
                      {estimate.audioOffsetMs.toFixed(1)} ms
                    </div>
                    <div className="font-mono-tabular mt-1 text-xs text-[#7E8EAC]">
                      MAD разброс: {estimate.audio.madMs.toFixed(1)} ms · {estimate.audio.inliers}/16 учтено
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#23304C] bg-[#0D1220] p-4">
                    <div className="text-xs text-[#92A1BD]">Visual Offset (экран)</div>
                    <div className="font-mono-tabular mt-1 text-3xl font-bold text-[#A88DFF]">
                      {estimate.visualOffsetMs >= 0 ? '+' : ''}
                      {estimate.visualOffsetMs.toFixed(1)} ms
                    </div>
                    <div className="font-mono-tabular mt-1 text-xs text-[#7E8EAC]">
                      MAD разброс: {estimate.visual.madMs.toFixed(1)} ms · {estimate.visual.inliers}/16 учтено
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => onApply(estimate.audioOffsetMs, estimate.visualOffsetMs)}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#51DED1] px-6 py-3.5 text-sm font-bold text-[#080B13]"
                  >
                    <Check className="h-4 w-4" />
                    Применить и сохранить
                  </button>
                  <button
                    type="button"
                    onClick={() => startPass('audio')}
                    className="rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3.5 text-sm font-medium text-[#EBF1FD]"
                  >
                    Повторить
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="text-center font-mono-tabular text-xs text-[#7E8EAC]">
        {calibTab === 'timing'
          ? 'Space — Отбить долю · R — Перезапустить проход · Esc — Выход'
          : 'Esc — Назад в студию'}
      </div>
    </div>
  );
}
