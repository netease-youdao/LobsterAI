import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { ScreenshotError } from '../../shared/screenshot/constants';
import { intakeNativePaths } from './attachmentIntake';
import { captureAttachment, keepScreenshotWindow, setKeepScreenshotWindow } from './screenshot';

vi.mock('./attachmentIntake', () => ({ intakeNativePaths: vi.fn() }));
const start = vi.fn();
const fromRenderer = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('window', { electron: { screenshot: { start }, log: { fromRenderer } } });
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
  const storage = new Map();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
});
afterEach(() => vi.unstubAllGlobals());

describe('screenshot composer integration', () => {
  test('old profiles keep the main window by default, one-shot hide never changes that preference', async () => {
    expect(keepScreenshotWindow()).toBe(true);
    start.mockResolvedValue({});
    await captureAttachment('/project', undefined, false);
    expect(start).toHaveBeenCalledWith('/project', true);
    expect(intakeNativePaths).not.toHaveBeenCalled();
    expect(keepScreenshotWindow()).toBe(true);
    expect(setKeepScreenshotWindow(false)).toBe(true);
    expect(keepScreenshotWindow()).toBe(false);
  });

  test('storage restrictions and missing preload fail safely', async () => {
    vi.stubGlobal('localStorage', null);
    expect(keepScreenshotWindow()).toBe(true);
    expect(setKeepScreenshotWindow(false)).toBe(false);
    vi.stubGlobal('window', {});
    expect(await captureAttachment('/project', undefined, true)).toEqual({ error: ScreenshotError.Capture });
  });

  test('only the confirmed image goes to the original draft, logs contain no path or session identifier', async () => {
    start.mockResolvedValue({ path: '/private/path/file.png' });
    vi.mocked(intakeNativePaths).mockResolvedValue({ attachments: [], errors: [] });
    await captureAttachment('/private/path', 'private-session', true);
    expect(start).toHaveBeenCalledWith('/private/path', false);
    expect(intakeNativePaths).toHaveBeenCalledWith({
      paths: ['/private/path/file.png'], workspaceDir: '/private/path', sessionId: 'private-session',
    });
    expect(fromRenderer).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(fromRenderer.mock.calls)).not.toMatch(/private|file.png/);
  });

  test('logging failures never block error recovery or leak the raw bridge exception', async () => {
    fromRenderer.mockImplementation(() => { throw new Error('bridge closed'); });
    start.mockRejectedValue(new Error('private folder'));
    expect(await captureAttachment('/private', undefined, false)).toEqual({ error: ScreenshotError.Capture });
    expect(intakeNativePaths).not.toHaveBeenCalled();
    expect(JSON.stringify(fromRenderer.mock.calls)).not.toContain('private');
  });
});
