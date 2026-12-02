import { randomUUID } from 'node:crypto';

import type { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';

type Change = { operationId: string; nativeId: string; preset: DshPermissionPreset };
const key = (id: string) => 'dshDesiredPreset:' + id;

/** Persist the desired setting separately from the last host-confirmed UI value. */
export class DshSessionPermissionUpdate {
  private readonly pending = new Map<string, Change>();
  private readonly writers = new Map<string, Promise<void>>();

  constructor(private readonly store: () => { remote?: CoworkStore['remote']; runSessionTransaction: CoworkStore['runSessionTransaction'] } | undefined) {}

  get(id: string): Change | null {
    const store = this.store()?.remote;
    return store ? store.get<Change>(key(id)) : this.pending.get(id) ?? null;
  }

  apply(id: string, nativeId: string, preset: DshPermissionPreset,
    send: () => Promise<Record<string, unknown>>, check: () => void, commit: () => void): Promise<void> {
    check();
    const change = { nativeId, preset, operationId: randomUUID() };
    const remote = this.store()?.remote;
    if (remote) remote.put(key(id), change);
    else this.pending.set(id, change);
    const run = async () => {
      check();
      if (this.get(id)?.operationId !== change.operationId) throw new Error(t('dshPermissionPending'));
      const receipt = await send();
      check();
      this.confirm(id, change, receipt, commit);
    };
    const previous = this.writers.get(id);
    const work = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.writers.get(id) === work) this.writers.delete(id);
    });
    this.writers.set(id, work);
    return work;
  }

  confirm(id: string, change: Change, receipt: Record<string, unknown>, commit: () => void): void {
    if (this.get(id)?.operationId !== change.operationId || receipt.preset !== change.preset
      || !(Array.isArray(receipt.appliedSessions) && receipt.appliedSessions.includes(change.nativeId)
        || receipt.configuredForNextActivation === change.nativeId)) throw new Error(t('dshPermissionPending'));
    const store = this.store();
    const remote = store?.remote;
    if (store && remote) {
      store.runSessionTransaction(() => {
        commit();
        remote.remove(key(id));
      });
    } else {
      commit();
      this.pending.delete(id);
    }
  }
}
