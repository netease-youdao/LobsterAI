import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import Toast, {
  DEFAULT_ACTION_TOAST_DURATION_MS,
  DEFAULT_ERROR_TOAST_DURATION_MS,
  DEFAULT_TOAST_DURATION_MS,
  DEFAULT_WARNING_TOAST_DURATION_MS,
  MAX_VISIBLE_TOASTS,
  MIN_RESUME_TOAST_DURATION_MS,
  resolveToastDurationMs,
  shouldShowToastCloseButton,
  ToastPlacement,
  ToastStack,
  ToastTone,
} from './Toast';
import {
  dismissToastItem,
  enqueueToast,
  normalizeToastEventDetail,
  pauseToastItem,
  resumeToastItem,
} from './toastQueue';

describe('Toast', () => {
  test('defaults to non-blocking top placement without a close button for plain transient info feedback', () => {
    const html = renderToStaticMarkup(React.createElement(Toast, {
      message: '已保存',
      closeLabel: '关闭',
      onClose: () => {},
    }));

    expect(html).toContain('pointer-events-none');
    expect(html).toContain('left-1/2');
    expect(html).toContain('top-12');
    expect(html).toContain('animate-fade-in-down');
    expect(html).not.toContain('top-1/2');
    expect(html).not.toContain('bottom-5');
    expect(html).toContain('non-draggable');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('aria-label="关闭"');
    expect(html).not.toContain('modal-backdrop');
    expect(html).not.toContain('fixed inset-0');
  });

  test('renders contained top toasts near the top edge of the container', () => {
    const html = renderToStaticMarkup(React.createElement(Toast, {
      contained: true,
      message: '操作失败',
      tone: ToastTone.Error,
      closeLabel: '关闭',
      onClose: () => {},
    }));

    expect(html).toContain('absolute');
    expect(html).toContain('top-3');
    expect(html).not.toContain('top-12');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('border-destructive/30');
    expect(html).toContain('aria-label="关闭"');
  });

  test('renders action toasts with both action and close buttons below the title bar', () => {
    const html = renderToStaticMarkup(React.createElement(Toast, {
      placement: ToastPlacement.Top,
      tone: ToastTone.Success,
      message: '已关闭 104 项闲置能力，每轮预计可省 ~3.5k tokens',
      actionLabel: '撤销',
      onAction: () => {},
      closeLabel: '关闭',
      onClose: () => {},
    }));

    expect(html).toContain('top-12');
    expect(html).toContain('non-draggable');
    expect(html).toContain('data-app-toast="true"');
    expect(html).toContain('撤销');
    expect(html).toContain('aria-label="关闭"');
    expect(html).toContain('text-success');
    expect(html).not.toContain('top-1/2');
    expect(html).not.toContain('bottom-');
  });

  test('keeps close button when custom icon is provided (e.g. cancellable progress toast)', () => {
    const html = renderToStaticMarkup(React.createElement(Toast, {
      message: '正在连接…',
      closeLabel: '取消连接',
      onClose: () => {},
      icon: React.createElement('span', { className: 'spinner' }),
    }));

    expect(html).toContain('spinner');
    expect(html).toContain('aria-label="取消连接"');
  });

  test('resolves close-button visibility by tone, action, custom icon, and explicit dismissible flag', () => {
    expect(shouldShowToastCloseButton({ hasOnClose: false, tone: ToastTone.Error })).toBe(false);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Info })).toBe(false);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Success })).toBe(false);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Warning })).toBe(true);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Error })).toBe(true);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Info, hasAction: true })).toBe(true);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Info, hasCustomIcon: true })).toBe(true);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Info, dismissible: true })).toBe(true);
    expect(shouldShowToastCloseButton({ hasOnClose: true, tone: ToastTone.Error, dismissible: false })).toBe(false);
  });

  test('resolves toast duration by explicit durationMs, action, tone, and default fallback', () => {
    expect(resolveToastDurationMs({ message: 'plain' })).toBe(DEFAULT_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({ message: 'success', tone: ToastTone.Success })).toBe(DEFAULT_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({ message: 'warn', tone: ToastTone.Warning })).toBe(DEFAULT_WARNING_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({ message: 'err', tone: ToastTone.Error })).toBe(DEFAULT_ERROR_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({
      message: 'with action',
      actionLabel: 'Undo',
      onAction: () => {},
    })).toBe(DEFAULT_ACTION_TOAST_DURATION_MS);
    expect(resolveToastDurationMs({
      message: 'custom',
      actionLabel: 'Undo',
      onAction: () => {},
      durationMs: 8000,
    })).toBe(8000);
    expect(resolveToastDurationMs({
      message: 'invalid custom',
      durationMs: 0,
    })).toBe(DEFAULT_TOAST_DURATION_MS);
  });

  test('renders ToastStack vertically for queued top toasts', () => {
    let queue = enqueueToast([], { message: '第一条提示' }, 1, 1000);
    queue = enqueueToast(queue, { message: '第二条报错', tone: ToastTone.Error }, 2, 1100);

    const html = renderToStaticMarkup(React.createElement(ToastStack, {
      toasts: queue,
      closeLabel: '关闭',
      onDismiss: () => {},
    }));

    expect(html).toContain('第一条提示');
    expect(html).toContain('第二条报错');
    expect(html.match(/data-app-toast="true"/g)).toHaveLength(2);
    expect(html).toContain('top-12');
    expect(html).toContain('flex-col');
  });
});

