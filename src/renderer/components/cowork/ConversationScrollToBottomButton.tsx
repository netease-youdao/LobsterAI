import { ArrowDownIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';

export const ScrollToBottomVisibilityState = {
  Active: 'active',
  Dimmed: 'dimmed',
  Hidden: 'hidden',
} as const;
export type ScrollToBottomVisibilityState =
  typeof ScrollToBottomVisibilityState[keyof typeof ScrollToBottomVisibilityState];

export const SCROLL_TO_BOTTOM_IDLE_FADE_MS = 2_000;
export const SCROLL_TO_BOTTOM_PROGRESS_PEEK_MS = 1_800;
export const SCROLL_TO_BOTTOM_WAKE_ZONE_PX = 96;

const POINTER_WAKE_THROTTLE_MS = 200;

export interface ScrollToBottomVisibilityInput {
  isWindowBlurred: boolean;
  isHovered: boolean;
  isFocused: boolean;
  isIdle: boolean;
  hasNewProgress: boolean;
}

/**
 * Keeps the control crisp while scrolling or interacting, hides it cleanly when
 * the window loses focus or sits idle with no unread progress (for clean
 * reading and OS screenshots), and dims it when unread progress exists.
 */
export function resolveScrollToBottomVisibilityState(
  input: ScrollToBottomVisibilityInput,
): ScrollToBottomVisibilityState {
  if (input.isHovered || input.isFocused) {
    return ScrollToBottomVisibilityState.Active;
  }
  if (input.isWindowBlurred) {
    return ScrollToBottomVisibilityState.Hidden;
  }
  if (!input.isIdle) {
    return ScrollToBottomVisibilityState.Active;
  }
  return input.hasNewProgress
    ? ScrollToBottomVisibilityState.Dimmed
    : ScrollToBottomVisibilityState.Hidden;
}

export interface ConversationScrollToBottomButtonProps {
  visible: boolean;
  hasNewProgress: boolean;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  onClick: () => void;
  onWheel: (event: React.WheelEvent<HTMLButtonElement>) => void;
  /** Lifts the control clear of the low-credit float pinned above the input area. */
  raised?: boolean;
}

const ConversationScrollToBottomButton: React.FC<ConversationScrollToBottomButtonProps> = ({
  visible,
  hasNewProgress,
  scrollContainerRef,
  onClick,
  onWheel,
  raised = false,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [isIdle, setIsIdle] = useState(false);
  const [isWindowBlurred, setIsWindowBlurred] = useState(false);
  const [isPeekingProgress, setIsPeekingProgress] = useState(false);

  const prevHasNewProgressRef = useRef(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isIdleRef = useRef(false);
  const lastPointerWakeAtRef = useRef(0);

  useEffect(() => {
    isIdleRef.current = isIdle;
  }, [isIdle]);

  useEffect(() => {
    const activeProgress = visible && hasNewProgress;
    if (activeProgress && !prevHasNewProgressRef.current) {
      setIsPeekingProgress(true);
      setIsIdle(false);
    } else if (!activeProgress) {
      setIsPeekingProgress(false);
      if (peekTimerRef.current !== null) {
        clearTimeout(peekTimerRef.current);
        peekTimerRef.current = null;
      }
    }
    prevHasNewProgressRef.current = activeProgress;
  }, [hasNewProgress, visible]);

  useEffect(() => {
    if (peekTimerRef.current !== null) {
      clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
    if (!isPeekingProgress || isHovered || isFocused) return undefined;
    peekTimerRef.current = setTimeout(() => {
      peekTimerRef.current = null;
      setIsPeekingProgress(false);
    }, SCROLL_TO_BOTTOM_PROGRESS_PEEK_MS);
    return () => {
      if (peekTimerRef.current !== null) {
        clearTimeout(peekTimerRef.current);
        peekTimerRef.current = null;
      }
    };
  }, [isFocused, isHovered, isPeekingProgress]);

  useEffect(() => {
    const clearIdleTimer = () => {
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };

    if (!visible) {
      clearIdleTimer();
      setIsIdle(false);
      setIsHovered(false);
      setIsFocused(false);
      setIsWindowBlurred(false);
      return undefined;
    }

    const scheduleIdle = () => {
      clearIdleTimer();
      if (isHovered || isFocused || isPeekingProgress) return;
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        setIsIdle(true);
      }, SCROLL_TO_BOTTOM_IDLE_FADE_MS);
    };

    const wake = () => {
      setIsIdle(false);
      scheduleIdle();
    };

    wake();

    const scrollEl = scrollContainerRef.current;
    const hostEl = overlayRef.current?.parentElement ?? scrollEl;
    const handlePointerMove = (event: PointerEvent) => {
      if (!hostEl) return;
      const rect = hostEl.getBoundingClientRect();
      const distanceFromBottom = rect.bottom - event.clientY;
      if (distanceFromBottom < 0 || distanceFromBottom > SCROLL_TO_BOTTOM_WAKE_ZONE_PX) {
        return;
      }
      const now = Date.now();
      if (!isIdleRef.current && now - lastPointerWakeAtRef.current < POINTER_WAKE_THROTTLE_MS) {
        return;
      }
      lastPointerWakeAtRef.current = now;
      wake();
    };
    const handleWindowBlur = () => {
      setIsWindowBlurred(true);
    };
    const handleWindowFocus = () => {
      setIsWindowBlurred(false);
      wake();
    };

    scrollEl?.addEventListener('scroll', wake, { passive: true });
    hostEl?.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      clearIdleTimer();
      scrollEl?.removeEventListener('scroll', wake);
      hostEl?.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [isFocused, isHovered, isPeekingProgress, scrollContainerRef, visible]);

  if (!visible) {
    return null;
  }

  const visibilityState = resolveScrollToBottomVisibilityState({
    isWindowBlurred,
    isHovered,
    isFocused,
    isIdle,
    hasNewProgress,
  });
  const showExpandedLabel = hasNewProgress && isPeekingProgress;
  const label = i18nService.t(
    hasNewProgress ? 'coworkNewProgressScrollToBottom' : 'coworkScrollToBottom',
  );
  const visibilityClass = visibilityState === ScrollToBottomVisibilityState.Hidden
    ? 'pointer-events-none opacity-0'
    : visibilityState === ScrollToBottomVisibilityState.Dimmed
      ? 'pointer-events-auto opacity-60 hover:opacity-100'
      : 'pointer-events-auto opacity-100';

  return (
    <div
      ref={overlayRef}
      className={`pointer-events-none absolute inset-x-0 z-20 flex items-center justify-center px-3 transition-[bottom] duration-200 ease-out motion-reduce:transition-none ${
        // bottom-12 clears the float: its height (h-8) plus the gap below it (pb-2) and 0.5rem of air.
        raised ? 'bottom-12' : 'bottom-3'
      }`}
    >
      <button
        type="button"
        onClick={onClick}
        onWheel={onWheel}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        data-scroll-to-bottom="true"
        data-scroll-to-bottom-visibility={visibilityState}
        data-scroll-to-bottom-expanded={showExpandedLabel ? 'true' : 'false'}
        data-scroll-to-bottom-unread={hasNewProgress ? 'true' : 'false'}
        className={`relative inline-flex h-8 shrink-0 items-center justify-center rounded-full border transition-[opacity,background-color,color,border-color,padding] duration-200 ease-out motion-reduce:transition-none ${
          showExpandedLabel
            ? 'gap-1.5 border-primary/40 bg-background/95 px-3 text-xs font-medium text-foreground shadow-[0_3px_12px_rgba(15,23,42,0.16)] backdrop-blur-sm hover:bg-surface-raised dark:shadow-[0_4px_16px_rgba(0,0,0,0.42)]'
            : 'w-8 border-border bg-background/95 text-foreground/85 shadow-[0_2px_10px_rgba(15,23,42,0.12)] backdrop-blur-sm hover:bg-surface-raised hover:text-foreground dark:shadow-[0_2px_14px_rgba(0,0,0,0.36)]'
        } ${visibilityClass}`}
        aria-label={label}
        title={label}
      >
        {showExpandedLabel ? (
          <>
            <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
            <span className="whitespace-nowrap">{label}</span>
            <ArrowDownIcon className="h-3.5 w-3.5 stroke-[2.2]" />
          </>
        ) : (
          <>
            <ArrowDownIcon className="h-4 w-4 stroke-[2.1]" />
            {hasNewProgress && (
              <span
                data-scroll-to-bottom-dot="true"
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-primary ring-2 ring-background animate-pulse motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
          </>
        )}
      </button>
    </div>
  );
};

export default ConversationScrollToBottomButton;
