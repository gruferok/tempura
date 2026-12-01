import { Keyboard, X } from 'lucide-react';

export type HotkeyHelpMode =
  | 'rhythm_play'
  | 'rhythm_record'
  | 'karaoke_play'
  | 'karaoke_record';

interface HotkeyRow {
  keys: string;
  desc: string;
}

const HOTKEYS_BY_MODE: Record<HotkeyHelpMode, { title: string; rows: HotkeyRow[] }> = {
  rhythm_play: {
    title: 'Горячие клавиши · Ритм-игра',
    rows: [
      { keys: 'Любая / Дорожки', desc: 'Попадать по нотам (в зависимости от режима нажатий)' },
      { keys: 'R', desc: 'Начать / завершить Punch-In Overdub поверх карты' },
      { keys: 'V', desc: 'Переключить камеру 3D или ориентацию 2D' },
      { keys: 'F3 / F4', desc: 'Уменьшить / увеличить скорость скролла нот' },
      { keys: 'M', desc: 'Выключить / включить звук' },
      { keys: 'P / Esc', desc: 'Пауза и настройки скорости (0.75x–1.25x)' },
      { keys: 'F11', desc: 'Полноэкранный режим' },
    ],
  },
  rhythm_record: {
    title: 'Горячие клавиши · Live-разметка',
    rows: [
      { keys: 'Клавиши карты / Space', desc: 'Запись Tap и Hold нот в реальном времени' },
      { keys: 'Tab / 1–8 / 0', desc: 'Выбрать отдельную кнопку для прохода или все сразу (0)' },
      { keys: 'F2 / ←', desc: 'Откатить на 5 сек (стирает только активную кнопку)' },
      { keys: 'Backspace', desc: 'Отменить последнюю записанную ноту' },
      { keys: 'W', desc: 'Показать / скрыть радар атак' },
      { keys: 'F5', desc: 'Начать новый проход с 0:00, сохранив текущие ноты' },
      { keys: 'S', desc: 'Сохранить готовую карту в библиотеку' },
      { keys: 'P / Esc', desc: 'Пауза' },
    ],
  },
  karaoke_play: {
    title: 'Горячие клавиши · Караоке',
    rows: [
      { keys: 'Микрофон', desc: 'Пойте в микрофон — YIN определяет высоту тона в реальном времени' },
      { keys: 'Z–M / , и S D G H J', desc: 'Хроматическая клавиатура (белые + # диезы) или клик по пиано-роллу' },
      { keys: '[ / ]', desc: 'Сдвиг октавы клавиатурного пианино (−12 / +12 полутонов)' },
      { keys: 'M', desc: 'Выключить / включить звук трека' },
      { keys: 'P / Esc', desc: 'Пауза и настройки скорости / минусовки' },
      { keys: 'F11', desc: 'Полноэкранный режим' },
    ],
  },
  karaoke_record: {
    title: 'Горячие клавиши · Live-вокал (запись)',
    rows: [
      { keys: 'Микрофон / Пианино', desc: 'Напевайте или зажимайте ноты на клавишах Z–M / S D G H J / пиано-ролле' },
      { keys: 'Shift + клавиша', desc: 'Пометить записываемую фразу как золотую (Golden ★ 2x)' },
      { keys: 'F2', desc: 'Откатить на 5 секунд назад и перезаписать участок' },
      { keys: 'Backspace', desc: 'Удалить последнюю записанную вокальную фразу' },
      { keys: 'F5', desc: 'Перезапустить проход с 0:00 (сохранив записанные фразы)' },
      { keys: 'Ctrl+S', desc: 'Сохранить караоке-карту в библиотеку' },
    ],
  },
};

interface HotkeyHelpModalProps {
  open: boolean;
  mode: HotkeyHelpMode;
  onClose: () => void;
}

export function HotkeyHelpModal({ open, mode, onClose }: HotkeyHelpModalProps) {
  if (!open) return null;
  const spec = HOTKEYS_BY_MODE[mode];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B13]/85 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={spec.title}
        data-testid="hotkey-help-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#2B3B5C] bg-[#10172A] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#1E2A45] pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[#51DED1]" />
            <h2 className="font-display text-base font-bold text-[#EBF1FD]">{spec.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть подсказку"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B3B5C] text-[#92A1BD] hover:text-[#EBF1FD]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2">
          {spec.rows.map((r) => (
            <div
              key={r.keys}
              className="flex items-start justify-between gap-3 rounded-xl border border-[#1E2A45] bg-[#0B101E] px-3 py-2 text-xs"
            >
              <span className="shrink-0 rounded bg-[#182238] px-2 py-0.5 font-mono-tabular font-bold text-[#51DED1]">
                {r.keys}
              </span>
              <span className="text-right text-[#CBD5E1]">{r.desc}</span>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full rounded-xl bg-[#51DED1] py-2.5 text-xs font-bold text-[#080B13]"
        >
          Понятно
        </button>
      </div>
    </div>
  );
}
