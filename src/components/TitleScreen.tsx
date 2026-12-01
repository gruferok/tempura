import { useEffect, useRef, useState } from 'react';
import { Play, Sliders, Upload } from 'lucide-react';
import { AUDIO_FILE_ACCEPT, AUDIO_FORMATS_LABEL, isSupportedAudioFile } from '../game/audioFormats';
import { renderTitleBackdrop } from '../game/renderer';
import { FullscreenButton } from './FullscreenButton';
import { TempuraEmblem } from './TempuraEmblem';

interface TitleScreenProps {
  onStartDemo: () => void;
  onOpenStudio: () => void;
  onUploadFile: (file: File) => void;
  bestDemoScore?: number;
}

export function TitleScreen({
  onStartDemo,
  onOpenStudio,
  onUploadFile,
  bestDemoScore,
}: TitleScreenProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const startMs = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const tick = (now: number) => {
      const elapsed = (now - startMs) / 1000;
      renderTitleBackdrop(ctx, window.innerWidth, window.innerHeight, elapsed);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const target = e.target;
      if (
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement ||
        target instanceof HTMLInputElement
      ) {
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onStartDemo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onStartDemo]);

  return (
    <div
      className="relative h-dvh w-full overflow-hidden bg-[#080B13] select-none"
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes('Files')) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        const file = e.dataTransfer?.files?.[0];
        if (file && isSupportedAudioFile(file.name, file.type)) {
          onUploadFile(file);
        }
      }}
    >
      {dragActive && (
        <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[#51DED1] bg-[#080B13]/85 backdrop-blur-sm">
          <div className="text-center space-y-1">
            <div className="font-display text-lg font-bold text-[#51DED1]">
              Отпустите аудиофайл для загрузки
            </div>
            <div className="font-mono-tabular text-xs text-[#CBD5E1]">{AUDIO_FORMATS_LABEL}</div>
          </div>
        </div>
      )}
      <canvas
        ref={canvasRef}
        data-testid="title-canvas"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      <div className="relative z-10 mx-auto flex h-full max-w-[1640px] flex-col justify-between px-8 py-8 md:px-16 md:py-12 xl:px-20 xl:py-14">
        {/* Top Wordmark + Fullscreen Toggle */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <TempuraEmblem size={46} />
            <div>
              <div className="font-display text-lg font-bold tracking-tight text-[#EBF1FD] xl:text-xl">
                Tempura
              </div>
              <div className="text-xs text-[#92A1BD]">
                Rhythm Lab · Web Audio Edition
              </div>
            </div>
          </div>

          <FullscreenButton showLabel />
        </div>

        {/* Focal Negative-Space Hero Lockup */}
        <div className="max-w-2xl space-y-6">
          <div className="space-y-3">
            <p className="font-mono-tabular text-xs font-medium tracking-wider text-[#51DED1] uppercase">
              3D Spline Runner &amp; Classic 2D · Ударные + Мелодия · Consensus &amp; Neural Lab
            </p>
            <h1 className="font-display text-4xl leading-[1.06] font-bold tracking-tight text-balance text-[#EBF1FD] sm:text-6xl xl:text-7xl">
              Музыка. Движение. Ваш ритм.
            </h1>
            <p className="max-w-lg text-base leading-relaxed text-[#A7B5D1] xl:text-lg">
              Выбирайте 3D-забег с трюками и «прыжком веры» на длинных нотах или классические 2D-дорожки:
              попадайте любой клавишей или кликом в живой ритм двух инструментов.
            </p>
          </div>

          {bestDemoScore !== undefined && bestDemoScore > 0 && (
            <div className="font-mono-tabular text-sm text-[#FFCD6F]">
              Рекорд демо: {bestDemoScore.toLocaleString('ru-RU')} pts
            </div>
          )}

          {/* Primary Menu Actions (<= 3 actions) */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              data-start="true"
              onClick={onStartDemo}
              className="inline-flex items-center gap-2.5 rounded-xl bg-[#51DED1] px-6 py-3.5 text-sm font-bold text-[#080B13] transition-transform duration-150 hover:scale-[1.02] active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-[#51DED1] focus-visible:ring-offset-2 focus-visible:ring-offset-[#080B13] focus-visible:outline-none whitespace-nowrap shrink-0"
            >
              <Play className="h-4 w-4 fill-current" />
              Начать игру
            </button>

            <button
              type="button"
              onClick={onOpenStudio}
              className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3.5 text-sm font-semibold text-[#EBF1FD] transition-colors duration-150 hover:border-[#51DED1]/60 hover:bg-[#19233C] focus-visible:ring-2 focus-visible:ring-[#51DED1] focus-visible:outline-none whitespace-nowrap shrink-0"
            >
              <Sliders className="h-4 w-4 text-[#A88DFF]" />
              Студия ритма
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={`Поддерживаются: ${AUDIO_FORMATS_LABEL}`}
              className="inline-flex items-center gap-2 rounded-xl border border-[#2B3B5C] bg-[#131B2E] px-5 py-3.5 text-sm font-semibold text-[#EBF1FD] transition-colors duration-150 hover:border-[#FFCD6F]/60 hover:bg-[#19233C] focus-visible:ring-2 focus-visible:ring-[#FFCD6F] focus-visible:outline-none whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4 text-[#FFCD6F]" />
              Свой трек
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept={AUDIO_FILE_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadFile(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Bottom Safe Margin Control Hint */}
        <div className="font-mono-tabular text-xs text-[#7E8EAC]">
          Enter / Space — Старт · Любая клавиша или клик в такт · V — 3D Камера · P — Пауза · F11 — Полный экран
        </div>
      </div>
    </div>
  );
}
