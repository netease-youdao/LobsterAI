import { randomUUID } from 'node:crypto';

import { ScheduleAccess, type ScheduleAccessChange, type ScheduleAccessPanel, ScheduleOperation as Op } from '../../shared/remote/desktopSchedules';
import type { LobsterScheduler } from '../scheduledTask/lobsterScheduler';
import { HistoryContentReader, type HistoryContext } from './automationHistoryContent';
import { serverPayloadHash } from './canonical';
import type { IdentityCipher } from './installationIdentity';
import { type RemoteAgentSettingsConnection as Connection, settingsIdentity } from './remoteAgentSettingsAccess';
import {
  check, Failure, RemoteScheduleTasks, type ScheduleContext, ScheduleError,
  type ScheduleRequest, type TaskDependencies, timeZone,
} from './remoteScheduleTasks';
import type { RemoteStore } from './remoteStore';

export interface ScheduleDependencies {
  cipher: IdentityCipher;
  scheduler(): LobsterScheduler | null;
  defaultCwd(agentId: string): string;
}
interface Dependencies extends TaskDependencies, ScheduleDependencies {
  store: RemoteStore;
  desktopName(): string;
  historyReadable(): boolean;
  connection(): Connection | null;
  history(connection: Connection): HistoryContext | null;
  request(path: string, method: string, body?: unknown): Promise<unknown>;
}

interface Binding {
  bindingId: string; mobileDeviceId: string; bindingVersion: string; accountEpoch: string; mode: ScheduleAccess;
}
interface Candidate extends Binding {
  displayName: string; grantId: string; grantVersion: string; canManage: boolean;
}
interface AccessState {
  identity: string; epoch: string; grants: Candidate[]; revoking: Candidate[];
}
interface Claim extends Binding {
  operationId: string; request: ScheduleRequest; claimId: string; claimToken: string;
  requestHash: string; leaseUntil: string; expiresAt: string;
}
interface Permit { permitId: string; permitToken: string; startBefore: string; serverTime: string }
const Status = { Read: 'succeeded', Applied: 'applied', Rejected: 'rejected' } as const;
interface Receipt {
  requestHash: string; receiptId: string; claimId?: string; claimToken?: string; permitId?: string; permitToken?: string;
  neverStarted?: boolean; status: typeof Status[keyof typeof Status]; result?: object; error?: { code: number; reason: string };
}
const read = new Set<Op>([Op.List, Op.Get, Op.Runs, Op.Preview]);
const validId = (id: string) => typeof id === 'string' && /^[a-z0-9_-]{1,64}$/iu.test(id);
const devicePath = (c: Connection) => `/devices/${encodeURIComponent(c.deviceId)}/desktop-schedules`;
const operationPath = (id: string) => `/desktop-schedule-operations/${encodeURIComponent(id)}`;
const matches = (left: Binding, right: Binding) => left.bindingId === right.bindingId
  && left.bindingVersion === right.bindingVersion && left.accountEpoch === right.accountEpoch
  && left.mobileDeviceId === right.mobileDeviceId && left.mode === right.mode;
const rejected = (error: unknown) => {
  const [code, reason] = error instanceof ScheduleError ? error.failure : Failure.Invalid;
  return { status: Status.Rejected, error: { code, reason } };
};

