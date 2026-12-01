import { RemoteRunStatus } from '../../../shared/remote/constants';
import { payloadHash } from '../../remote/canonical';
import type { RemoteStore } from '../../remote/remoteStore';
import { activeRemoteSyncTargetContext } from '../../remote/remoteSyncTargetStore';

const settled: ReadonlySet<string> = new Set([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted]);
type ModelBinding = { identity: string; nativeId: string };

/** A legacy Cowork history keeps its original pointer until the first DSH turn imports its context. */
export function pendingModelBinding(remote: RemoteStore | undefined, id: string, history: string | null | undefined) {
  const key = `dshPendingModelBinding:${id}`;
  const identity = () => {
    const owner = remote?.owner(id);
    const sync = remote?.sync(id);
    if (!owner || !sync) throw new Error('Original session binding unavailable');
    return payloadHash({ owner, history: history ?? null, sessionId: sync.session_id, deviceId: sync.device_id,
      targetId: activeRemoteSyncTargetContext(remote!, owner)?.targetId ?? null });
  };
  return {
    read(): string | undefined {
      const value = remote?.get<ModelBinding>(key);
      if (!value) return undefined;
      if (value.identity === identity()) return value.nativeId;
      // Keep the retired pointer for its original target. A live command or fence owns it
      // until reconciliation finishes, and must never be sent to a replacement native session.
      const run = remote!.run(id);
      if (remote!.get(`inputFence:${id}`) || (run && !settled.has(run.status))) throw new Error('Original session binding changed');
      remote!.transaction(() => {
        remote!.put(`retiredModelBinding:${id}:${value.identity}`, value);
        remote!.remove(key);
      });
      return undefined;
    },
    prepare() {
      const initial = identity();
      return (nativeId: string) => {
        if (identity() !== initial || remote?.get(key)) throw new Error('Original session binding changed');
        remote!.put(key, { identity: initial, nativeId });
      };
    },
    clear(adoptedNativeId: string) {
      const value = remote?.get<ModelBinding>(key);
      if (!value) return;
      if (value.nativeId !== adoptedNativeId || value.identity !== identity()) throw new Error('Original session binding changed');
      remote!.remove(key);
    },
  };
}
