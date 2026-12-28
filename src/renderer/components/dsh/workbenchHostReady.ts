// History can open while the Host is still starting.
// Subscribe before querying so a ready notification cannot fall between
// the two. Recheck the live Host on every wake, including after a restart.
export function waitForPreviewHost(
  isReady: () => Promise<boolean>,
  subscribe: ((wake: () => void) => () => void) | undefined,
  signal: AbortSignal,
  deadline: number,
): Promise<boolean> {
  if (signal.aborted || deadline <= Date.now()) return Promise.resolve(false);
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    let version = 0;
    let unsubscribe: (() => void) | undefined;
    const finish = (ready: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(expiry);
      clearTimeout(timer);
      unsubscribe?.();
      signal.removeEventListener('abort', cancel);
      resolve(ready);
    };
    const cancel = () => finish(false);
    const expiry = setTimeout(cancel, deadline - Date.now());
    const check = async () => {
      if (finished) return;
      const request = ++version;
      clearTimeout(timer);
      try {
        const ready = await isReady();
        if (finished || version !== request) return;
        if (ready) return finish(Date.now() < deadline);
      } catch {
        if (version === request) cancel();
        return;
      }
      timer = setTimeout(check, 400);
    };
    signal.addEventListener('abort', cancel);
    unsubscribe = subscribe?.(check);
    void check();
  });
}
