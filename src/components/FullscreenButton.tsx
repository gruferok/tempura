import { Maximize2, Minimize2 } from 'lucide-react';
import { useState } from 'react';
import { useFullscreen } from '../game/fullscreen';

interface FullscreenButtonProps {
  compact?: boolean;
  showLabel?: boolean;
  fullWidth?: boolean;
  tabIndex?: number;
  className?: string;
  onNotice?: (msg: string) => void;
}

export function FullscreenButton({
  compact = false,
  showLabel = false,
  fullWidth = false,
  tabIndex = 0,
  className = '',
  onNotice,
}: FullscreenButtonProps) {
  const [localNotice, setLocalNotice] = useState('');
  const { isFullscreen, toggle } = useFullscreen({
    onNotice: (reason) => {
      if (onNotice) {
        onNotice(reason);
      } else {
        setLocalNotice(reason);
        window.setTimeout(() => setLocalNotice(''), 2800);
      }
    },
  });

  const label = isFullscreen ? 'Выйти из полного экрана (F11)' : 'На весь экран (F11)';

  return (
    <div className={`relative items-center ${fullWidth ? 'flex w-full' : 'inline-flex'}`}>
      <button
        type="button"
        tabIndex={tabIndex}
        data-testid="fullscreen-toggle"
        onClick={(e) => {
          e.currentTarget.blur();
          void toggle();
        }}
        aria-label={label}
        aria-pressed={isFullscreen}
        title={label}
        className={`inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#2B3B5C] bg-[#131B2E]/92 font-semibold text-[#EBF1FD] transition-colors hover:border-[#51DED1]/60 hover:text-[#51DED1] ${
          compact ? 'h-10 px-2.5 text-xs' : 'h-10 px-3 text-xs'
        } ${fullWidth ? 'h-auto w-full py-3 text-sm' : ''} ${className}`}
      >
        {isFullscreen ? (
          <Minimize2 className="h-4 w-4 text-[#51DED1]" />
        ) : (
          <Maximize2 className="h-4 w-4 text-[#CBD5E1]" />
        )}
        {showLabel && (
          <span>{isFullscreen ? 'Оконный режим' : 'Полный экран'}</span>
        )}
      </button>
      {localNotice && (
        <div
          role="status"
          className="pointer-events-none absolute top-full right-0 z-50 mt-2 w-60 rounded-xl border border-[#FFCD6F]/50 bg-[#0D1324] px-3 py-2 text-xs text-[#FFCD6F] shadow-xl"
        >
          {localNotice}
        </div>
      )}
    </div>
  );
}
