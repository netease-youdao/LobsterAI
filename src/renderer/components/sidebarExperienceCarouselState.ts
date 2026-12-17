export const SIDEBAR_CAROUSEL_DRAG_THRESHOLD_PX = 32;
export const SIDEBAR_CAROUSEL_WHEEL_THRESHOLD_PX = 36;
export const SIDEBAR_CAROUSEL_MAX_DOTS = 5;

export const SidebarCarouselDirection = {
  Next: 'next',
  Previous: 'previous',
} as const;
export type SidebarCarouselDirection =
  typeof SidebarCarouselDirection[keyof typeof SidebarCarouselDirection];

export const shouldShowSidebarCarouselControls = (
  itemCount: number,
): boolean => itemCount > 1;

export const shouldUseSidebarCarouselDots = (
  itemCount: number,
): boolean => itemCount > 1 && itemCount <= SIDEBAR_CAROUSEL_MAX_DOTS;

export const resolveSidebarCarouselDirection = (
  offset: number,
): SidebarCarouselDirection => (
  offset < 0 ? SidebarCarouselDirection.Previous : SidebarCarouselDirection.Next
);

export const resolveSidebarCarouselJumpDirection = (
  currentIndex: number,
  targetIndex: number,
): SidebarCarouselDirection | null => {
  if (currentIndex < 0 || targetIndex < 0 || currentIndex === targetIndex) {
    return null;
  }
  return targetIndex > currentIndex
    ? SidebarCarouselDirection.Next
    : SidebarCarouselDirection.Previous;
};

export const resolveSidebarCarouselSwipeOffset = (
  deltaX: number,
  deltaY: number,
  threshold = SIDEBAR_CAROUSEL_DRAG_THRESHOLD_PX,
): -1 | 0 | 1 => {
  if (Math.abs(deltaX) < threshold || Math.abs(deltaX) <= Math.abs(deltaY)) {
    return 0;
  }
  return deltaX < 0 ? 1 : -1;
};

export const resolveSidebarCarouselWheelOffset = (
  accumulatedDeltaX: number,
  threshold = SIDEBAR_CAROUSEL_WHEEL_THRESHOLD_PX,
): -1 | 0 | 1 => {
  if (Math.abs(accumulatedDeltaX) < threshold) return 0;
  return accumulatedDeltaX > 0 ? 1 : -1;
};

export const resolveSidebarCarouselIndex = (
  itemKeys: string[],
  activeItemKey: string | null,
): number => {
  if (itemKeys.length === 0) return -1;
  const activeIndex = activeItemKey
    ? itemKeys.indexOf(activeItemKey)
    : -1;
  return activeIndex >= 0 ? activeIndex : 0;
};

export const getAdjacentSidebarCarouselKey = (
  itemKeys: string[],
  activeItemKey: string | null,
  offset: number,
): string | null => {
  const activeIndex = resolveSidebarCarouselIndex(itemKeys, activeItemKey);
  if (activeIndex < 0) return null;
  const nextIndex = (
    (activeIndex + offset) % itemKeys.length + itemKeys.length
  ) % itemKeys.length;
  return itemKeys[nextIndex];
};
