import { createHash, randomUUID } from 'node:crypto';

import { HistoryKind } from '../../shared/remote/automationHistory';
import type { RemoteOwner } from '../../shared/remote/constants';
import { publishedFollowUp } from './automationFollowUp';
import { HistoryContentReader, type HistoryContext, historyScope as scopeOf, type Origin } from './automationHistoryContent';
import { historyTable, installHistoryLedger } from './automationHistoryLedger';
import { sameOwner } from './canonical';
import { connectionRetryAfterMs } from './remoteConnectionRecovery';
import type { RemoteStore } from './remoteStore';

interface GrantRow {
  id: string;
  generation: number;
  since: number | null;
  anonymous: number;
}

interface Entry {
  id: string;
  grant_id: string;
  local_id: string;
  session_id: string | null;
  revision: number;
  deleted: number;
  accepted: number;
  digest: string | null;
  generation: number;
  selector: string;
  kind: HistoryKind;
  since: number | null;
  ref: string;
  anonymous: number;
}

interface Receipt {
  id: string;
  revision: string;
  digest: string;
  verified?: boolean;
  missing?: boolean;
}

const AUTO_RECONCILE_INTERVAL_MS = 30_000;
const MAX_AUTO_CATCHUP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AUTO_CATCHUP_ITEMS = 100;

const digest = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');
const newId = () => randomUUID().replaceAll('-', '');
const pause = () => new Promise<void>(resolve => setImmediate(resolve));

function isAutoEligible(origin: Origin): boolean {
  return !origin.blocked && !origin.anonymous && !(origin.kind === HistoryKind.Im && origin.group);
}

export class AutomationHistory {
  private busy = false;
  private next = 0;
  private initialized = false;
  private attempts = 0;
  private lastReconcileAt = 0;
  private lastReconcileKey = '';
  private get db() { return this.store.db; }

  constructor(
    private readonly store: RemoteStore,
    private readonly context: () => HistoryContext | null,
    private readonly post: (body: unknown) => Promise<{ receipts: Receipt[] }>,
    private readonly resolve?: (body: unknown) => Promise<{ sessionId: string | null }>,
  ) {}

  async followUp(runId: string, owner: RemoteOwner, submit: boolean) {
    const ctx = this.context();
    if (!ctx?.followUp || !this.resolve || !sameOwner(ctx.owner, owner) || !historyTable(this.db, 'automation_objects')) return null;
    const find = () => this.db.prepare(`SELECT o.id,o.revision,o.accepted,o.digest FROM automation_objects o
      JOIN automation_grants g ON g.id=o.grant_id AND g.generation=o.generation
      WHERE o.local_id=? AND g.scope=? AND g.kind=? AND o.deleted=0`).get(runId, scopeOf(ctx), HistoryKind.Scheduled) as
      Pick<Entry, 'id' | 'revision' | 'accepted' | 'digest'> | undefined;
    const row = find();
    if (!row || (!row.accepted && !row.digest)) return null;
    // A lost upload receipt might mean the phone already sees this result.
    if (!row.accepted || !ctx.connection || !ctx.writable) throw new Error('Scheduled history is synchronizing');
    const key = 'scheduledReservation:' + row.id;
    let proposed = this.store.get<string>(key);
    if (submit && !proposed) {
      proposed = randomUUID();
      this.store.put(key, proposed);
    }
    const result = await this.resolve({
      deviceId: ctx.deviceId,
      connectionGeneration: ctx.connection,
      id: row.id,
      revision: String(row.revision),
      ...(submit ? { sessionId: proposed } : {}),
    });
    const current = find();
    if (!this.current(ctx) || current?.id !== row.id || current.revision !== row.revision
      || !result || (submit && !result.sessionId)) throw new Error('Scheduled history changed');
    if (!result.sessionId) return null;
    return { sessionId: result.sessionId, mine: result.sessionId === proposed };
  }

  private initialize() {
    if (!this.initialized) {
      installHistoryLedger(this.db);
      this.initialized = true;
    }
  }

  private current(ctx: HistoryContext, write = true): boolean {
    const live = this.context();
    return !!live && (!write || live.writable) && live.epoch === ctx.epoch && live.connection === ctx.connection
      && scopeOf(ctx) === scopeOf(live);
  }

