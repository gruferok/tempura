import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Eye, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { WebAudioTransport } from '../game/audioEngine';
import { MIN_TAPS, TapCollector, estimateOffsets, type CalibrationEstimate } from '../game/calibration';
import { eventToKeyName } from '../game/chart';
import { FullscreenButton } from './FullscreenButton';

interface CalibrationStageProps {
  initialAudioOffsetMs: number;
  initialVisualOffsetMs: number;
  volume: number;
  muted: boolean;
  onUpdateVolume?: (patch: { volume?: number; muted?: boolean }) => void;
  onApply: (audioOffsetMs: number, visualOffsetMs: number) => void;
  onBack: () => void;
}

type CalibPhase = 'intro' | 'audio' | 'between' | 'visual' | 'result';

export function CalibrationStage({
  initialAudioOffsetMs,
  initialVisualOffsetMs,
  volume,
  muted,
  onUpdateVolume,
  onApply,
  onBack,
}: CalibrationStageProps) {
  const [phase, setPhase] = useState<CalibPhase>('intro');
  const [tapsCount, setTapsCount] = useState(0);
  const [rejectedCount, setRejectedCount] = useState(0);
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const [estimate, setEstimate] = useState<CalibrationEstimate | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const isSilent = muted || volume < 0.05;

  const collectorRef = useRef<TapCollector>(new TapCollector(120, 2.0));
  const audioErrorsRef = useRef<number[]>([]);
  const visualCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pulseRef = useRef<HTMLDivElement | null>(null);
  const transportRef = useRef<WebAudioTransport | null>(null);
  const phaseStartRef = useRef<number>(0);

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
    phaseStartRef.current = performance.now() / 1000;
    setPhase(nextPhase);
  };

  useEffect(() => {
    transportRef.current?.setVolume(volume, muted);
  }, [volume, muted]);

  useEffect(() => {
    return () => {
      transportRef.current?.dispose();
    };
  }, []);

  const handleUnmuteCalibration = () => {
    const nextVolume = volume < 0.25 ? 0.8 : volume;
    onUpdateVolume?.({ muted: false, volume: nextVolume });
    transportRef.current?.setVolume(nextVolume, false);
    transportRef.current?.ensureAudioStarted();
  };

  // Metronome + Visual smooth pendulum animation loop
  useEffect(() => {
    if (phase !== 'audio' && phase !== 'visual') return;

    let rafId = 0;
    let lastBeatIdx = -1;
    const interval = 60 / 120; // 0.5s
    const firstBeat = 2.0;

    const tick = () => {
      const transport = transportRef.current;
      if (!transport) return;
      const { songTime } = transport.snapshot();

      // Audio pass: trigger crisp metronome click on each beat >= 2.0s
      if (songTime >= firstBeat - 0.01) {
        const beatIdx = Math.floor((songTime - firstBeat + 0.005) / interval);
        if (beatIdx > lastBeatIdx && beatIdx >= 0) {
          lastBeatIdx = beatIdx;
          if (phase === 'audio') {
            transport.triggerMetronomeTick(beatIdx % 4 === 0);
          }
        }
      }

      // Subtle count-in / tap confirmation flash on audio pass (no beat cheat!)
      if (phase === 'audio' && pulseRef.current) {
        const countInRemaining = Math.max(0, firstBeat - songTime);
        pulseRef.current.style.opacity = countInRemaining > 0 ? '0.95' : '0.35';
      }

      // Visual pass: smooth cosine pendulum crossing center line every beat (zero teleport!)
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

          // Center judgment line
          ctx.strokeStyle = '#A88DFF';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(cx, 16);
          ctx.lineTo(cx, h - 16);
          ctx.stroke();

          // Smooth crossing: sin(pi * (songTime - firstBeat) / interval) crosses 0 at EVERY beat!
          const phaseRad = (Math.PI * (songTime - firstBeat)) / interval;
          const normX = Math.sin(phaseRad);
          const orbX = cx + normX * amplitude;
          const nearCenter = Math.max(0, 1 - Math.abs(normX) * 4);

          // Target glow at center when crossing
          if (nearCenter > 0) {
            ctx.fillStyle = `rgba(81, 222, 209, ${0.22 * nearCenter})`;
            ctx.beginPath();
            ctx.arc(cx, cy, 26 + nearCenter * 10, 0, Math.PI * 2);
            ctx.fill();
          }

          // Track guide rail
          ctx.strokeStyle = 'rgba(146, 161, 189, 0.22)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - amplitude, cy);
          ctx.lineTo(cx + amplitude, cy);
          ctx.stroke();

          // Moving orb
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
  }, [phase]);

  const registerTap = () => {
    if (phase !== 'audio' && phase !== 'visual') return;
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
  }, [phase]);

  return (
    <div className="flex min-h-dvh w-full flex-col justify-between bg-[#0B0F1A] px-6 py-8 md:px-14">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-4 py-2 text-sm font-medium text-[#EBF1FD] transition-colors hover:border-[#51DED1]/60"
        >
          <ArrowLeft className="h-4 w-4" />
          Назад в студию
        </button>

        <div className="flex items-center gap-3">
          <div className="font-mono-tabular text-xs text-[#92A1BD]">
            Текущие: Audio {initialAudioOffsetMs >= 0 ? '+' : ''}
            {initialAudioOffsetMs.toFixed(1)} ms · Visual {initialVisualOffsetMs >= 0 ? '+' : ''}
            {initialVisualOffsetMs.toFixed(1)} ms
          </div>
          <FullscreenButton compact />
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-2xl flex-col items-center text-center">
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
                {String(tapsCount).padStart(2, '0')} <span className="text-2xl text-[#6A7A99]">/ {MIN_TAPS}</span>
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
      </div>

      <div className="text-center font-mono-tabular text-xs text-[#7E8EAC]">
        Space — Отбить долю · R — Перезапустить проход · Esc — Выход
      </div>
    </div>
  );
}
