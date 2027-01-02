import { ScreenshotError } from '../../shared/screenshot/constants';
import { intakeNativePaths } from './attachmentIntake';

const KEEP_WINDOW = 'lobster.screenshot.keepWindow';

export function logScreenshot(message: string, level: 'debug' | 'info' | 'warn' = 'debug') {
  try {
    window.electron?.log?.fromRenderer?.(level, 'ScreenshotRenderer', message);
  } catch {
    // Closing a renderer can tear down its log bridge before a pending operation completes.
  }
}

export function keepScreenshotWindow(): boolean {
  try {
    return localStorage.getItem(KEEP_WINDOW) !== 'false';
  } catch {
    logScreenshot('Cannot read window preference', 'warn');
    return true;
  }
}

export function setKeepScreenshotWindow(keep: boolean): boolean {
  try {
    localStorage.setItem(KEEP_WINDOW, String(keep));
    return true;
  } catch {
    logScreenshot('Cannot persist window preference', 'warn');
    return false;
  }
}

export async function captureAttachment(workspaceDir: string, sessionId: string | undefined, keep: boolean) {
  logScreenshot(`Capture requested keepWindow=${keep} existingSession=${!!sessionId}`, 'info');
  try {
    // Let the button, tooltip and one-shot menu leave the compositor first.
    if (keep) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const result = await window.electron.screenshot.start(workspaceDir, !keep);
    if (!result.path) {
      if (result.error) logScreenshot(`Capture failed code=${result.error}`, 'warn');
      return { error: result.error };
    }
    const started = performance.now();
    const intake = await intakeNativePaths({ paths: [result.path], sessionId, workspaceDir });
    const elapsed = Math.round(performance.now() - started);
    logScreenshot(`Attachment intake count=${intake.attachments.length} errors=${intake.errors.length} ms=${elapsed}`,
      intake.errors.length ? 'warn' : 'info');
    return { intake };
  } catch {
    logScreenshot('Capture or attachment bridge unavailable', 'warn');
    return { error: ScreenshotError.Capture };
  }
}
