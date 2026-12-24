import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { DshSocketErrorCode, type DshTypertClient } from './dshTypertClient';

const CONFIG_RETRY_DELAYS_MS = [250, 1_000, 2_000] as const;
const CONFIG_HEALTH_TIMEOUT_MS = 8_000;
const CONFIG_DRAIN_TIMEOUT_MS = 3_000;
const BUSY_HOST_GRACE_MS = 45_000;

async function waitForWrites(writes: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      writes.then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function isConfigConnectionReset(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === DshSocketErrorCode.ConnectionReset;
}

/** One budget per configuration pass, including all cached settings. A live
 * mux alone doesn't mean that the ops endpoint is ready to accept writes. */
export function createConfigRetry(getActiveClient: () => DshTypertClient | null) {
  let attempt = 0;
  let waitedForHost = false;
  return async (pendingWrites?: Promise<unknown>): Promise<boolean> => {
    const client = getActiveClient();
    if (!client) return false;
    while (attempt < CONFIG_RETRY_DELAYS_MS.length) {
      const delayMs = CONFIG_RETRY_DELAYS_MS[attempt++];
      await new Promise<void>(resolve => setTimeout(resolve, delayMs));
      if (client !== getActiveClient()) return false;
      const health = await client.callOps<{ ok: boolean }>(
        DshOpsAction.Health, undefined, AbortSignal.timeout(CONFIG_HEALTH_TIMEOUT_MS),
      ).catch((): null => null);
      if (client !== getActiveClient()) return false;
      if (health?.ok) return true;
      // A busy Windows host may not even serve health until a concurrently
      // applied policy finishes. Reserve the remaining probes for that point.
      if (pendingWrites && !waitedForHost && attempt < CONFIG_RETRY_DELAYS_MS.length) {
        waitedForHost = true;
        console.warn('[DshBootstrap] Waiting for in-flight configuration after a failed health check');
        await waitForWrites(pendingWrites, BUSY_HOST_GRACE_MS);
        if (client !== getActiveClient()) return false;
      }
    }
    return false;
  };
}

type ConfigWrite = () => Promise<unknown>;
interface ConfigTask {
  write: ConfigWrite;
  pending: Promise<unknown>;
  failure?: { error: unknown };
}

/** Start independent writes in parallel. Retry only reset writes against
 * the original healthy host, keeping slow writes in the readiness gate. */
export function createConfigBatch(getActiveClient: () => DshTypertClient | null, reason: string, initial: boolean) {
  const retry = createConfigRetry(getActiveClient);
  let attempts = 0;
  let tasks: ConfigTask[] = [];

  const add = (write: ConfigWrite) => {
    const task: ConfigTask = { write, pending: write() };
    // The caller may still be resolving OAuth MCP specs when an earlier RPC fails.
    // Observe it now, then propagate the original rejection in wait().
    void task.pending.catch(error => { task.failure = { error }; });
    tasks.push(task);
  };

  const wait = async () => {
    while (tasks.length) {
      const batch = tasks;
      tasks = [];
      const pending = batch.map(task => task.pending);
      try {
        await Promise.all(pending);
      } catch (error) {
        if (!isConfigConnectionReset(error)) throw error;
        const settled = Promise.allSettled(pending);
        const drained = await waitForWrites(settled, CONFIG_DRAIN_TIMEOUT_MS);
        if (!drained) {
          console.warn(`[DshBootstrap] Retaining pending configuration writes during retry (reason=${reason})`);
        }
        for (const { failure } of batch) {
          if (failure && !isConfigConnectionReset(failure.error)) throw failure.error;
        }
        if (!await retry(drained ? undefined : settled) || !getActiveClient()) {
          const cause = getActiveClient() ? 'retry budget exhausted' : 'host or configuration no longer current';
          console.warn(`[DshBootstrap] Config retry stopped, ${cause} (reason=${reason} retries=${attempts})`);
          throw error;
        }
        // Recheck after health. A slow sibling may have finished or reset
        // in the meantime. Never submit an outstanding write a second time.
        const failed: ConfigWrite[] = [];
        for (const task of batch) {
          if (task.failure) {
            if (!isConfigConnectionReset(task.failure.error)) throw task.failure.error;
            failed.push(task.write);
          } else if (!drained) {
            tasks.push(task);
          }
        }
        attempts += 1;
        const phase = initial ? 'initial' : 'runtime';
        console.warn(`[DshBootstrap] Retrying ${phase} configuration after a connection reset (reason=${reason} retry=${attempts} writes=${failed.length})`);
        failed.forEach(add);
      }
    }
  };

  return { add, wait, get retries() { return attempts; } };
}