  disable(owner: RemoteOwner) {
    this.lastReconcileAt = 0;
    this.lastReconcileKey = '';
    const hasGrants = historyTable(this.db, 'automation_grants');
    const hasAuto = historyTable(this.db, 'automation_auto_sync');
    if (!hasGrants && !hasAuto) return;
    this.db.transaction(() => {
      if (hasGrants) {
        this.db.prepare(`UPDATE automation_grants SET since=NULL,generation=generation+1
          WHERE json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=? AND since IS NOT NULL`)
          .run(owner.userId, owner.scopeKey);
      }
      if (historyTable(this.db, 'automation_auto_catchup')) {
        this.db.prepare(`DELETE FROM automation_auto_catchup
          WHERE json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=?`).run(owner.userId, owner.scopeKey);
      }
      if (hasAuto) {
        this.db.prepare(`DELETE FROM automation_auto_sync
          WHERE json_extract(scope,'$[0]')=? AND json_extract(scope,'$[1]')=?`)
          .run(owner.userId, owner.scopeKey);
      }
    })();
  }

  /**
   * Automatically enrolls verified scheduled tasks and IM direct chats for the active scope,
   * starting strictly from the moment cloud sync became active (never backfilling older history).
   * Newly discovered sources created while sync is already active catch up post-enable items
   * (capped to 7 days) so a brand-new task's first run or IM chat's first turn is not dropped.
   */
  private ensureAutoGrants(ctx: HistoryContext): void {
    const scope = scopeOf(ctx);
    const now = Date.now();
    const reconcileKey = `${ctx.epoch}:${scope}`;
    if (this.lastReconcileKey === reconcileKey && now - this.lastReconcileAt < AUTO_RECONCILE_INTERVAL_MS) return;
    this.lastReconcileKey = reconcileKey;
    this.lastReconcileAt = now;

    const reader = new HistoryContentReader(this.store, ctx);
    const eligible = reader.sources().filter(isAutoEligible);
    const existingAuto = this.db.prepare('SELECT since FROM automation_auto_sync WHERE scope=?')
      .get(scope) as { since: number } | undefined;
    const isInitial = !existingAuto;
    const autoSince = existingAuto?.since ?? now;

    const schedule = this.db.prepare(`INSERT OR REPLACE INTO automation_auto_catchup(grant_id,scope,generation,from_ms,through_ms)
      VALUES(?,?,?,?,?)`);
    const catchupFrom = Math.max(autoSince + 1, now - MAX_AUTO_CATCHUP_MS);
    this.db.transaction(() => {
      if (isInitial) {
        this.db.prepare('INSERT OR REPLACE INTO automation_auto_sync(scope,since) VALUES(?,?)').run(scope, autoSince);
      }
      const findGrant = this.db.prepare(
        'SELECT id,generation,since,anonymous FROM automation_grants WHERE scope=? AND selector=?',
      );
      const insertGrant = this.db.prepare(
        'INSERT INTO automation_grants(id,scope,selector,kind,ref,anonymous,since) VALUES(?,?,?,?,?,0,?)',
      );
      const reactivateGrant = this.db.prepare(
        'UPDATE automation_grants SET since=? WHERE id=? AND since IS NULL AND anonymous=0',
      );
      const retireSupersededScheduled = this.db.prepare(
        `UPDATE automation_grants SET since=NULL
         WHERE scope=? AND kind='${HistoryKind.Scheduled}' AND ref=? AND selector<>? AND since IS NOT NULL`,
      );
      // A sealed digest may already have committed remotely despite a lost response.
      // Only never-sent objects can safely move to a replacement grant under a new ID.
      const dropSupersededPending = this.db.prepare(
        `DELETE FROM automation_objects
         WHERE accepted=0 AND deleted=0 AND digest IS NULL AND grant_id IN (
           SELECT id FROM automation_grants
           WHERE scope=? AND kind='${HistoryKind.Scheduled}' AND ref=? AND selector<>?
         )`,
      );
      for (const origin of eligible) {
        const existing = findGrant.get(scope, origin.key) as GrantRow | undefined;
        if (!existing) {
          const id = newId();
          insertGrant.run(id, scope, origin.key, origin.kind, origin.ref, autoSince);
          if (origin.kind === HistoryKind.Scheduled) {
            retireSupersededScheduled.run(scope, origin.ref, origin.key);
            dropSupersededPending.run(scope, origin.ref, origin.key);
          }
          if (!isInitial && catchupFrom <= now) schedule.run(id, scope, 1, catchupFrom, now);
        } else if (existing.since === null && existing.anonymous === 0) {
          reactivateGrant.run(autoSince, existing.id);
          if (origin.kind === HistoryKind.Scheduled) {
            retireSupersededScheduled.run(scope, origin.ref, origin.key);
            dropSupersededPending.run(scope, origin.ref, origin.key);
          }
          if (!isInitial && catchupFrom <= now) schedule.run(existing.id, scope, existing.generation, catchupFrom, now);
        }
      }
    })();

  }

