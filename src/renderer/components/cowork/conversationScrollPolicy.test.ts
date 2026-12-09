import { describe, expect, test } from 'vitest';

import {
  canScrollElementInWheelDirection,
  CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD,
  CONVERSATION_AUTO_SCROLL_THRESHOLD,
  CONVERSATION_PAGINATION_EDGE_THRESHOLD,
  isAtConversationSessionBottom,
  isMovingTowardConversationBottom,
  isWheelScrollingAwayFromBottom,
  shouldAutoScrollForPosition,
  shouldKeepBottomOnViewportResize,
  shouldLoadNewerConversationMessages,
} from './conversationScrollPolicy';

describe('conversationScrollPolicy', () => {
  test('keeps the existing near-bottom threshold while attached', () => {
    expect(shouldAutoScrollForPosition(CONVERSATION_AUTO_SCROLL_THRESHOLD, false)).toBe(true);
    expect(shouldAutoScrollForPosition(CONVERSATION_AUTO_SCROLL_THRESHOLD + 1, false)).toBe(false);
  });

  test('keeps following off during a fractional upward gesture, even inside the bottom tolerance', () => {
    for (const distance of [0, 0.5, 1, CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD]) {
      expect(shouldAutoScrollForPosition(distance, true, false, false)).toBe(false);
    }
  });

  test('distinguishes a return scroll from prepending history or resizing the viewport', () => {
    const previous = { top: 150, distanceToBottom: 1 };
    expect(isMovingTowardConversationBottom(null, previous)).toBe(false);
    expect(isMovingTowardConversationBottom(previous, { top: 149.5, distanceToBottom: 1.5 })).toBe(false);
    expect(isMovingTowardConversationBottom(previous, { top: 250, distanceToBottom: 1 })).toBe(false);
    expect(isMovingTowardConversationBottom(previous, { top: 150, distanceToBottom: 0 })).toBe(false);
    expect(isMovingTowardConversationBottom(previous, { top: 150.5, distanceToBottom: 0.5 })).toBe(true);
  });

  test('reattaches only when returning within the fractional bottom tolerance', () => {
    expect(shouldAutoScrollForPosition(CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD + 1, true, false, true)).toBe(false);
    expect(shouldAutoScrollForPosition(CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD, true, false, true)).toBe(true);
    expect(shouldAutoScrollForPosition(0, true, false, true)).toBe(true);
  });

  test('keeps auto-scroll disabled while programmatic navigation owns the viewport', () => {
    expect(shouldAutoScrollForPosition(0, true, true, true)).toBe(false);
    expect(shouldAutoScrollForPosition(0, false, true)).toBe(false);
  });

  test('keeps a following reader at the bottom when the viewport shrinks under them', () => {
    expect(shouldKeepBottomOnViewportResize(true, 400, false, false)).toBe(true);
    // A same-frame scroll event already measured the smaller viewport and turned following off.
    expect(shouldKeepBottomOnViewportResize(false, -64, false, false)).toBe(true);
    expect(shouldKeepBottomOnViewportResize(false, CONVERSATION_AUTO_SCROLL_THRESHOLD + 1, false, false)).toBe(false);
    // A reader who scrolled up on purpose, or a locked search viewport, stays where it is.
    expect(shouldKeepBottomOnViewportResize(false, 0.5, true, false)).toBe(false);
    expect(shouldKeepBottomOnViewportResize(false, CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD + 1, true, false)).toBe(false);
    expect(shouldKeepBottomOnViewportResize(false, 0, false, true)).toBe(false);
  });

  test('distinguishes a paged window bottom from the real session bottom', () => {
    expect(isAtConversationSessionBottom(0, 50, 171, 0)).toBe(false);
    expect(isAtConversationSessionBottom(121, 50, 171, 0)).toBe(true);
    expect(isAtConversationSessionBottom(
      121,
      50,
      171,
      CONVERSATION_AUTO_SCROLL_REATTACH_THRESHOLD + 1,
    )).toBe(false);
  });

  test('loads the next page only near the bottom of a non-final message window', () => {
    expect(shouldLoadNewerConversationMessages(0, 50, 171, 0, false)).toBe(true);
    expect(shouldLoadNewerConversationMessages(
      0,
      50,
      171,
      CONVERSATION_PAGINATION_EDGE_THRESHOLD + 1,
      false,
    )).toBe(false);
    expect(shouldLoadNewerConversationMessages(121, 50, 171, 0, false)).toBe(false);
    expect(shouldLoadNewerConversationMessages(0, 50, 171, 0, true)).toBe(false);
  });

  test('treats only upward wheel movement as scrolling away from the bottom', () => {
    expect(isWheelScrollingAwayFromBottom(-1)).toBe(true);
    expect(isWheelScrollingAwayFromBottom(0)).toBe(false);
    expect(isWheelScrollingAwayFromBottom(1)).toBe(false);
  });

  test('allows nested scroll areas to consume wheel movement before the conversation', () => {
    expect(canScrollElementInWheelDirection(20, 200, 100, -1)).toBe(true);
    expect(canScrollElementInWheelDirection(0, 200, 100, -1)).toBe(false);
    expect(canScrollElementInWheelDirection(20, 200, 100, 1)).toBe(true);
    expect(canScrollElementInWheelDirection(100, 200, 100, 1)).toBe(false);
    expect(canScrollElementInWheelDirection(0, 100, 100, -1)).toBe(false);
  });
});
