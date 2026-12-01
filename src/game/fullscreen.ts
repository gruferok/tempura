import { useCallback, useEffect, useState } from 'react';

export interface FullscreenResult {
  ok: boolean;
  active: boolean;
  reason?: string;
}

interface VendorDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface VendorElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export function getFullscreenElement(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): Element | null {
  if (!doc) return null;
  const vDoc = doc as VendorDocument;
  return doc.fullscreenElement ?? vDoc.webkitFullscreenElement ?? null;
}

export function isFullscreenSupported(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false;
  const vDoc = doc as VendorDocument;
  const root = doc.documentElement as VendorElement | null;
  const hasRequest = Boolean(root && (typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function'));
  if (!hasRequest) return false;
  if (typeof doc.fullscreenEnabled === 'boolean') return doc.fullscreenEnabled;
  if (typeof vDoc.webkitFullscreenEnabled === 'boolean') return vDoc.webkitFullscreenEnabled;
  return true;
}

export async function toggleFullscreen(
  target?: HTMLElement | null,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): Promise<FullscreenResult> {
  if (!doc) {
    return { ok: false, active: false, reason: 'Полноэкранный режим недоступен вне браузера' };
  }

  const current = getFullscreenElement(doc);
  const vDoc = doc as VendorDocument;

  if (current) {
    try {
      if (typeof doc.exitFullscreen === 'function') {
        await doc.exitFullscreen();
      } else if (typeof vDoc.webkitExitFullscreen === 'function') {
        await vDoc.webkitExitFullscreen();
      }
      return { ok: true, active: Boolean(getFullscreenElement(doc)) };
    } catch {
      return { ok: false, active: Boolean(getFullscreenElement(doc)), reason: 'Не удалось выйти из полноэкранного режима' };
    }
  }

  if (!isFullscreenSupported(doc)) {
    return {
      ok: false,
      active: false,
      reason: 'Полноэкранный режим заблокирован настройками окна или iframe',
    };
  }

  const el = (target ?? doc.documentElement) as VendorElement | null;
  if (!el) {
    return { ok: false, active: false, reason: 'Целевой элемент не найден' };
  }

  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
    } else {
      return { ok: false, active: false, reason: 'Fullscreen API не поддерживается браузером' };
    }
    return { ok: true, active: true };
  } catch {
    return {
      ok: false,
      active: Boolean(getFullscreenElement(doc)),
      reason: 'Браузер или встроенное окно ограничили полноэкранный режим',
    };
  }
}

export function useFullscreen(options?: {
  onNotice?: (msg: string) => void;
  bindHotkey?: boolean;
}) {
  const onNotice = options?.onNotice;
  const bindHotkey = options?.bindHotkey ?? false;
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));
  const [supported] = useState<boolean>(() => isFullscreenSupported());

  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  const toggle = useCallback(async () => {
    const res = await toggleFullscreen();
    setIsFullscreen(res.active);
    if (!res.ok && res.reason) {
      onNotice?.(res.reason);
    }
    return res;
  }, [onNotice]);

  useEffect(() => {
    if (!bindHotkey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void toggle();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bindHotkey, toggle]);

  return { isFullscreen, supported, toggle };
}
