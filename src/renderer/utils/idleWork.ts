/** Run at most one unit per idle callback. Return true from a unit to schedule another. */
export function scheduleIdleWork(step: () => boolean | void, timeout?: number): () => void {
  let handle: number;
  const expires = timeout === undefined ? undefined : performance.now() + timeout;
  const hasIdleCallback = typeof window.requestIdleCallback === 'function';
  const schedule = () => {
    if (hasIdleCallback) {
      const options = expires === undefined ? undefined : { timeout: Math.max(1, Math.ceil(expires - performance.now())) };
      handle = window.requestIdleCallback(run, options);
    } else {
      handle = window.setTimeout(run, 32);
    }
  };
  const run = (deadline?: IdleDeadline) => {
    const canWait = expires === undefined || performance.now() < expires;
    if (canWait && deadline && !deadline.didTimeout && deadline.timeRemaining() < 4) {
      schedule();
      return;
    }
    if (step()) schedule();
  };
  schedule();
  return () => {
    if (hasIdleCallback) window.cancelIdleCallback(handle);
    else window.clearTimeout(handle);
  };
}
