import { afterEach, expect, test, vi } from 'vitest';

vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('expires an unanswered WeCom popup and accepts credentials on retry', async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  const browser = Object.assign(new EventTarget(), {
    open: vi.fn(() => ({ closed: false, close })),
    screen: { width: 1200, height: 800 },
  });
  vi.stubGlobal('window', browser);
  const { authorizeWecomBot } = await import('./wecomBotAuthorization');
  const expired = expect(authorizeWecomBot()).rejects.toThrow('imWecomQuickSetupTimeout');
  await vi.advanceTimersByTimeAsync(300_000);
  await expired;
  expect(close).toHaveBeenCalledOnce();

  const retry = authorizeWecomBot();
  const credentials = { botid: 'test-bot', secret: 'test-secret' };
  browser.dispatchEvent(new MessageEvent('message', {
    origin: 'https://work.weixin.qq.com',
    data: { type: 'AUTH_SUCCESS', payload: credentials },
  }));
  await expect(retry).resolves.toEqual(credentials);
  expect(vi.getTimerCount()).toBe(0);
});

test('reports a blocked or manually closed popup and releases all timers', async () => {
  vi.useFakeTimers();
  const popup = { closed: false, close: vi.fn() };
  const open = vi.fn<() => typeof popup | null>().mockReturnValueOnce(null).mockReturnValue(popup);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    open,
    screen: { width: 1200, height: 800 },
  }));
  const { authorizeWecomBot } = await import('./wecomBotAuthorization');
  await expect(authorizeWecomBot()).rejects.toMatchObject({ code: 'WINDOW_BLOCKED' });
  expect(vi.getTimerCount()).toBe(0);

  const cancelled = expect(authorizeWecomBot()).rejects.toMatchObject({ code: 'CANCELLED' });
  popup.closed = true;
  await vi.advanceTimersByTimeAsync(500);
  await cancelled;
  expect(vi.getTimerCount()).toBe(0);
  expect(popup.close).not.toHaveBeenCalled();
});
