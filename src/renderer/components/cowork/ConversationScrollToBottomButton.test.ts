import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { i18nService } from '../../services/i18n';
import ConversationScrollToBottomButton, {
  resolveScrollToBottomVisibilityState,
  ScrollToBottomVisibilityState,
} from './ConversationScrollToBottomButton';

describe('ConversationScrollToBottomButton', () => {
  test('resolves visibility state for active, idle, unread, and blurred states', () => {
    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: false,
      isHovered: false,
      isFocused: false,
      isIdle: false,
      hasNewProgress: false,
    })).toBe(ScrollToBottomVisibilityState.Active);

    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: false,
      isHovered: false,
      isFocused: false,
      isIdle: true,
      hasNewProgress: false,
    })).toBe(ScrollToBottomVisibilityState.Hidden);

    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: false,
      isHovered: false,
      isFocused: false,
      isIdle: true,
      hasNewProgress: true,
    })).toBe(ScrollToBottomVisibilityState.Dimmed);

    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: true,
      isHovered: false,
      isFocused: false,
      isIdle: false,
      hasNewProgress: true,
    })).toBe(ScrollToBottomVisibilityState.Hidden);

    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: true,
      isHovered: true,
      isFocused: false,
      isIdle: true,
      hasNewProgress: false,
    })).toBe(ScrollToBottomVisibilityState.Active);

    expect(resolveScrollToBottomVisibilityState({
      isWindowBlurred: false,
      isHovered: false,
      isFocused: true,
      isIdle: true,
      hasNewProgress: false,
    })).toBe(ScrollToBottomVisibilityState.Active);
  });

  test('renders nothing when hidden and a centered compact circular button with optional unread dot when visible', () => {
    i18nService.setLanguage('zh', { persist: false });
    const scrollContainerRef = React.createRef<HTMLElement>();

    expect(renderToStaticMarkup(
      React.createElement(ConversationScrollToBottomButton, {
        visible: false,
        hasNewProgress: false,
        scrollContainerRef,
        onClick: vi.fn(),
        onWheel: vi.fn(),
      }),
    )).toBe('');

    const idleHtml = renderToStaticMarkup(
      React.createElement(ConversationScrollToBottomButton, {
        visible: true,
        hasNewProgress: false,
        scrollContainerRef,
        onClick: vi.fn(),
        onWheel: vi.fn(),
      }),
    );
    expect(idleHtml).toContain('data-scroll-to-bottom="true"');
    expect(idleHtml).toContain('justify-center');
    expect(idleHtml).toContain('w-8');
    expect(idleHtml).not.toContain('data-scroll-to-bottom-dot="true"');

    const unreadHtml = renderToStaticMarkup(
      React.createElement(ConversationScrollToBottomButton, {
        visible: true,
        hasNewProgress: true,
        scrollContainerRef,
        onClick: vi.fn(),
        onWheel: vi.fn(),
      }),
    );
    expect(unreadHtml).toContain('data-scroll-to-bottom-unread="true"');
    expect(unreadHtml).toContain('data-scroll-to-bottom-dot="true"');
    expect(unreadHtml).toContain(`aria-label="${i18nService.t('coworkNewProgressScrollToBottom')}"`);
  });
});
