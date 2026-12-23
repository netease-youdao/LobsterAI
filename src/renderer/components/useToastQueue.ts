import { useCallback, useEffect, useRef, useState } from 'react';

import {
  type ActiveToast,
  dismissToastItem,
  enqueueToast,
  normalizeToastEventDetail,
  pauseToastItem,
  resumeToastItem,
  type ToastEventDetail,
} from './toastQueue';

interface ScheduledTimer {
  handle: number;
  revision: number;
}

export function useToastQueue() {
  const [toasts, setToasts] = useState<ActiveToast[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, ScheduledTimer>>(new Map());

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => dismissToastItem(prev, id));
  }, []);

  const clearToasts = useCallback(() => {
    setToasts([]);
  }, []);

  const showToast = useCallback((toast: string | ToastEventDetail) => {
    const detail = normalizeToastEventDetail(toast);
    if (!detail) return;
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setToasts((prev) => enqueueToast(prev, detail, id, Date.now()));
  }, []);

  const pauseToast = useCallback((id: number) => {
    setToasts((prev) => pauseToastItem(prev, id, Date.now()));
  }, []);

  const resumeToast = useCallback((id: number) => {
    setToasts((prev) => resumeToastItem(prev, id, Date.now()));
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    const activeIds = new Set(toasts.map((item) => item.id));

    for (const [id, entry] of timers.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(entry.handle);
        timers.delete(id);
      }
    }

    for (const item of toasts) {
      const existing = timers.get(item.id);
      if (item.paused) {
        if (existing) {
          window.clearTimeout(existing.handle);
          timers.delete(item.id);
        }
        continue;
      }
      if (existing && existing.revision === item.revision) {
        continue;
      }
      if (existing) {
        window.clearTimeout(existing.handle);
      }
      const handle = window.setTimeout(() => {
        timers.delete(item.id);
        setToasts((prev) => dismissToastItem(prev, item.id));
      }, item.remainingMs);
      timers.set(item.id, { handle, revision: item.revision });
    }
  }, [toasts]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const entry of timers.values()) {
        window.clearTimeout(entry.handle);
      }
      timers.clear();
    };
  }, []);

  return {
    toasts,
    showToast,
    dismissToast,
    clearToasts,
    pauseToast,
    resumeToast,
  };
}
