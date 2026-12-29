import { randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';

import { DeliveryMode, PayloadKind, ScheduleKind, SessionTarget, TaskStatus, WakeMode } from '../../scheduledTask/constants';
import { isInternalScheduledTaskJob } from '../../scheduledTask/internalTask';
import { isFinishedOneShotTask } from '../../scheduledTask/retention';
import type { Schedule, ScheduledTask, ScheduledTaskInput } from '../../scheduledTask/types';
import { AgentId } from '../../shared/agent/constants';
import { HistoryKind } from '../../shared/remote/automationHistory';
import { ScheduleAccess, ScheduleOperation as Op } from '../../shared/remote/desktopSchedules';
import { computeNextRunAtMs, type LobsterScheduler, parseCronExpression } from '../scheduledTask/lobsterScheduler';
import { type HistoryContext, historyScope } from './automationHistoryContent';
import { historyTable } from './automationHistoryLedger';
import { payloadHash, stableJson } from './canonical';
import type { RemoteAgentCatalog } from './remoteAgentCatalog';
import type { RemoteModelCatalog } from './remoteModelCatalog';
import type { RemoteStore } from './remoteStore';

const Action = { Pause: 'pause', Resume: 'resume' } as const;
const Filter = { All: 'all', Enabled: 'enabled', Paused: 'paused', Ended: 'ended' } as const;
const Model = { Inherit: 'inherit', Selected: 'selected' } as const;
export const Failure = {
  Invalid: [47019, 'INVALID_REQUEST'], Unavailable: [47300, 'SCHEDULE_RESOURCE_UNAVAILABLE'],
  Revision: [47301, 'SCHEDULE_REVISION_CHANGED'], Activity: [47302, 'SCHEDULE_ACTIVITY_CHANGED'],
  Busy: [47303, 'SCHEDULE_BUSY'], Stale: [47304, 'SCHEDULE_PREVIEW_STALE'],
  Auth: [47305, 'SCHEDULE_AUTH_REQUIRED'], Agent: [47029, 'AGENT_VERSION_CONFLICT'],
  Model: [47042, 'MODEL_UNAVAILABLE'], Cursor: [47008, 'CURSOR_EXPIRED'],
} as const;
export class ScheduleError extends Error {
  constructor(readonly failure: readonly [number, string]) { super(failure[1]); }
}
export function check(condition: unknown, failure: readonly [number, string] = Failure.Invalid): asserts condition {
  if (!condition) throw new ScheduleError(failure);
}

interface AgentSelection { agentId: string; version: string; defaultWorkspaceId: string }
interface ModelSelection { mode: string; modelRef?: string; expectedVersion?: string }
interface Value {
  name: string; message: string; enabled: boolean; schedule: Schedule;
  agent: AgentSelection; model: ModelSelection;
}
interface Intent {
  type: Op; scheduleId?: string; expectedRevision?: string; expectedActivityRevision?: string;
  value?: Value; patch?: Partial<Pick<Value, 'name' | 'message' | 'schedule' | 'model'>>;
  enabled?: boolean; expectedRunId?: string; confirmDelete?: boolean;
}
export interface ScheduleRequest extends Intent {
  schemaVersion: number; operationId: string; bindingId: string; bindingVersion: string; accountEpoch: string;
  issuedAt: string; expiresAt: string; previewId?: string; intent?: Intent;
  stateFilter?: string; cursor?: string; limit?: number;
}
export interface ScheduleContext extends HistoryContext {
  historyReadable: boolean;
  identity: string; mobileDeviceId: string; mode: ScheduleAccess; bindingId: string;
  bindingVersion: string; accountEpoch: string; scheduler: LobsterScheduler;
  permitsTask(id: string, agentId: string): boolean;
}
export interface TaskDependencies {
  store: Pick<RemoteStore, 'db'>;
  agents: Pick<RemoteAgentCatalog, 'syncedAgent' | 'resolve'>;
  models: Pick<RemoteModelCatalog, 'resolve' | 'resolveRuntime'>;
  defaultCwd(agentId: string): string;
}
type Position = { id: string; at: string };
interface Ticket { scope: string; expires: number; position?: Position }
type Found = NonNullable<ReturnType<RemoteScheduleTasks['lookup']>>;
type Plan = ReturnType<RemoteScheduleTasks['plan']>;
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const instant = (ms: number | null) => ms == null ? null : new Date(ms).toISOString();
const selection = (agent: AgentSelection) => ({
  agentId: agent.agentId, version: agent.version, defaultWorkspaceId: agent.defaultWorkspaceId,
});
const keys = (value: unknown, allowed: string[]) => {
  check(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => allowed.includes(key)));
};
function validateRule(rule: Schedule, fresh = false): void {
  switch (rule.kind) {
    case ScheduleKind.At:
      keys(rule, ['kind', 'at']);
      check(typeof rule.at === 'string' && Number.isFinite(Date.parse(rule.at)) && (!fresh || /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(rule.at)));
      return;
    case ScheduleKind.Every:
      keys(rule, ['kind', 'everyMs', 'anchorMs']);
      check(Number.isSafeInteger(rule.everyMs) && rule.everyMs > 0 && rule.everyMs <= 365 * 86400000
        && rule.everyMs % 60000 === 0 && typeof rule.anchorMs === 'number' && Number.isSafeInteger(rule.anchorMs)
        && rule.anchorMs >= 0 && Number.isFinite(new Date(rule.anchorMs).getTime()));
      return;
    case ScheduleKind.Cron:
      keys(rule, ['kind', 'expr', 'tz']);
      check(typeof rule.expr === 'string' && rule.expr.length <= 256 && rule.expr.trim().split(/\s+/u).length === 5);
      if (rule.tz !== undefined || fresh) {
        check(typeof rule.tz === 'string' && rule.tz.length <= 80);
        new Intl.DateTimeFormat('en', { timeZone: rule.tz });
      }
      parseCronExpression(rule.expr);
      return;
    default: throw new ScheduleError(Failure.Invalid);
  }
}
function personal(task: ScheduledTask, directory?: string): boolean {
  try {
    validateRule(task.schedule);
    const { payload, delivery } = task;
    keys(payload, ['kind', 'message', 'model', 'timeoutSeconds', 'workingDirectory']);
    keys(delivery, ['mode']);
    return payload.kind === PayloadKind.AgentTurn && typeof payload.message === 'string'
      && !!payload.message.trim() && Buffer.byteLength(payload.message) <= 16384 && Array.from(task.name).length <= 100
      && (!payload.workingDirectory || payload.workingDirectory === directory)
      && !task.sessionKey && task.sessionTarget === SessionTarget.Isolated && task.wakeMode === WakeMode.Now
      && delivery.mode === DeliveryMode.None;
  } catch { return false; }
}