/** Local authority is independent of a same-account connection or a service-side grant. */
export class RemoteScheduleProtocol {
  private readonly tasks: RemoteScheduleTasks;
  private get db() { return this.deps.store.db; }
  private state: AccessState | null = null;
  private presence = '';
  private scheduler: LobsterScheduler | null = null;
  private candidates = new Map<string, Candidate>();
  private blocked = false;
  private busy = false;
  private accessBusy = false;
  private queued = false;
  private recoveryAt = 0;
  private recoveryAfter = 0;
  private retryAt = 0;
  private notifyAt = 0;
  private notifyTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: Dependencies) {
    this.tasks = new RemoteScheduleTasks(deps);
  }

  private seal(value: object): Buffer {
    check(this.deps.cipher.isEncryptionAvailable(), Failure.Auth);
    return this.deps.cipher.encryptString(JSON.stringify(value));
  }
  private open<T>(bytes: Buffer): T {
    return JSON.parse(this.deps.cipher.decryptString(bytes));
  }
  private save(state: AccessState): void {
    this.blocked = true;
    this.db.prepare('INSERT OR REPLACE INTO remote_schedule_access(id,data) VALUES(1,?)').run(this.seal(state));
    this.state = state;
    this.blocked = false;
  }
  private loadAccess(): AccessState | null {
    const row = this.db.prepare('SELECT data FROM remote_schedule_access WHERE id=1').get() as { data: Buffer } | undefined;
    return row ? this.open<AccessState>(row.data) : null;
  }

  private initialize(c: Connection, scheduler: LobsterScheduler): void {
    if (!this.state) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS remote_schedule_access(id INTEGER PRIMARY KEY, data BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS remote_schedule_receipts(
          identity TEXT NOT NULL, operation_id TEXT NOT NULL, proof BLOB NOT NULL, settled_at INTEGER,
          PRIMARY KEY(identity,operation_id));
        CREATE INDEX IF NOT EXISTS remote_schedule_pending ON remote_schedule_receipts(identity,settled_at);
      `);
      this.state = this.loadAccess();
      if (!this.state) this.save({ identity: settingsIdentity(c), epoch: '1', grants: [], revoking: [] });
    }
    if (this.state!.identity !== settingsIdentity(c)) {
      this.fence();
      check(!this.blocked, Failure.Auth);
      this.save({ ...this.state!, identity: settingsIdentity(c) });
    }
    if (this.scheduler !== scheduler) {
      this.tasks.initialize();
      this.detach();
      this.scheduler = scheduler;
      scheduler.on('statusUpdate', this.changed);
      scheduler.on('runUpdate', this.changed);
      scheduler.on('refresh', this.changed);
      scheduler.on('definitionChanged', this.changed);
    }
  }

  detach(): void {
    this.scheduler?.off('statusUpdate', this.changed);
    this.scheduler?.off('runUpdate', this.changed);
    this.scheduler?.off('refresh', this.changed);
    this.scheduler?.off('definitionChanged', this.changed);
    this.scheduler = null;
    this.presence = '';
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.notifyTimer = undefined;
  }

  fence(): void {
    this.detach();
    this.candidates.clear();
    try {
      // A route change or local disable can precede both the first connection and DSH readiness.
      if (!this.state && this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_schedule_access'").get()) {
        this.state = this.loadAccess();
      }
      if (!this.state?.identity) return;
      this.save({ identity: '', epoch: String(BigInt(this.state.epoch) + 1n), grants: [], revoking: [] });
    } catch { this.blocked = true; }
  }

  private readonly changed = (): void => {
    if (!this.presence || this.notifyTimer || !this.state?.grants.length) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      const c = this.deps.connection();
      if (!c?.active || !this.presence || this.blocked || settingsIdentity(c) !== this.state?.identity) return;
      this.notifyAt = Date.now() + 2000;
      void this.post(c, '/changed', { connectionGeneration: c.connectionGeneration }).catch((): void => undefined);
    }, Math.max(100, this.notifyAt - Date.now()));
  };

  private post(c: Connection, path: string, body: unknown) {
    return this.deps.request(devicePath(c) + path, 'POST', body);
  }

  private current(c: Connection, active = true): void {
    const live = this.deps.connection();
    check(live && !this.blocked && this.state?.identity === settingsIdentity(c) && settingsIdentity(live) === settingsIdentity(c)
      && (!active || live.active && live.connectionGeneration === c.connectionGeneration && c.connectionGeneration), Failure.Auth);
  }

  private context(c: Connection, binding: Binding): ScheduleContext {
    this.current(c);
    const history = this.deps.history(c);
    const scheduler = this.scheduler;
    check(history && scheduler?.isRunning() && this.deps.scheduler() === scheduler && this.presence
      && binding.accountEpoch === this.state!.epoch && this.state!.grants.some(g => matches(g, binding))
      && binding.mode !== ScheduleAccess.Off, Failure.Auth);
    const reader = new HistoryContentReader(this.deps.store, history);
    return { ...history, scheduler, historyReadable: this.deps.historyReadable(), identity: this.state!.identity, mode: binding.mode,
      mobileDeviceId: binding.mobileDeviceId, bindingId: binding.bindingId, bindingVersion: binding.bindingVersion,
      accountEpoch: binding.accountEpoch, permitsTask: (task, agent) => reader.allowsSchedule(task, agent) };
  }

  private async publish(c: Connection, phone: Candidate, mode: ScheduleAccess) {
    this.current(c);
    const value = await this.post(c, '/access', {
      requestId: randomUUID(), mobileDeviceId: phone.mobileDeviceId, grantId: phone.grantId,
      grantVersion: phone.grantVersion, mode, accountEpoch: this.state!.epoch,
      expectedBindingVersion: phone.bindingVersion, connectionGeneration: c.connectionGeneration,
    }) as Binding;
    this.current(c);
    check(value.mode === mode && value.accountEpoch === this.state!.epoch
      && typeof value.bindingVersion === 'string' && (mode === ScheduleAccess.Off || validId(value.bindingId)), Failure.Auth);
    const other = (entry: Candidate) => entry.mobileDeviceId !== phone.mobileDeviceId;
    const grants = this.state!.grants.filter(other);
    if (mode !== ScheduleAccess.Off) grants.push({ ...phone, bindingId: value.bindingId, mode,
      bindingVersion: value.bindingVersion, accountEpoch: value.accountEpoch });
    this.save({ ...this.state!, grants, revoking: this.state!.revoking.filter(other) });
  }

  private async discover(c: Connection): Promise<Candidate[]> {
    const items: Candidate[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await this.deps.request(devicePath(c) + '/access' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), 'GET') as { items: Candidate[]; nextCursor: string | null };
      this.current(c);
      check(Array.isArray(page.items) && ++pages <= 25, Failure.Auth);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  async access(input?: ScheduleAccessChange): Promise<ScheduleAccessPanel | null> {
    const c = this.deps.connection();
    if (!c || !this.state || this.blocked || settingsIdentity(c) !== this.state.identity) return null;
    check(!this.accessBusy, Failure.Busy);
    this.accessBusy = true;
    try {
      if (input) {
        const phone = this.candidates.get(input.token);
        check(phone && Object.values(ScheduleAccess).includes(input.mode)
          && (input.mode !== ScheduleAccess.Manage || phone.canManage), Failure.Auth);
        this.candidates.clear();
        const other = (item: Candidate) => item.mobileDeviceId !== phone.mobileDeviceId;
        this.save({ ...this.state, grants: this.state.grants.filter(other), revoking: [
          ...this.state.revoking.filter(other), ...(phone.mode === ScheduleAccess.Off ? [] : [phone]),
        ] });
        if (c.active) await this.publish(c, phone, input.mode);
        else check(input.mode === ScheduleAccess.Off, Failure.Auth);
      }
      const online = c.active && !!this.presence;
      const rows = online ? await this.discover(c) : [...this.state.grants, ...this.state.revoking];
      this.current(c, online);
      this.candidates.clear();
      const items = rows.map(phone => {
        const token = randomUUID();
        this.candidates.set(token, phone);
        const schedules = this.scheduler ? this.db.prepare(`SELECT t.id FROM remote_schedule_authors a
          JOIN remote_schedule_ids s ON a.schedule_id=s.schedule_id AND s.identity=a.identity
          JOIN lobster_scheduled_tasks t ON t.id=s.task_id WHERE a.identity=? AND a.mobile_id=? ORDER BY t.created_at DESC LIMIT 50`)
          .all(settingsIdentity(c), phone.mobileDeviceId) as { id: string }[] : [];
        const confirmed = this.state!.grants.some(g => matches(g, phone));
        return { token, displayName: phone.displayName, mobileDeviceId: phone.mobileDeviceId,
          canManage: phone.canManage, mode: confirmed ? phone.mode : ScheduleAccess.Off,
          pending: phone.mode !== ScheduleAccess.Off && !confirmed,
          schedules: schedules.flatMap(row => {
            const task = this.scheduler?.getTask(row.id);
            return task ? [task.name] : [];
          }) };
      });
      return { online, account: c.owner.userId + ' / ' + c.owner.scopeKey, desktop: this.deps.desktopName(), items };
    } finally { this.accessBusy = false; }
  }

  async toolList(commandId: string, runId: string, assertSource: () => void): Promise<object[]> {
    const c = this.deps.connection();
    check(c?.active, Failure.Auth);
    const binding = await this.post(c, '/tool-access', { commandId, runId, connectionGeneration: c.connectionGeneration }) as Binding;
    assertSource();
    const ctx = this.context(c, binding);
    const page = this.tasks.read(ctx, { type: Op.List, limit: 20 } as ScheduleRequest) as { items: Record<string, unknown>[] };
    return page.items.map(({ name, schedule, timeZone, scheduleState, nextRunAt, lastRunAt, lastStatus }) =>
      ({ name, schedule, timeZone, scheduleState, nextRunAt, lastRunAt, lastStatus }));
  }

  private record(c: Connection, id: string, receipt: Receipt, initial = false): void {
    const identity = settingsIdentity(c);
    if (initial) this.db.prepare('INSERT INTO remote_schedule_receipts(identity,operation_id,proof) VALUES(?,?,?)')
      .run(identity, id, this.seal(receipt));
    else check(this.db.prepare('UPDATE remote_schedule_receipts SET proof=? WHERE identity=? AND operation_id=? AND settled_at IS NULL')
      .run(this.seal(receipt), identity, id).changes === 1, Failure.Activity);
  }

  private async send(c: Connection, id: string, receipt: Receipt, settle = false): Promise<void> {
    this.current(c);
    const response = await this.deps.request(operationPath(id) + (settle ? '/settle' : '/result'), 'POST',
      { connectionGeneration: c.connectionGeneration, ...receipt }) as { operationId: string; status: string };
    check(response.operationId === id && (response.status === receipt.status
      || settle && receipt.neverStarted && response.status === 'expired'), Failure.Activity);
    if (receipt.status !== Status.Read) {
      this.db.prepare('UPDATE remote_schedule_receipts SET settled_at=? WHERE identity=? AND operation_id=?')
        .run(Date.now(), settingsIdentity(c), id);
    }
  }

  private async recover(c: Connection): Promise<void> {
    const rows = this.db.prepare(`SELECT rowid AS cursor,operation_id AS id,proof FROM remote_schedule_receipts
      WHERE identity=? AND settled_at IS NULL AND rowid>? ORDER BY rowid LIMIT 12`)
      .all(settingsIdentity(c), this.recoveryAfter) as { cursor: number; id: string; proof: Buffer }[];
    this.recoveryAfter = rows.length === 12 ? rows[11].cursor : 0;
    if (this.recoveryAfter) this.recoveryAt = Date.now() + 5000;
    for (const row of rows) {
      try { await this.send(c, row.id, this.open<Receipt>(row.proof), true); }
      catch { /* Only re-send evidence, never execute an old command. */ }
    }
    this.db.prepare('DELETE FROM remote_schedule_receipts WHERE settled_at < ?').run(Date.now() - 31 * 86400000);
  }

  private async handle(c: Connection, claim: Claim, deadline: number): Promise<void> {
    const { operationId: id, request, requestHash, claimId, claimToken } = claim;
    const proof = { requestHash, claimId, claimToken };
    const receiptId = randomUUID();
    check(validId(id) && validId(claimId) && claimToken && request?.operationId === id);
    const existing = this.db.prepare('SELECT proof,settled_at FROM remote_schedule_receipts WHERE identity=? AND operation_id=?')
      .get(settingsIdentity(c), id) as { proof: Buffer; settled_at: number | null } | undefined;
    if (existing) {
      const recorded = this.open<Receipt>(existing.proof);
      check(recorded.requestHash === requestHash, Failure.Activity);
      if (existing.settled_at !== null) return;
      if (recorded.neverStarted && recorded.claimId !== claimId) {
        // A newer claim invalidates the old token. Refuse to execute any previously attempted
        // operation, but keep the current proof so expiry can still be acknowledged after a crash.
        const refusal = { ...proof, receiptId, ...rejected(new ScheduleError(Failure.Stale)) };
        this.record(c, id, { ...refusal, neverStarted: true });
        return this.send(c, id, refusal);
      }
      return this.send(c, id, recorded, true);
    }
    const resolve = () => {
      check(claim.bindingId === request.bindingId && claim.bindingVersion === request.bindingVersion
        && claim.accountEpoch === request.accountEpoch && request.schemaVersion === 1 && serverPayloadHash(request) === requestHash);
      const ctx = this.context(c, claim);
      check(ctx.mode === ScheduleAccess.Manage || read.has(request.type) && request.type !== Op.Preview, Failure.Auth);
      return ctx;
    };
    let response: Receipt | undefined;
    try {
      const ctx = resolve();
      check(performance.now() < deadline, Failure.Stale);
      if (read.has(request.type)) {
        const result = this.tasks.read(ctx, request);
        check(Buffer.byteLength(JSON.stringify(result)) <= 128 * 1024);
        resolve();
        response = { ...proof, receiptId, status: Status.Read, result };
      } else {
        this.tasks.preflight(ctx, request);
      }
    } catch (error) { response = { ...proof, receiptId, ...rejected(error) }; }
    if (response) return this.send(c, id, response);
    check(performance.now() < deadline, Failure.Stale);

    // The only durable pre-permit state is evidence of non-execution. The application
    // transaction replaces it with an applied receipt, so a restart never replays.
    const unused = { ...proof, receiptId, ...rejected(new ScheduleError(Failure.Stale)), neverStarted: true };
    this.record(c, id, unused, true);
    const start = performance.now();
    const permit = await this.deps.request(operationPath(id) + '/permit', 'POST',
      { ...proof, connectionGeneration: c.connectionGeneration }) as Permit;
    check(validId(permit.permitId) && permit.permitToken);
    const before = start + Math.min(5000, Date.parse(permit.startBefore) - Date.parse(permit.serverTime));
    const permitted = { requestHash, receiptId, permitId: permit.permitId, permitToken: permit.permitToken };
    const denied = { ...permitted, ...rejected(new ScheduleError(Failure.Stale)) };
    this.record(c, id, denied);
    try {
      const scheduler = resolve().scheduler;
      scheduler.commitWithReceipt(() => {
        const ctx = resolve();
        check(performance.now() < before && scheduler === ctx.scheduler, Failure.Stale);
        const result = this.tasks.write(ctx, request);
        check(performance.now() < before, Failure.Stale);
        this.record(c, id, { ...permitted, status: Status.Applied, result });
      });
      scheduler.emit('refresh');
      this.changed();
    } catch (error) {
      // A listener may have failed *after* commit. Never overwrite a committed result.
      const row = this.db.prepare('SELECT proof FROM remote_schedule_receipts WHERE identity=? AND operation_id=?')
        .get(settingsIdentity(c), id) as { proof: Buffer };
      if (this.open<Receipt>(row.proof).status === Status.Rejected) this.record(c, id, { ...permitted, ...rejected(error) });
    }
    const row = this.db.prepare('SELECT proof FROM remote_schedule_receipts WHERE identity=? AND operation_id=?')
      .get(settingsIdentity(c), id) as { proof: Buffer };
    await this.send(c, id, this.open<Receipt>(row.proof));
  }

  private async cycle(c: Connection, scheduler: LobsterScheduler | null, wake: boolean): Promise<void> {
    const ready = !!scheduler?.isRunning();
    if (scheduler && ready) this.initialize(c, scheduler);
    if (!this.state || !ready && !this.presence) return;
    this.current(c);
    const zone = timeZone();
    const generation = JSON.stringify([settingsIdentity(c), c.connectionGeneration, this.state.epoch, zone]);
    const changed = this.presence !== generation;
    if (!ready || changed) {
      this.presence = '';
      const ack = await this.post(c, '/presence', { schemaVersion: 1, timeZone: zone, accountEpoch: this.state.epoch,
        actions: ready ? Object.values(Op) : [], connectionGeneration: c.connectionGeneration }) as { ok: boolean };
      this.current(c);
      check(ack?.ok === true, Failure.Auth);
      if (!ready) return;
      this.presence = generation;
    }
    if (changed || this.state.revoking.length) {
      if (this.accessBusy) { this.presence = ''; return; }
      this.accessBusy = true;
      try {
        const rows = await this.discover(c);
        const grants = this.state.grants.filter(grant => rows.some(candidate => matches(grant, candidate)
          && grant.grantVersion === candidate.grantVersion && grant.grantId === candidate.grantId));
        const revoking = rows.filter(item => item.mode !== ScheduleAccess.Off && !grants.some(g => matches(g, item)));
        this.save({ ...this.state, grants, revoking });
        for (const phone of revoking) await this.publish(c, phone, ScheduleAccess.Off);
      } catch (error) {
        this.presence = '';
        throw error;
      } finally { this.accessBusy = false; }
    }
    if (!wake && !changed && this.recoveryAt > Date.now()) return;
    if (changed || this.recoveryAt <= Date.now()) {
      this.recoveryAt = Date.now() + 60000;
      await this.recover(c);
    }
    if (!this.state.grants.length || !changed && !wake) return;
    this.current(c);
    const start = performance.now();
    const page = await this.post(c, '/operations/claim', {
      connectionGeneration: c.connectionGeneration, claimRequestId: randomUUID(),
    }) as { items: Claim[]; serverTime: string };
    this.current(c);
    check(Array.isArray(page.items) && page.items.length <= 4);
    for (const claim of page.items) {
      const deadline = start + Math.min(10000, Date.parse(claim.leaseUntil) - Date.parse(page.serverTime));
      try { await this.handle(c, claim, deadline); }
      catch { this.recoveryAt = Math.min(this.recoveryAt, Date.now() + 5000); }
    }
    if (page.items.length === 4) this.queued = true;
  }

  tick(wake = false): void {
    if (this.busy) { this.queued ||= wake; return; }
    if (!wake && this.retryAt > Date.now() || this.blocked) return;
    const c = this.deps.connection();
    if (!c?.active || !c.connectionGeneration) return;
    const scheduler = this.deps.scheduler();
    if (!wake && scheduler?.isRunning() && scheduler === this.scheduler && this.presence
      && this.recoveryAt > Date.now() && !this.state?.revoking.length
      && this.presence === JSON.stringify([settingsIdentity(c), c.connectionGeneration, this.state?.epoch, timeZone()])) return;
    this.busy = true;
    void this.cycle(c, scheduler, wake).catch(() => {
      this.retryAt = Date.now() + 5000;
    }).finally(() => {
      this.busy = false;
      if (this.queued) { this.queued = false; this.tick(true); }
    });
  }
}
