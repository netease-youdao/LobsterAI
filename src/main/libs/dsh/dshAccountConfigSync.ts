import type { RemoteAccountTransition } from '../../remote/remoteAccountTransition';

/**
 * Serialize full refreshes for the same identity. DSH discards earlier writes
 * when another snapshot starts. Collect queued updates together after the
 * active write finishes. Bootstrap runs inside the barrier
 * and must call the underlying sync directly.
 */
export function createDshAccountConfigSync<T extends { success: boolean; superseded?: boolean; error?: string }>(
  transition: RemoteAccountTransition,
  sync: (reason: string) => Promise<T>,
): (reason: string) => Promise<T> {
  let waiting: { current: () => boolean; result: Promise<T> } | undefined;
  let active: { current: () => boolean; done: Promise<void> } | undefined;

  function refresh(reason: string, retry = true): Promise<T> {
    if (waiting?.current()) return waiting.result;
    const current = transition.capture();
    const result = afterTransition(reason, current, retry);
    waiting = { current, result };
    return result;
  }

  async function afterTransition(reason: string, current: () => boolean, retry: boolean): Promise<T> {
    try {
      await transition.wait();
      if (current() && active?.current()) await active.done;
    } finally {
      if (waiting?.current === current) waiting = undefined;
    }
    if (!current()) return refresh(reason);

    const { promise: done, resolve } = Promise.withResolvers<void>();
    active = { current, done };
    try {
      const result = await sync(reason);
      if (!current()) return refresh(reason);
      // Bootstrap or a policy change may supersede an in-flight snapshot. Join
      // the queued refresh or collect once more, never replay the old payload.
      if (retry && result.superseded) return refresh(reason, false);
      if (!result.success) throw new Error(result.error || 'DSH configuration sync failed');
      return result;
    } finally {
      if (active?.done === done) active = undefined;
      resolve();
    }
  }

  return refresh;
}