export class RemoteScheduleTasks {
  private readonly tickets = new Map<string, Ticket>();
  private get db() { return this.deps.store.db; }

  constructor(private readonly deps: TaskDependencies) {}

  initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_schedule_ids(
        identity TEXT NOT NULL,task_id TEXT NOT NULL,schedule_id TEXT PRIMARY KEY,
        UNIQUE(identity,task_id));
      CREATE TRIGGER IF NOT EXISTS remote_schedule_deleted AFTER DELETE ON lobster_scheduled_tasks BEGIN
        DELETE FROM remote_schedule_ids WHERE task_id=OLD.id;
      END;
      CREATE INDEX IF NOT EXISTS remote_schedule_reverse ON remote_schedule_ids(task_id);
      CREATE TABLE IF NOT EXISTS remote_schedule_authors(
        identity TEXT NOT NULL, mobile_id TEXT NOT NULL, schedule_id TEXT NOT NULL,
        PRIMARY KEY(identity,mobile_id,schedule_id));
    `);
  }

  private scope(ctx: ScheduleContext) {
    return [ctx.identity, ctx.mobileDeviceId, ctx.bindingId, ctx.bindingVersion, ctx.accountEpoch, ctx.mode, ctx.connection];
  }

  private issue(scope: string, expires: number, position?: Position) {
    for (const [id, ticket] of this.tickets) {
      if (ticket.expires <= Date.now() || this.tickets.size >= 256) this.tickets.delete(id);
    }
    const id = randomUUID();
    this.tickets.set(id, { scope, expires, position });
    return id;
  }

  private publicId(ctx: ScheduleContext, id: string): string {
    const row = this.db.prepare('SELECT schedule_id FROM remote_schedule_ids WHERE identity=? AND task_id=?')
      .get(ctx.identity, id) as { schedule_id: string } | undefined;
    if (row) return row.schedule_id;
    const value = randomUUID();
    this.db.prepare('INSERT INTO remote_schedule_ids VALUES (?,?,?)').run(ctx.identity, id, value);
    return value;
  }

  lookup(ctx: ScheduleContext, id: string) {
    const task = ctx.scheduler.getTask(id);
    if (!task || task.requiresOriginReview || isInternalScheduledTaskJob(task)) return null;
    const agentId = task.agentId || AgentId.Main;
    if (!ctx.permitsTask(task.id, agentId)) return null;
    const agent = this.deps.agents.syncedAgent(ctx.owner, ctx.deviceId, agentId);
    if (!agent) return null;
    const directory = this.deps.defaultCwd(agentId);
    const editable = personal(task, directory);
    const scheduleId = this.publicId(ctx, task.id);
    const revision = payloadHash([ctx.identity, task.revision, agent.version, editable]);
    const active = this.db.prepare('SELECT id FROM lobster_scheduled_task_runs WHERE task_id=? AND status=? LIMIT 1')
      .get(task.id, TaskStatus.Running) as { id: string } | undefined;
    const busy = !!active || task.state.runningAtMs != null || ctx.scheduler.getRunningTaskIds().includes(id);
    const runningRunId = active?.id ?? null;
    let model: ModelSelection | null = null;
    let modelLabel: string | null = null;
    if (editable && task.payload.kind === PayloadKind.AgentTurn) {
      if (!task.payload.model) model = { mode: Model.Inherit };
      else {
        try {
          const { item } = this.deps.models.resolveRuntime(ctx.owner, ctx.deviceId, task.payload.model);
          model = { mode: Model.Selected, modelRef: item.modelRef, expectedVersion: item.version };
          modelLabel = item.displayName;
        } catch { /* Retain stop and pause for a removed model. */ }
      }
    }
    return { task, agent, directory, editable, scheduleId, revision, busy, runningRunId, model, modelLabel };
  }

  private find(ctx: ScheduleContext, scheduleId?: string): Found {
    check(typeof scheduleId === 'string', Failure.Unavailable);
    const row = this.db.prepare('SELECT task_id FROM remote_schedule_ids WHERE identity=? AND schedule_id=?')
      .get(ctx.identity, scheduleId) as { task_id: string } | undefined;
    const found = row && this.lookup(ctx, row.task_id);
    check(found && found.scheduleId === scheduleId, Failure.Unavailable);
    return found;
  }

  private describe(ctx: ScheduleContext, found: Found, now: number, detail = false) {
    const { task, agent, scheduleId, revision, editable, directory, busy, runningRunId, model, modelLabel } = found;
    const allowedActions: string[] = [Op.Get, Op.Runs];
    const scheduleState = isFinishedOneShotTask(task, now) ? Filter.Ended : task.enabled ? Filter.Enabled : Filter.Paused;
    const due = task.schedule.kind !== ScheduleKind.At || Date.parse(task.schedule.at) > now;
    if (ctx.mode === ScheduleAccess.Manage && editable) {
      if (task.enabled) allowedActions.push(Action.Pause);
      if (runningRunId) allowedActions.push(Op.StopRun);
      if (!busy) {
        allowedActions.push(Op.Delete);
        if (agent.enabled && agent.workspaceAvailable && agent.defaultWorkspaceId) {
          allowedActions.push(Op.Update);
          if (model) {
            allowedActions.push(Op.RunNow);
            if (!task.enabled && due) allowedActions.push(Action.Resume);
          }
        }
      }
    }
    let rule: Schedule | null = task.schedule;
    try { validateRule(rule); } catch { rule = null; }
    return {
      scheduleId, name: Array.from(task.name).slice(0, 100).join(''), enabled: task.enabled, scheduleState,
      schedule: rule, timeZone: rule?.kind === ScheduleKind.Cron && rule.tz || timeZone(),
      agentLabel: agent.name, modelLabel, revision, activityRevision: task.activityRevision,
      nextRunAt: instant(task.state.nextRunAtMs), lastRunAt: instant(task.state.lastRunAtMs),
      lastStatus: task.state.lastStatus, runningRunId, lastDeliveryFailed: !!task.state.lastDeliveryFailed,
      allowedActions, readOnlyReason: !editable ? 'DESKTOP_ONLY' : ctx.mode === ScheduleAccess.View ? 'VIEW_ONLY' : null,
      ...(detail && editable && task.payload.kind === PayloadKind.AgentTurn ? {
        message: task.payload.message, agent: agent.defaultWorkspaceId ? selection({ ...agent, defaultWorkspaceId: agent.defaultWorkspaceId }) : null,
        model, workspaceLabel: basename(directory), deliveryKind: task.delivery.mode,
      } : {}),
    };
  }

  private historyRef(ctx: ScheduleContext, id: string, taskId: string) {
    if (!ctx.historyReadable || !historyTable(this.db, 'automation_objects')) return undefined;
    const source = this.db.prepare('SELECT agent_id,session_key,delivery_json FROM lobster_scheduled_tasks WHERE id=?')
      .get(taskId) as { agent_id: string | null; session_key: string | null; delivery_json: string };
    const selector = payloadHash([HistoryKind.Scheduled, taskId, source.agent_id || AgentId.Main, source.session_key, source.delivery_json]);
    const rows = this.db.prepare(`SELECT o.id, o.grant_id AS sourceId, CAST(o.revision AS TEXT) AS revision
      FROM automation_objects o JOIN automation_grants g ON g.id=o.grant_id AND g.generation=o.generation
      WHERE g.scope=? AND g.kind=? AND g.ref=? AND g.selector=? AND g.since IS NOT NULL AND g.anonymous=0
        AND o.local_id=? AND o.accepted=1 AND o.deleted=0 LIMIT 2`)
      .all(historyScope(ctx), HistoryKind.Scheduled, taskId, selector, id);
    return rows.length === 1 ? rows[0] : undefined;
  }

  private page(ctx: ScheduleContext, request: ScheduleRequest) {
    const { cursor, limit = 20, stateFilter = Filter.All, type, scheduleId } = request;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 50 && Object.values<string>(Filter).includes(stateFilter));
    const now = Date.now();
    const scope = payloadHash([this.scope(ctx), type, scheduleId ?? null, stateFilter]);
    const ticket = cursor ? this.tickets.get(cursor) : undefined;
    if (cursor !== undefined) check(ticket?.scope === scope && ticket.expires > now && ticket.position, Failure.Cursor);
    const { at, id } = ticket?.position ?? { at: '', id: '' };
    if (type === Op.Runs) {
      const { task } = this.find(ctx, scheduleId);
      const rows = this.db.prepare(`SELECT id, started_at AS at, status, finished_at AS finishedAt,
        duration_ms AS durationMs, delivery_status AS deliveryStatus FROM lobster_scheduled_task_runs WHERE task_id=?
        ${ticket ? 'AND (started_at,id)<(?,?)' : ''} ORDER BY started_at DESC, id DESC LIMIT ?`)
        .all(task.id, ...(ticket ? [at, id] : []), limit + 1) as (Position & {
          status: string; finishedAt: string | null; durationMs: number | null; deliveryStatus: string | null;
        })[];
      const items = rows.slice(0, limit).map(({ id: runId, at: startedAt, ...run }) => {
        const historyRef = this.historyRef(ctx, runId, task.id);
        return { runId, startedAt, ...run, errorReason: run.status === TaskStatus.Error ? 'EXECUTION_FAILED' : null,
          ...(historyRef ? { historyRef } : {}) };
      });
      return { items, nextCursor: rows.length > limit ? this.issue(scope, now + 120000, rows[limit - 1]) : null };
    }
    const rows = this.db.prepare(`SELECT id,created_at AS at FROM lobster_scheduled_tasks
      ${ticket ? 'WHERE (created_at,id)<(?,?)' : ''} ORDER BY created_at DESC,id DESC LIMIT 201`)
      .all(...(ticket ? [at, id] : [])) as Position[];
    const items = [];
    let position = 0;
    let size = 0;
    for (; position < rows.length; position++) {
      if (position && (position >= 200 || items.length >= limit || Date.now() - now > 40)) break;
      try {
        const found = this.lookup(ctx, rows[position].id);
        if (!found) continue;
        const item = this.describe(ctx, found, now);
        if (stateFilter !== Filter.All && item.scheduleState !== stateFilter) continue;
        size += Buffer.byteLength(JSON.stringify(item)) + 1;
        if (size > 126 * 1024) break;
        items.push(item);
      } catch { /* A corrupt or quarantined definition cannot disclose even its title. */ }
    }
    return { items, observedAt: instant(now), timeZone: timeZone(),
      nextCursor: position < rows.length && position > 0 ? this.issue(scope, now + 120000, rows[position - 1]) : null };
  }

  private existing(ctx: ScheduleContext, intent: Intent): Found {
    const current = this.find(ctx, intent.scheduleId);
    check(current.editable && ctx.mode === ScheduleAccess.Manage, Failure.Auth);
    check(current.revision === intent.expectedRevision, Failure.Revision);
    if (intent.type === Op.RunNow || intent.type === Op.Delete) {
      check(current.task.activityRevision === intent.expectedActivityRevision, Failure.Activity);
    }
    if (intent.type === Op.StopRun) check(current.runningRunId && current.runningRunId === intent.expectedRunId, Failure.Activity);
    else if (intent.type !== Op.SetEnabled || intent.enabled !== false) check(!current.busy, Failure.Busy);
    return current;
  }

  private plan(ctx: ScheduleContext, intent: Intent) {
    check(ctx.mode === ScheduleAccess.Manage, Failure.Auth);
    const { type, value, patch } = intent;
    check(type === Op.Create || type === Op.Update || type === Op.RunNow || type === Op.SetEnabled && intent.enabled === true);
    const current = type === Op.Create ? null : this.existing(ctx, intent);
    if (type === Op.Create) {
      keys(value, ['name', 'message', 'enabled', 'schedule', 'agent', 'model']);
      check(value && typeof value.enabled === 'boolean');
      keys(value.agent, ['agentId', 'version', 'defaultWorkspaceId']);
      check(typeof value.agent.agentId === 'string');
    } else check(value === undefined);
    if (type === Op.Update) {
      keys(patch, ['name', 'message', 'schedule', 'model']);
      check(patch && Object.keys(patch).length > 0 && Object.values(patch).every(item => item != null));
    } else check(patch === undefined);

    const agent = current?.agent ?? this.deps.agents.syncedAgent(ctx.owner, ctx.deviceId, value!.agent.agentId);
    check(agent?.enabled && agent.workspaceAvailable && agent.defaultWorkspaceId, Failure.Agent);
    const { agentId, version, defaultWorkspaceId } = agent;
    if (value) check(stableJson(value.agent) === stableJson({ agentId, version, defaultWorkspaceId }), Failure.Agent);
    const path = this.deps.agents.resolve(ctx.owner, ctx.deviceId, agentId, version, defaultWorkspaceId);
    try {
      check(realpathSync(this.deps.defaultCwd(agentId)) === path && statSync(path).isDirectory(), Failure.Agent);
      accessSync(path, constants.R_OK | constants.W_OK);
    } catch { throw new ScheduleError(Failure.Agent); }

    const model = patch?.model ?? value?.model ?? current?.model;
    check(model, Failure.Model);
    const selected = model.mode === Model.Selected;
    keys(model, selected ? ['mode', 'modelRef', 'expectedVersion'] : ['mode']);
    check(selected && typeof model.modelRef === 'string' && typeof model.expectedVersion === 'string' || model.mode === Model.Inherit);
    const ref = selected ? model.modelRef : agent.defaultInput?.modelRef;
    const expected = selected ? model.expectedVersion : agent.defaultInput?.modelVersion;
    check(ref && expected, Failure.Model);
    const resolution = (() => {
      try { return this.deps.models.resolve(ctx.owner, ctx.deviceId, ref, expected); }
      catch { throw new ScheduleError(Failure.Model); }
    })();
    const existing = current?.task;
    const payload = existing?.payload;
    check(!payload || payload.kind === PayloadKind.AgentTurn);
    const name = patch?.name ?? value?.name ?? existing?.name;
    const message = patch?.message ?? value?.message ?? (payload?.kind === PayloadKind.AgentTurn ? payload.message : undefined);
    check(typeof name === 'string' && name.trim() && Array.from(name.trim()).length <= 100);
    check(typeof message === 'string' && message.trim() && Buffer.byteLength(message) <= 16384);
    const rule = patch?.schedule ?? value?.schedule ?? existing?.schedule;
    check(rule);
    validateRule(rule, !!value || !!patch?.schedule);
    const enabled = type === Op.SetEnabled || (value?.enabled ?? existing!.enabled);
    const input: ScheduledTaskInput = {
      name: value || patch?.name !== undefined ? name.trim() : name, enabled, schedule: rule, agentId,
      description: existing?.description ?? '', sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
      delivery: { mode: DeliveryMode.None }, sessionKey: null,
      payload: { ...payload, kind: PayloadKind.AgentTurn, message, model: selected ? resolution.local.runtimeRef : undefined },
    };
    check(!isInternalScheduledTaskJob(input));
    const now = Date.now();
    const nextRunTimes: string[] = [];
    let after = now;
    for (let index = 0; index < 3; index++) {
      const next = index === 0 && type === Op.Update && !patch?.schedule && existing?.enabled
        ? existing.state.nextRunAtMs : computeNextRunAtMs(rule, after);
      if (next == null || next <= after) break;
      nextRunTimes.push(new Date(next).toISOString());
      after = next;
    }
    check(type === Op.RunNow || nextRunTimes.length > 0);
    const zone = rule.kind === ScheduleKind.Cron && rule.tz || timeZone();
    const scope = payloadHash([this.scope(ctx), intent, version, defaultWorkspaceId, path, ref, expected, zone, timeZone(),
      nextRunTimes[0] ?? null]);
    return { current, input, scope, preview: { schedule: rule, timeZone: zone, enabled, nextRunTimes,
      agentLabel: agent.name, workspaceLabel: basename(path), modelLabel: resolution.item.displayName } };
  }

  read(ctx: ScheduleContext, request: ScheduleRequest): object {
    switch (request.type) {
      case Op.Get: return this.describe(ctx, this.find(ctx, request.scheduleId), Date.now(), true);
      case Op.List: case Op.Runs: return this.page(ctx, request);
      case Op.Preview: {
        check(request.intent);
        const { scope, preview } = this.plan(ctx, request.intent);
        const until = Date.now() + 120000;
        return { ...preview, previewId: this.issue(scope, until), validUntil: instant(until) };
      }
      default: throw new ScheduleError(Failure.Invalid);
    }
  }

  private validate(ctx: ScheduleContext, request: ScheduleRequest): { current: Found | null; plan?: Plan } {
    if (request.type === Op.Delete || request.type === Op.StopRun || request.type === Op.SetEnabled && request.enabled === false) {
      if (request.type === Op.Delete) check(request.confirmDelete === true);
      return { current: this.existing(ctx, request) };
    }
    const { operationId: _operation, schemaVersion: _schema, bindingId: _binding, bindingVersion: _version,
      accountEpoch: _epoch, issuedAt: _issued, expiresAt: _expires, previewId, ...intent } = request;
    check(previewId, Failure.Stale);
    const ticket = this.tickets.get(previewId);
    check(ticket && ticket.expires > Date.now(), Failure.Stale);
    const plan = this.plan(ctx, intent);
    check(ticket.scope === plan.scope, Failure.Stale);
    return { current: plan.current, plan };
  }

  preflight(ctx: ScheduleContext, request: ScheduleRequest): void {
    this.validate(ctx, request);
  }

  /** Called only inside commitWithReceipt, after the permit and local grant are rechecked. */
  write(ctx: ScheduleContext, request: ScheduleRequest): object {
    check(this.db.inTransaction);
    const { current, plan } = this.validate(ctx, request);
    if (request.previewId) this.tickets.delete(request.previewId);
    const { scheduler } = ctx;
    const id = current?.task.id;
    const scheduleId = current?.scheduleId;
    let saved: ScheduledTask | null;
    switch (request.type) {
      case Op.Delete:
        check(id && scheduler.deleteTask(id), Failure.Unavailable);
        return { scheduleId, deleted: true };
      case Op.StopRun:
        check(id && scheduler.stopTask(id), Failure.Activity);
        return { scheduleId, runId: request.expectedRunId, stopRequested: true };
      case Op.RunNow: {
        check(id);
        const { runId, completion } = scheduler.startRunNow(id);
        void completion.catch(() => console.warn('[DesktopSchedules] Manual run did not finish'));
        return { scheduleId, runId, status: TaskStatus.Running };
      }
      case Op.Create:
        check(plan);
        saved = scheduler.createTask(plan.input);
        break;
      case Op.Update:
        check(id && plan);
        saved = scheduler.updateTask(id, plan.input);
        break;
      case Op.SetEnabled:
        check(id && typeof request.enabled === 'boolean');
        saved = scheduler.toggleTask(id, request.enabled);
        break;
      default: throw new ScheduleError(Failure.Invalid);
    }
    check(saved, Failure.Unavailable);
    const updated = this.lookup(ctx, saved.id);
    check(updated && updated.editable, Failure.Auth);
    if (plan && saved.enabled) check(instant(saved.state.nextRunAtMs) === plan.preview.nextRunTimes[0], Failure.Stale);
    this.db.prepare('INSERT OR IGNORE INTO remote_schedule_authors VALUES(?,?,?)')
      .run(ctx.identity, ctx.mobileDeviceId, updated.scheduleId);
    return { scheduleId: updated.scheduleId, revision: updated.revision, enabled: saved.enabled, nextRunAt: instant(saved.state.nextRunAtMs) };
  }
}
