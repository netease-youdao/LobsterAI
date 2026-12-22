import { app, BrowserWindow } from 'electron';

/** Give immediate feedback while keeping renderers alive for graceful cleanup. */
export function hideAppWindowsForQuit(): void {
  // Chromium can queue a priority change for a renderer whose Mach port is
  // already gone by the time it runs. Only pin priority after quit is committed.
  if (process.platform === 'darwin') {
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
  }
  const startedAt = Date.now();
  let hiddenCount = 0;
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    try {
      window.hide();
      hiddenCount += 1;
    } catch (error) {
      console.warn('[AppQuit] failed to hide a window before cleanup:', error);
    }
  }
  console.log(`[AppQuit] Hid ${hiddenCount} windows before cleanup in ${Date.now() - startedAt}ms`);
}
