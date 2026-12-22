export const APP_SHOW_TOAST_EVENT = 'app:showToast';

export const DEFAULT_TOAST_DURATION_MS = 2400;
export const DEFAULT_WARNING_TOAST_DURATION_MS = 4000;
export const DEFAULT_ERROR_TOAST_DURATION_MS = 4500;
export const DEFAULT_ACTION_TOAST_DURATION_MS = 6000;

export const MAX_VISIBLE_TOASTS = 2;
export const MIN_RESUME_TOAST_DURATION_MS = 1200;

export const ToastPlacement = {
  Top: 'top',
  Center: 'center',
} as const;
export type ToastPlacement = typeof ToastPlacement[keyof typeof ToastPlacement];

export const ToastTone = {
  Info: 'info',
  Success: 'success',
  Warning: 'warning',
  Error: 'error',
} as const;
export type ToastTone = typeof ToastTone[keyof typeof ToastTone];

/**
 * Payload accepted by the global `app:showToast` event. Plain strings remain
 * supported; pass an object to set a semantic tone, attach an action button
 * (e.g. "Show in Folder" or "Undo"), or override placement and duration.
 */
export interface ToastEventDetail {
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
  placement?: ToastPlacement;
  durationMs?: number;
  dismissible?: boolean;
}

export interface ActiveToast {
  id: number;
  detail: ToastEventDetail;
  durationMs: number;
  remainingMs: number;
  startedAt: number;
  paused: boolean;
  revision: number;
}

export const normalizeToastEventDetail = (
  toast: string | ToastEventDetail | null | undefined,
): ToastEventDetail | null => {
  if (!toast) return null;
  const detail = typeof toast === 'string' ? { message: toast } : toast;
  const message = typeof detail.message === 'string' ? detail.message.trim() : '';
  if (!message) return null;
  return {
    ...detail,
    message,
  };
};

export const resolveToastDurationMs = (detail: ToastEventDetail): number => {
  if (typeof detail.durationMs === 'number' && Number.isFinite(detail.durationMs) && detail.durationMs > 0) {
    return detail.durationMs;
  }
  if (detail.actionLabel && detail.onAction) {
    return DEFAULT_ACTION_TOAST_DURATION_MS;
  }
  if (detail.tone === ToastTone.Error) {
    return DEFAULT_ERROR_TOAST_DURATION_MS;
  }
  if (detail.tone === ToastTone.Warning) {
    return DEFAULT_WARNING_TOAST_DURATION_MS;
  }
  return DEFAULT_TOAST_DURATION_MS;
};

export const shouldShowToastCloseButton = (options: {
  tone?: ToastTone;
  hasAction?: boolean;
  hasCustomIcon?: boolean;
  dismissible?: boolean;
  hasOnClose?: boolean;
}): boolean => {
  if (!options.hasOnClose) return false;
  if (typeof options.dismissible === 'boolean') return options.dismissible;
  return Boolean(
    options.hasAction
    || options.hasCustomIcon
    || options.tone === ToastTone.Error
    || options.tone === ToastTone.Warning,
  );
};

export const enqueueToast = (
  items: readonly ActiveToast[],
  detail: ToastEventDetail,
  nextId: number,
  now: number,
): ActiveToast[] => {
  const tone = detail.tone ?? ToastTone.Info;
  const placement = detail.placement ?? ToastPlacement.Top;
  const durationMs = resolveToastDurationMs(detail);

  const duplicateIndex = items.findIndex((item) => (
    item.detail.message === detail.message
    && (item.detail.tone ?? ToastTone.Info) === tone
    && (item.detail.placement ?? ToastPlacement.Top) === placement
    && (item.detail.actionLabel ?? '') === (detail.actionLabel ?? '')
  ));

  if (duplicateIndex >= 0) {
    const existing = items[duplicateIndex];
    const refreshed: ActiveToast = {
      ...existing,
      detail,
      durationMs,
      remainingMs: durationMs,
      startedAt: now,
      revision: existing.revision + 1,
    };
    return items.map((item, idx) => (idx === duplicateIndex ? refreshed : item));
  }

  const created: ActiveToast = {
    id: nextId,
    detail,
    durationMs,
    remainingMs: durationMs,
    startedAt: now,
    paused: false,
    revision: 1,
  };
  return [...items, created].slice(-MAX_VISIBLE_TOASTS);
};

export const dismissToastItem = (
  items: readonly ActiveToast[],
  id: number,
): ActiveToast[] => items.filter((item) => item.id !== id);

export const pauseToastItem = (
  items: readonly ActiveToast[],
  id: number,
  now: number,
): ActiveToast[] => items.map((item) => {
  if (item.id !== id || item.paused) return item;
  const elapsed = Math.max(0, now - item.startedAt);
  const remainingMs = Math.max(MIN_RESUME_TOAST_DURATION_MS, item.remainingMs - elapsed);
  return {
    ...item,
    paused: true,
    remainingMs,
  };
});

export const resumeToastItem = (
  items: readonly ActiveToast[],
  id: number,
  now: number,
): ActiveToast[] => items.map((item) => {
  if (item.id !== id || !item.paused) return item;
  return {
    ...item,
    paused: false,
    startedAt: now,
    remainingMs: Math.max(MIN_RESUME_TOAST_DURATION_MS, item.remainingMs),
    revision: item.revision + 1,
  };
});