  /** Continue the original authorization window. New runs are covered by the ledger triggers. */
  private catchUp(ctx: HistoryContext): void {
    const scope = scopeOf(ctx);
    const reader = new HistoryContentReader(this.store, ctx);
    const alreadyTracked = this.db.prepare(
      `SELECT 1 FROM automation_objects o
       JOIN automation_grants g ON g.id=o.grant_id
       WHERE g.scope=? AND g.kind=? AND o.local_id=? LIMIT 1`,
    );
    const enqueue = this.db.prepare(
      `INSERT OR IGNORE INTO automation_objects(id,grant_id,local_id,session_id,answer_id,generation,priority)
       VALUES(?,?,?,?,?,?,1)`,
    );
    let selected: { grant_id: string; generation: number } | undefined;
    const postpone = (task: NonNullable<typeof selected>) => this.db.prepare(
      'UPDATE automation_auto_catchup SET retry_at=? WHERE scope=? AND grant_id=? AND generation=?',
    ).run(Date.now() + 60000, scope, task.grant_id, task.generation);
    const advance = this.db.transaction(() => {
      const task = this.db.prepare(`SELECT c.*,g.ref,g.selector,g.since,a.since AS enabled
        FROM automation_auto_catchup c LEFT JOIN automation_grants g ON g.id=c.grant_id AND g.scope=c.scope
          AND g.generation=c.generation AND g.anonymous=0
        LEFT JOIN automation_auto_sync a ON a.scope=c.scope
        WHERE c.scope=? AND c.retry_at<=? ORDER BY c.retry_at,c.rowid LIMIT 1`).get(scope, Date.now()) as {
          grant_id: string; generation: number; ref: string; selector: string; since: number | null; enabled: number | null;
          from_ms: number; through_ms: number; before_at: number | string | null; before_id: string | null;
        } | undefined;
      if (!task) return;
      const finish = () => this.db.prepare('DELETE FROM automation_auto_catchup WHERE grant_id=?').run(task.grant_id);
      if (task.since === null || task.enabled === null || task.from_ms <= Math.max(task.enabled, task.since)
        || task.through_ms < task.from_ms || task.through_ms - task.from_ms > MAX_AUTO_CATCHUP_MS) {
        finish();
        return;
      }
      selected = task;
      const origin = reader.sources(task.ref).find(item => item.key === task.selector && isAutoEligible(item));
      if (!origin) {
        postpone(task);
        return;
      }
      const before = task.before_at !== null && task.before_id ? { at: task.before_at, id: task.before_id } : undefined;
      const rows = reader.candidates(origin, task.from_ms, task.through_ms, MAX_AUTO_CATCHUP_ITEMS + 1, before);
      const started = performance.now();
      let processed = 0;
      for (const entry of rows) {
        if (processed >= MAX_AUTO_CATCHUP_ITEMS || (processed && performance.now() - started >= 8)) break;
        processed++;
        if (alreadyTracked.get(scope, origin.kind, entry.id)) continue;
        const record = reader.read(origin, entry.id);
        if (record) enqueue.run(newId(), task.grant_id, entry.id, record.session, record.answerId ?? null, task.generation);
      }
      if (processed === rows.length) finish();
      else {
        const last = rows[processed - 1];
        // Rotate a long source behind the other pending sources, even within one millisecond.
        this.db.prepare(`INSERT OR REPLACE INTO automation_auto_catchup
          (grant_id,scope,generation,from_ms,through_ms,before_at,before_id,retry_at) VALUES(?,?,?,?,?,?,?,?)`)
          .run(task.grant_id, scope, task.generation, task.from_ms, task.through_ms, last.at, last.id, Date.now());
      }
    });
    try {
      advance();
    } catch (error) {
      // A single inaccessible session (e.g. pending deletion) rolls back this page only.
      // Preserve its cursor and let fences, tombstones and other sources progress.
      if (!selected || String((error as { code?: unknown } | null)?.code).startsWith('SQLITE_')) throw error;
      postpone(selected);
    }
  }

