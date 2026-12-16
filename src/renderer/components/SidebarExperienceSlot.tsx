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
  resolveSidebarCarouselIndex,
  resolveSidebarCarouselSwipeOffset,
  resolveSidebarCarouselWheelOffset,
  shouldShowSidebarCarouselControls,
} from './sidebarExperienceCarouselState';
import { useSidebarAdBanners } from './useSidebarAdBanners';

interface SidebarExperienceSlotProps {
  hidden?: boolean;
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

const SidebarExperienceSlot: React.FC<SidebarExperienceSlotProps> = ({
  hidden = false,
  onVisibleChange,
}) => {
  const {
    visibleBanners,
    loading,
    dismissGroup,
  } = useSidebarAdBanners();
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const cardSurfaceRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragGestureState | null>(null);
  const suppressClickRef = useRef(false);
  const wheelDeltaXRef = useRef(0);
  const wheelResetTimerRef = useRef<number | null>(null);
  const wheelCooldownUntilRef = useRef(0);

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

  const changeActiveItem = useCallback((offset: number) => {
    setActiveItemKey(currentKey => getAdjacentSidebarCarouselKey(
      itemKeys,
      currentKey,
      offset,
    ));
  }, [itemKeys]);

  useEffect(() => {
    if (hidden || isPaused || items.length <= 1) return undefined;
    const timer = window.setInterval(() => {
      changeActiveItem(1);
    }, SIDEBAR_BANNER_ROTATION_MS);
    return () => window.clearInterval(timer);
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
    : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100';
  const arrowButtonClass = `${arrowVisibilityClass} absolute top-1/2 z-30 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-neutral-600 shadow-sm ring-1 ring-black/10 backdrop-blur-sm transition-all duration-150 hover:bg-white hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40 dark:bg-neutral-800/90 dark:text-neutral-300 dark:ring-white/15 dark:hover:bg-neutral-700 dark:hover:text-white`;

  return (
    <div
      aria-hidden={hidden || undefined}
      className={`pointer-events-none absolute inset-x-0 bottom-0 z-40 px-2.5 pb-1 transition-[opacity,transform] motion-reduce:transition-none ${
        hidden
          ? 'translate-y-2 opacity-0 duration-0'
          : 'translate-y-0 opacity-100 duration-200 ease-out'
      }`}
    >
      <div
        className={`group/card relative ${hidden ? 'pointer-events-none' : 'pointer-events-auto'}`}
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
        onFocus={() => setIsPaused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsPaused(false);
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
                className={`col-start-1 row-start-1 flex min-w-0 items-stretch transition-opacity duration-150 motion-reduce:transition-none ${
                  isActive
                    ? 'z-10 opacity-100'
                    : 'pointer-events-none invisible z-0 opacity-0'
                }`}
              >
                <SidebarAdBanner
                  banner={item.banner}
                  hidden={hidden || !isActive}
                  fillHeight={showCarouselControls}
                  onDismiss={() => void dismissGroup()}
                />
              </div>
            );
          })}
        </div>
        {showCarouselControls && (
          <>
            <button
              type="button"
              tabIndex={hidden ? -1 : 0}
              aria-label={i18nService.t('sidebarCarouselPrevious')}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail > 0) {
                  event.currentTarget.blur();
                }
                changeActiveItem(-1);
              }}
              className={`${arrowButtonClass} -left-2`}
            >
              <ChevronLeftIcon className="h-3 w-3 stroke-[2.2]" />
            </button>
            <button
              type="button"
              tabIndex={hidden ? -1 : 0}
              aria-label={i18nService.t('sidebarCarouselNext')}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail > 0) {
                  event.currentTarget.blur();
                }
                changeActiveItem(1);
              }}
              className={`${arrowButtonClass} -right-2`}
            >
              <ChevronRightIcon className="h-3 w-3 stroke-[2.2]" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};

export default SidebarExperienceSlot;