describe('toastQueue', () => {
  test('normalizes strings and trims whitespace while ignoring empty payloads', () => {
    expect(normalizeToastEventDetail('  hello  ')).toEqual({ message: 'hello' });
    expect(normalizeToastEventDetail('   ')).toBeNull();
    expect(normalizeToastEventDetail({ message: '' })).toBeNull();
    expect(normalizeToastEventDetail(null)).toBeNull();
  });

  test('deduplicates identical active toasts in place and caps stack size to MAX_VISIBLE_TOASTS', () => {
    let queue = enqueueToast([], { message: '网络异常', tone: ToastTone.Error }, 1, 1000);
    queue = enqueueToast(queue, { message: '网络异常', tone: ToastTone.Error }, 2, 2000);
    expect(queue).toHaveLength(1);
    expect(queue[0].id).toBe(1);
    expect(queue[0].revision).toBe(2);
    expect(queue[0].startedAt).toBe(2000);

    queue = enqueueToast(queue, { message: '第二条' }, 3, 2500);
    queue = enqueueToast(queue, { message: '第三条' }, 4, 3000);
    expect(queue).toHaveLength(MAX_VISIBLE_TOASTS);
    expect(queue.map((item) => item.detail.message)).toEqual(['第二条', '第三条']);

    queue = dismissToastItem(queue, 3);
    expect(queue.map((item) => item.detail.message)).toEqual(['第三条']);
  });

  test('pauses and resumes toast remaining time with a minimum floor', () => {
    let queue = enqueueToast([], { message: '导出成功', durationMs: 3000 }, 1, 1000);
    queue = pauseToastItem(queue, 1, 2000);
    expect(queue[0].paused).toBe(true);
    expect(queue[0].remainingMs).toBe(2000);

    queue = resumeToastItem(queue, 1, 5000);
    expect(queue[0].paused).toBe(false);
    expect(queue[0].startedAt).toBe(5000);
    expect(queue[0].remainingMs).toBe(2000);
    expect(queue[0].revision).toBe(2);

    // Pausing near expiration clamps remainingMs to MIN_RESUME_TOAST_DURATION_MS
    queue = pauseToastItem(queue, 1, 6900);
    expect(queue[0].remainingMs).toBe(MIN_RESUME_TOAST_DURATION_MS);
  });
});
