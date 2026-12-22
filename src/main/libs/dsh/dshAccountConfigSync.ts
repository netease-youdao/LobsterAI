import type { RemoteAccountTransition } from '../../remote/remoteAccountTransition';

/**
 * Only combine full refreshes waiting for account isolation. Once collection
 * starts, a new write needs a fresh snapshot. Bootstrap runs inside the barrier
 * and must call the underlying sync directly.
 */
export function createDshAccountConfigSync<T extends { success: boolean; error?: string }>(
  transition: RemoteAccountTransition,
  sync: (reason: string) => Promise<T>,
): (reason: string) => Promise<T> {
  let waiting: Promise<T> | undefined;

  function refresh(reason: string): Promise<T> {
    waiting ??= afterTransition(reason);
    return waiting;
  }

  async function afterTransition(reason: string): Promise<T> {
    let current: () => boolean;
    try {
      do {
        current = transition.capture();
        await transition.wait();
      } while (!current());
    } finally {
      waiting = undefined;
    }

    const result = await sync(reason);
    if (!current()) return refresh(reason);
    if (!result.success) throw new Error(result.error || 'DSH configuration sync failed');
    return result;
  }

  return refresh;
}
