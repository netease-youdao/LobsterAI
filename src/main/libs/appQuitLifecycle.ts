const CLEANUP_TIMEOUT_MS = 10_000;
const FINALIZE_MS = 2_000;
const MAX_EXIT_GRACE_MS = 7_000;

/** Windows can still be tearing down the DSH process after the IM and
 * session stop budgets have run. Respect its existing exit deadline once,
 * leaving a bounded window for local cleanup. Never extend a stalled RPC. */
export function watchAppCleanup(options: {
  windows: boolean;
  pendingChildExitMs: () => number;
  forceExit: (timeoutMs: number) => void;
}): () => void {
  let timer = setTimeout(() => {
    const pending = options.windows ? options.pendingChildExitMs() : 0;
    if (pending <= 0) {
      options.forceExit(CLEANUP_TIMEOUT_MS);
      return;
    }
    const grace = Math.min(MAX_EXIT_GRACE_MS, Math.ceil(pending) + FINALIZE_MS);
    console.warn(`[AppQuit] Waiting up to ${grace}ms more for Windows DSH exit and final cleanup`);
    timer = setTimeout(() => options.forceExit(CLEANUP_TIMEOUT_MS + grace), grace);
  }, CLEANUP_TIMEOUT_MS);
  return () => clearTimeout(timer);
}

/** A hidden window can still finish IPC work until Electron closes it.
 * Restore, in contrast, has already released its renderers and needs the
 * database file unlocked before the archive can be installed. */
export function closeStoreAfterWindows(
  quitting: boolean,
  onWillQuit: (close: () => void) => void,
  close: () => void,
): void {
  if (quitting) onWillQuit(close);
  else close();
}
