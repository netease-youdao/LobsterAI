// Preserve the existing near-bottom convenience while attached. After an
// explicit upward gesture, require the viewport to return to the actual bottom
// (allowing for fractional CSS pixels) before following streaming content again.
export const CONVERSATION_AUTO_SCROLL_THRESHOLD = 120;
export const CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD = 2;
export const CONVERSATION_PAGINATION_EDGE_THRESHOLD = 80;

export const isWheelScrollingAwayFromBottom = (deltaY: number): boolean => deltaY < 0;

export const canScrollElementInWheelDirection = (
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  deltaY: number,
): boolean => {
  if (scrollHeight <= clientHeight) return false;
  if (deltaY < 0) return scrollTop > 0;
  if (deltaY > 0) return scrollTop + clientHeight < scrollHeight;
  return false;
};

export interface ConversationScrollPosition {
  top: number;
  distanceToBottom: number;
}

export const isMovingTowardConversationBottom = (
  previous: ConversationScrollPosition | null,
  current: ConversationScrollPosition,
): boolean => previous !== null && current.top > previous.top && current.distanceToBottom < previous.distanceToBottom;

export const shouldAutoScrollForPosition = (
  distanceToBottom: number,
  userDetachedFromBottom: boolean,
  autoScrollLocked = false,
  movingTowardBottom = false,
): boolean => {
  if (autoScrollLocked) return false;
  if (userDetachedFromBottom) {
    // The first few trackpad deltas can still be inside the bottom tolerance.
    return movingTowardBottom && distanceToBottom <= CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD;
  }
  return distanceToBottom <= CONVERSATION_AUTO_SCROLL_THRESHOLD;
};

// The viewport can shrink under a reader without any scroll from them (the
// question dock opening, a taller prompt input). A scroll event from that same
// frame may already have been measured against the smaller viewport and turned
// following off, so also judge the position by the height before the resize.
export const shouldKeepBottomOnViewportResize = (
  following: boolean,
  distanceToBottomBeforeResize: number,
  userDetachedFromBottom: boolean,
  viewportLocked: boolean,
): boolean => following || shouldAutoScrollForPosition(
  distanceToBottomBeforeResize,
  userDetachedFromBottom,
  viewportLocked,
);

export const isAtConversationSessionBottom = (
  messagesOffset: number,
  loadedMessageCount: number,
  totalMessageCount: number,
  distanceToLoadedBottom: number,
): boolean => (
  messagesOffset + loadedMessageCount >= totalMessageCount
  && distanceToLoadedBottom <= CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD
);

export const shouldLoadNewerConversationMessages = (
  messagesOffset: number,
  loadedMessageCount: number,
  totalMessageCount: number,
  distanceToLoadedBottom: number,
  isLoading: boolean,
): boolean => (
  !isLoading
  && messagesOffset + loadedMessageCount < totalMessageCount
  && distanceToLoadedBottom <= CONVERSATION_PAGINATION_EDGE_THRESHOLD
);