  wake(): void {
    if (this.busy || Date.now() < this.next) return;
    this.busy = true;
    this.next = Date.now() + 2500;
    void pause().then(() => this.publish()).then(() => { this.attempts = 0; }, (error: { retryAfterMs?: number }) => {
      this.next = Date.now() + Math.max(connectionRetryAfterMs(error || {}), Math.min(300000, 2000 * 2 ** Math.min(8, ++this.attempts)));
    }).finally(() => { this.busy = false; });
  }

  async publish(): Promise<void> {
    const ctx = this.context();
    if (!ctx?.connection) return;
    if (!ctx.writable && !historyTable(this.db, 'automation_grants')) return;
    this.initialize();
    if (ctx.writable) {
      this.ensureAutoGrants(ctx);
      this.catchUp(ctx);
    }
    const scope = scopeOf(ctx);
    const envelope = {
      owner: { userId: ctx.owner.userId, scopeKey: ctx.owner.scopeKey },
      deviceId: ctx.deviceId,
      connectionGeneration: ctx.connection,
    };
    const fence = this.db.prepare('SELECT id,generation FROM automation_grants WHERE scope=? AND fenced<generation LIMIT 1')
      .get(scope) as Pick<GrantRow, 'id' | 'generation'> | undefined;
    if (fence) {
      const reply = await this.post({ ...envelope, items: [{ sourceId: fence.id, generation: String(fence.generation), fence: true }] });
      if (this.current(ctx, false) && reply.receipts?.[0]?.id === fence.id && reply.receipts[0].revision === String(fence.generation)) {
        this.db.prepare('UPDATE automation_grants SET fenced=? WHERE id=? AND generation=?').run(fence.generation, fence.id, fence.generation);
      }
      return;
    }
    const rows = this.db.prepare(`SELECT o.*,g.selector,g.ref,g.anonymous,g.kind,g.since FROM automation_objects o
      JOIN automation_grants g ON g.id=o.grant_id WHERE g.scope=? AND o.verified=0 AND o.retry_at<=?
      AND (o.deleted=1 OR (o.generation=g.generation AND ?=1))
      ORDER BY o.deleted DESC,o.accepted,o.priority DESC,o.rowid DESC LIMIT 6`)
      .all(scope, Date.now(), Number(ctx.writable)) as Entry[];
    const reader = new HistoryContentReader(this.store, ctx);
    const started = performance.now();
    const items = [];
    for (const row of rows) {
      if (items.length && performance.now() - started > 8) break;
      const base = { id: row.id, sourceId: row.grant_id, generation: String(row.generation), revision: String(row.revision) };
      if (row.deleted) {
        items.push({ ...base, deleted: true, digest: digest(''), verify: !!row.accepted });
        continue;
      }
      try {
        const sources = reader.sources(row.ref);
        let origin = sources.find(item => item.key === row.selector);
        let replacementSince: number | undefined;
        if (!origin && row.kind === HistoryKind.Scheduled && row.digest && row.since === null && !row.anonymous) {
          // A delivery-setting edit changes the selector. Keep the original publication identity
          // only while the current grant still covers this exact run in the same scope.
          origin = sources.find(item => item.kind === HistoryKind.Scheduled && isAutoEligible(item));
          replacementSince = origin && this.db.prepare(`SELECT since FROM automation_grants
            WHERE scope=? AND selector=? AND anonymous=0 AND since IS NOT NULL`).pluck().get(scope, origin.key) as number | undefined;
          if (replacementSince === undefined) throw new Error('Source changed');
        }
        if (origin && origin.kind === HistoryKind.Im && origin.group) {
          this.db.prepare('UPDATE automation_grants SET since=NULL WHERE id=?').run(row.grant_id);
          if (!row.accepted) {
            this.db.prepare('DELETE FROM automation_objects WHERE id=?').run(row.id);
          } else {
            this.db.prepare('UPDATE automation_objects SET retry_at=? WHERE id=?').run(Date.now() + MAX_AUTO_CATCHUP_MS, row.id);
          }
          continue;
        }
        const record = origin && Number(origin.anonymous) === row.anonymous && reader.read(origin, row.local_id);
        if (!record || record.session !== row.session_id
          || replacementSince !== undefined && !(Date.parse(record.content.occurredAt) > replacementSince))
          throw new Error('Source changed');
        // A rename after acceptance cannot change the digest of the bytes the server received.
        if (row.accepted && row.digest) {
          items.push({ ...base, digest: row.digest, verify: true });
          continue;
        }
        const body = JSON.stringify(record.content);
        const hash = digest(body);
        if (row.digest && row.digest !== hash) throw new Error('History content changed');
        if (Buffer.byteLength(body) > 64000) throw new Error('History too large');
        if (items.length && Buffer.byteLength(JSON.stringify(items)) + Buffer.byteLength(body) > 145000) break;
        this.db.prepare('UPDATE automation_objects SET digest=?,answer_id=? WHERE id=?').run(hash, record.answerId ?? null, row.id);
        const followUpSessionId = ctx.followUp && origin?.kind === HistoryKind.Scheduled
          ? publishedFollowUp(this.store, ctx.owner, row.local_id, ctx.targetId) : undefined;
        items.push({ ...base, digest: hash, body, ...(followUpSessionId ? { followUpSessionId } : {}) });
      } catch {
        this.db.prepare('UPDATE automation_objects SET retry_at=? WHERE id=?').run(Date.now() + 60000, row.id);
      }
    }
    if (!items.length || !this.current(ctx, false)) return;
    let reply;
    try {
      reply = await this.post({ ...envelope, items });
    } catch (error) {
      const code = (error as { httpStatus?: number })?.httpStatus;
      if (code && [400, 403, 409, 413, 422].includes(code) && this.current(ctx, false)) {
        // Stagger retry times so one rejected object cannot starve unrelated tasks.
        const postpone = this.db.prepare('UPDATE automation_objects SET retry_at=? WHERE id=? AND revision=?');
        items.forEach((item, index) => postpone.run(Date.now() + 60000 * (index + 1), item.id, item.revision));
        return;
      }
      throw error;
    }
    if (!this.current(ctx, false)) return;
    const receipts = Array.isArray(reply?.receipts) ? reply.receipts : [];
    const postpone = this.db.prepare('UPDATE automation_objects SET retry_at=? WHERE id=? AND revision=? AND verified=0');
    const update = this.db.prepare(`UPDATE automation_objects SET accepted=?,verified=?,retry_at=0
      WHERE id=? AND revision=? AND (deleted=1 OR EXISTS(SELECT 1 FROM automation_grants g
        WHERE g.id=grant_id AND g.generation=automation_objects.generation AND g.scope=?))`);
    for (const sent of items) {
      const matches = receipts.filter((item: Receipt) => item?.id === sent.id);
      const receipt = matches[0];
      // A partial or ambiguous reply cannot prove this object. Keep its ID and free the bounded page for other runs.
      if (matches.length !== 1 || receipt.revision !== sent.revision || receipt.digest !== sent.digest
        || (receipt.verified === true && receipt.missing === true)
        || ('verify' in sent && sent.verify) !== (receipt.verified === true || receipt.missing === true)) {
        postpone.run(Date.now() + 60_000, sent.id, sent.revision);
        continue;
      }
      update.run(Number(receipt.missing !== true), Number(receipt.verified === true), sent.id, sent.revision, scope);
    }
  }
}
