import { spawn } from 'node:child_process';

import { app } from 'electron';

import { ensureOsCryptKeyRing } from './remoteOsCryptKeyBackup';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

let cancelPending: (() => void) | undefined;

/** Follow only the active identity, including after a reset switches namespaces. */
export function backUpActiveOsCryptKey(identityDir: string, userData: string): void {
  cancelPending?.();
  if (ensureOsCryptKeyRing(identityDir, userData)) return;

  // Chromium batches preference writes on a new profile. Poll briefly, then
  // retain only a final quit hook if the key is still unavailable.
  let remaining = 60;
  const timer = setInterval(() => {
    if (ensureOsCryptKeyRing(identityDir, userData)) cancel();
    else if (--remaining === 0) clearInterval(timer);
  }, 500);
  timer.unref();

  function cancel() {
    clearInterval(timer);
    app.off('quit', onQuit);
    cancelPending = undefined;
  }

  function onQuit() {
    cancel();
    if (ensureOsCryptKeyRing(identityDir, userData)) return;
    // Even the quit event precedes Chromium's final preference flush. The
    // short-lived Node worker only receives directory paths, never key data.
    try {
      const worker = remoteWorkerPath(RemoteWorkerFile.OsCryptKeyBackup);
      const child = spawn(process.execPath, [worker, identityDir, userData], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        // unref alone does not let the worker outlive the Windows parent job.
        detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.once('error', () => { /* Best effort during shutdown. */ });
      child.unref();
    } catch { /* Backup must not prevent the app from exiting. */ }
  }

  cancelPending = cancel;
  app.once('quit', onQuit);
}
