import {
  ChevronLeftIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { i18nService } from '../services/i18n';
import SidebarAdBanner from './SidebarAdBanner';
import {
  type ClientBanner,
  getSidebarBannerVersion,
} from './sidebarAdBannerState';
import {
  getAdjacentSidebarCarouselKey,
  resolveSidebarCarouselDirection,
  resolveSidebarCarouselIndex,
  resolveSidebarCarouselJumpDirection,
  resolveSidebarCarouselSwipeOffset,
  resolveSidebarCarouselWheelOffset,
  shouldShowSidebarCarouselControls,
  shouldUseSidebarCarouselDots,
  type SidebarCarouselDirection,
} from './sidebarExperienceCarouselState';
import { useSidebarAdBanners } from './useSidebarAdBanners';

interface SidebarExperienceSlotProps {
  hidden?: boolean;
  exposureBlocked?: boolean;
  onVisibleChange?: (visible: boolean) => void;
}

interface BannerExperienceItem {
  key: string;
  banner: ClientBanner;
}

const SIDEBAR_BANNER_ROTATION_MS = 5000;
const DRAG_ACTIVATION_PX = 6;
const MAX_DRAG_PREVIEW_PX = 28;
const WHEEL_IDLE_RESET_MS = 160;
const WHEEL_SWIPE_COOLDOWN_MS = 420;

interface DragGestureState {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  dragging: boolean;
}

const isFocusVisibleTarget = (target: EventTarget | null): boolean => (
  typeof HTMLElement !== 'undefined'
  && target instanceof HTMLElement
  && typeof target.matches === 'function'
  && target.matches(':focus-visible')
);

const SidebarExperienceSlot: React.FC<SidebarExperienceSlotProps> = ({
  hidden = false,
  exposureBlocked,
  onVisibleChange,
}) => {
  const {
    visibleBanners,
    loading,
    dismissGroup,
  } = useSidebarAdBanners();
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [isKeyboardFocused, setIsKeyboardFocused] = useState(false);
  const [isManualPausedSelection, setIsManualPausedSelection] = useState(false);
  const [enterDirection, setEnterDirection] = useState<SidebarCarouselDirection | null>(null);
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const cardSurfaceRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragGestureState | null>(null);
  const suppressClickRef = useRef(false);
  const wheelDeltaXRef = useRef(0);
  const wheelResetTimerRef = useRef<number | null>(null);
  const wheelCooldownUntilRef = useRef(0);
  const remainingMsRef = useRef(SIDEBAR_BANNER_ROTATION_MS);
  const cycleStartedAtRef = useRef<number | null>(null);
  const isPaused = isHovered || isKeyboardFocused;
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;

  const items = useMemo<BannerExperienceItem[]>(
    () => visibleBanners.map(banner => ({
      key: `banner:${getSidebarBannerVersion(banner)}`,
      banner,
    })),
    [visibleBanners],
  );
  const itemKeys = useMemo(
    () => items.map(item => item.key),
    [items],
  );
  const activeIndex = resolveSidebarCarouselIndex(itemKeys, activeItemKey);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : null;
  const resolvedActiveItemKey = activeItem?.key ?? null;
  const showCarouselControls = shouldShowSidebarCarouselControls(items.length);
  const usePaginationDots = shouldUseSidebarCarouselDots(items.length);
  const displayed = Boolean(!hidden && !loading && activeItem);

  useEffect(() => {
    setActiveItemKey(currentKey => (
      currentKey === resolvedActiveItemKey
        ? currentKey
        : resolvedActiveItemKey
    ));
  }, [resolvedActiveItemKey]);

  useLayoutEffect(() => {
    onVisibleChange?.(displayed);
    return () => onVisibleChange?.(false);
  }, [displayed, onVisibleChange]);

  const changeActiveItem = useCallback((offset: number, manual = true) => {
    setEnterDirection(resolveSidebarCarouselDirection(offset));
    if (manual && isPausedRef.current) {
      setIsManualPausedSelection(true);
    }
    setActiveItemKey(currentKey => getAdjacentSidebarCarouselKey(
      itemKeys,
      currentKey,
      offset,
    ));
  }, [itemKeys]);

  const selectActiveIndex = useCallback((targetIndex: number) => {
    const nextKey = itemKeys[targetIndex];
    const direction = resolveSidebarCarouselJumpDirection(activeIndex, targetIndex);
    if (!nextKey || !direction) return;
    setEnterDirection(direction);
    if (isPausedRef.current) {
      setIsManualPausedSelection(true);
    }
    setActiveItemKey(nextKey);
  }, [activeIndex, itemKeys]);

  useEffect(() => {
    remainingMsRef.current = SIDEBAR_BANNER_ROTATION_MS;
    cycleStartedAtRef.current = null;
    if (hidden || items.length <= 1) {
      setEnterDirection(null);
      setIsManualPausedSelection(false);
      setIsHovered(false);
      setIsKeyboardFocused(false);
    }
  }, [hidden, items.length, resolvedActiveItemKey]);

  useEffect(() => {
    if (hidden || isPaused || items.length <= 1) return undefined;
    const delay = Math.max(0, remainingMsRef.current);
    cycleStartedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      cycleStartedAtRef.current = null;
      remainingMsRef.current = SIDEBAR_BANNER_ROTATION_MS;
      changeActiveItem(1, false);
    }, delay);
    return () => {
      window.clearTimeout(timer);
      if (cycleStartedAtRef.current !== null) {
        const elapsed = Date.now() - cycleStartedAtRef.current;
        remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
        cycleStartedAtRef.current = null;
      }
    };
  }, [changeActiveItem, hidden, isPaused, items.length, resolvedActiveItemKey]);

  // Support two-finger trackpad horizontal swipe on the banner card.
  useEffect(() => {
    const node = cardSurfaceRef.current;
    if (!node || hidden || !showCarouselControls) return undefined;

    const handleWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || event.deltaX === 0) {
        return;
      }
      event.preventDefault();
      const now = Date.now();
      if (now < wheelCooldownUntilRef.current) return;

      wheelDeltaXRef.current += event.deltaX;
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
      }
      wheelResetTimerRef.current = window.setTimeout(() => {
        wheelDeltaXRef.current = 0;
        wheelResetTimerRef.current = null;
      }, WHEEL_IDLE_RESET_MS);

      const offset = resolveSidebarCarouselWheelOffset(wheelDeltaXRef.current);
      if (offset !== 0) {
        wheelDeltaXRef.current = 0;
        wheelCooldownUntilRef.current = now + WHEEL_SWIPE_COOLDOWN_MS;
        changeActiveItem(offset);
      }
    };

    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', handleWheel);
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
        wheelResetTimerRef.current = null;
      }
      wheelDeltaXRef.current = 0;
    };
  }, [changeActiveItem, hidden, showCarouselControls]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (hidden || !showCarouselControls || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('button')) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      dragging: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = dragRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gesture.lastX = event.clientX;
    gesture.lastY = event.clientY;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.dragging) {
      if (Math.abs(dx) < DRAG_ACTIVATION_PX) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        dragRef.current = null;
        return;
      }
      gesture.dragging = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const clamped = Math.max(-MAX_DRAG_PREVIEW_PX, Math.min(MAX_DRAG_PREVIEW_PX, dx * 0.45));
    setDragOffsetPx(clamped);
  };

  const finishPointerDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const gesture = dragRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragOffsetPx(0);
    if (!gesture.dragging) return;
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (cancelled) return;
    const offset = resolveSidebarCarouselSwipeOffset(
      gesture.lastX - gesture.startX,
      gesture.lastY - gesture.startY,
    );
    if (offset !== 0) changeActiveItem(offset);
  };

  const handleClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClickRef.current = false;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!showCarouselControls) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      changeActiveItem(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      changeActiveItem(1);
    }
  };

  if (loading || !activeItem) return null;

  const arrowVisibilityClass = hidden
    ? 'pointer-events-none opacity-0'
    : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-has-[:focus-visible]/card:pointer-events-auto group-has-[:focus-visible]/card:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100';
  const arrowButtonClass = `${arrowVisibilityClass} flex h-5 w-5 items-center justify-center rounded-md text-foreground/45 transition-[opacity,color,background-color] duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40`;
  const closeLabel = showCarouselControls
    ? i18nService.t('sidebarCarouselCloseAll')
    : i18nService.t('close');
  const previousLabel = i18nService.t('sidebarCarouselPrevious');
  const nextLabel = i18nService.t('sidebarCarouselNext');

  return (
    <div
      aria-hidden={hidden || undefined}
      className={`pointer-events-none absolute inset-x-0 bottom-0 z-40 px-2.5 ${
        showCarouselControls ? 'pb-1' : 'pb-2'
      } transition-[opacity,transform] motion-reduce:transition-none ${
        hidden
          ? 'translate-y-2 opacity-0 duration-0'
          : 'translate-y-0 opacity-100 duration-200 ease-out'
      }`}
    >
      <div
        className={`group/card relative ${hidden ? 'pointer-events-none' : 'pointer-events-auto'}`}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => {
          setIsHovered(false);
          if (!isKeyboardFocused) setIsManualPausedSelection(false);
        }}
        onFocus={(event) => {
          if (isFocusVisibleTarget(event.target)) {
            setIsKeyboardFocused(true);
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsKeyboardFocused(false);
            if (!isHovered) setIsManualPausedSelection(false);
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <div
          ref={cardSurfaceRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={event => finishPointerDrag(event, false)}
          onPointerCancel={event => finishPointerDrag(event, true)}
          onClickCapture={handleClickCapture}
          className={`relative grid touch-pan-y ${dragOffsetPx === 0 ? 'transition-transform duration-150 ease-out' : ''}`}
          style={dragOffsetPx !== 0 ? { transform: `translateX(${dragOffsetPx}px)` } : undefined}
        >
          {items.map((item, index) => {
            const isActive = index === activeIndex;
            return (
              <div
                key={item.key}
                aria-hidden={!isActive || undefined}
                className={`col-start-1 row-start-1 flex min-w-0 items-stretch ${
                  isActive
                    ? 'z-10 opacity-100'
                    : 'pointer-events-none invisible z-0 opacity-0'
                }`}
              >
                <SidebarAdBanner
                  banner={item.banner}
                  hidden={hidden || !isActive}
                  exposureBlocked={exposureBlocked}
                  fillHeight={showCarouselControls}
                  closeLabel={closeLabel}
                  enterDirection={isActive ? enterDirection : null}
                  onDismiss={() => void dismissGroup()}
                />
              </div>
            );
          })}
        </div>
        {showCarouselControls && (
          <div className="flex items-center justify-center gap-1 pt-1">
            <button
              type="button"
              tabIndex={hidden ? -1 : 0}
              aria-label={previousLabel}
              title={previousLabel}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail > 0) {
                  event.currentTarget.blur();
                }
                changeActiveItem(-1);
              }}
              className={arrowButtonClass}
            >
              <ChevronLeftIcon className="h-3 w-3 stroke-[2.2]" aria-hidden="true" />
            </button>
            {usePaginationDots ? (
              <div className="inline-flex items-center">
                {items.map((item, index) => {
                  const isActive = index === activeIndex;
                  const showSolidActive = isActive && isManualPausedSelection && isPaused;
                  const dotLabel = i18nService
                    .t('sidebarCarouselGoTo')
                    .replace('{index}', String(index + 1));
                  return (
                    <button
                      key={item.key}
                      type="button"
                      tabIndex={hidden ? -1 : 0}
                      aria-label={dotLabel}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (event.detail > 0) {
                          event.currentTarget.blur();
                        }
                        selectActiveIndex(index);
                      }}
                      className="inline-flex h-5 cursor-pointer items-center justify-center rounded px-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40"
                    >
                      <span
                        className={`relative block h-1 overflow-hidden rounded-full transition-[width,background-color] duration-200 ${
                          isActive
                            ? (showSolidActive ? 'w-4 bg-foreground/60' : 'w-4 bg-foreground/[0.18]')
                            : 'w-1 bg-foreground/25'
                        }`}
                      >
                        {isActive && !showSolidActive && !hidden && (
                          <span
                            key={resolvedActiveItemKey}
                            className="sidebar-carousel-progress-fill absolute inset-0 rounded-full bg-foreground/65"
                            style={{
                              '--sidebar-carousel-duration': `${SIDEBAR_BANNER_ROTATION_MS}ms`,
                              animationPlayState: isPaused ? 'paused' : 'running',
                            } as React.CSSProperties}
                          />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <span
                className="px-1 text-[length:var(--lobster-text-sidebarMeta)] font-medium leading-none tabular-nums text-muted"
                aria-live="polite"
              >
                {activeIndex + 1} / {items.length}
              </span>
            )}
            <button
              type="button"
              tabIndex={hidden ? -1 : 0}
              aria-label={nextLabel}
              title={nextLabel}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail > 0) {
                  event.currentTarget.blur();
                }
                changeActiveItem(1);
              }}
              className={arrowButtonClass}
            >
              <ChevronRightIcon className="h-3 w-3 stroke-[2.2]" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default SidebarExperienceSlot;
