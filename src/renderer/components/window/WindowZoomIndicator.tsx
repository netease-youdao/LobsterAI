import React, { useEffect, useRef, useState } from 'react';

import { WindowZoomSource } from '../../../shared/app/constants';
import { i18nService } from '../../services/i18n';
import { APP_ZOOM_CSS_VARIABLE } from './windowZoom';

const INDICATOR_VISIBLE_MS = 1500;
const RESERVED_HINT_VISIBLE_MS = 3000;

/**
 * Shows the main window zoom for a moment after Cmd/Ctrl + =, -, 0 or Cmd/Ctrl + wheel, and keeps the
 * zoom in a CSS variable for layouts that must stay the same on screen.
 */
const WindowZoomIndicator: React.FC = () => {
  const [indicator, setIndicator] = useState<{ zoomFactor: number; reserved: boolean } | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const unsubscribe = window.electron?.window?.onZoomChanged?.(({ zoomFactor, source }) => {
      document.documentElement.style.setProperty(APP_ZOOM_CSS_VARIABLE, String(zoomFactor));
      // The main process consumes zoom keys before the focused recorder receives keydown.
      const reserved = source === WindowZoomSource.Shortcut
        && document.activeElement?.matches('[data-shortcut-input="true"]') === true;
      setIndicator({ zoomFactor, reserved });
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        setIndicator(null);
        hideTimerRef.current = null;
      }, reserved ? RESERVED_HINT_VISIBLE_MS : INDICATOR_VISIBLE_MS);
    });
    return () => {
      unsubscribe?.();
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  if (!indicator) return null;
  const { zoomFactor, reserved } = indicator;
  const resetShortcut = window.electron?.platform === 'darwin' ? '⌘0' : 'Ctrl+0';
  return (
    // Undoing the page zoom keeps the indicator the same size at every zoom level.
    <div
      className="pointer-events-none fixed left-1/2 top-14 z-[10001] -translate-x-1/2"
      style={{ zoom: 1 / zoomFactor }}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3.5 py-1.5 shadow-elevated">
        <span className="text-sm font-semibold tabular-nums text-foreground">{Math.round(zoomFactor * 100)}%</span>
        {reserved ? (
          <span className="text-xs text-secondary">{i18nService.t('shortcutReservedForZoom')}</span>
        ) : zoomFactor !== 1 && (
          <span className="text-xs text-secondary">
            {i18nService.t('windowZoomResetHint').replace('{shortcut}', resetShortcut)}
          </span>
        )}
      </div>
    </div>
  );
};

export default WindowZoomIndicator;
