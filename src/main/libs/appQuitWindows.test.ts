import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAllWindows: vi.fn(),
  appendSwitch: vi.fn(),
}));

vi.mock('electron', () => ({ BrowserWindow: mocks, app: { commandLine: mocks } }));

import { hideAppWindowsForQuit } from './appQuitWindows';

function makeWindow() {
  let visible = true;
  return {
    isDestroyed: vi.fn(() => false),
    isVisible: () => visible,
    setEnabled: vi.fn(),
    hide: () => { visible = false; },
    destroy: vi.fn(),
  };
}

describe('hideAppWindowsForQuit', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  test('keeps macOS renderers at foreground priority before hiding them for final shutdown', () => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    mocks.getAllWindows.mockReturnValue([makeWindow()]);
    hideAppWindowsForQuit();

    expect(mocks.appendSwitch).toHaveBeenCalledExactlyOnceWith('disable-renderer-backgrounding');
    expect(mocks.appendSwitch).toHaveBeenCalledBefore(mocks.getAllWindows);
  });

  test.each(['linux', 'win32'])('leaves renderer prioritization unchanged on %s', (platform) => {
    vi.stubGlobal('process', { ...process, platform });
    mocks.getAllWindows.mockReturnValue([]);
    hideAppWindowsForQuit();

    expect(mocks.appendSwitch).not.toHaveBeenCalled();
  });

  test('hides windows synchronously while retaining them for storage cleanup', () => {
    const windows = [makeWindow(), makeWindow()];
    mocks.getAllWindows.mockReturnValue(windows);

    hideAppWindowsForQuit();

    for (const window of windows) {
      expect(window.isVisible()).toBe(false);
      expect(window.setEnabled).not.toHaveBeenCalled();
      expect(window.destroy).not.toHaveBeenCalled();
    }
  });

  test('skips destroyed windows without preventing other windows from hiding', () => {
    const destroyed = makeWindow();
    destroyed.isDestroyed.mockReturnValue(true);
    const live = makeWindow();
    mocks.getAllWindows.mockReturnValue([destroyed, live]);

    hideAppWindowsForQuit();

    expect(destroyed.setEnabled).not.toHaveBeenCalled();
    expect(live.isVisible()).toBe(false);
  });
});
