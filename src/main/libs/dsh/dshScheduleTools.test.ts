import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DeliveryMode, PayloadKind, ScheduleKind, SessionTarget, WakeMode } from '../../../scheduledTask/constants';
import {
  DshPermissionPreset,
  DshScheduleTool,
  LobsterScheduleAction,
  RetainedImPlatform,
  ScheduleEditAction,
  ScheduleToolError,
} from '../../../shared/dshEngine/hostConstants';
import { ImPeerKind, PlatformRegistry } from '../../../shared/platform';
import { LobsterScheduleDeliveryTarget } from '../../im/imScheduledDelivery';
import type { LobsterMemoryService } from '../../memory/lobsterMemoryService';
import { LobsterScheduler } from '../../scheduledTask/lobsterScheduler';
import { evaluateDshToolApproval, wireDshHostBridge } from './dshHostBridgeWiring';
import type { DshBridgeToolHandler } from './dshHostManager';

describe('desktop-backed DSH schedule tools', () => {
  let db: Database.Database;
  let scheduler: LobsterScheduler;
  const handlers = new Map<string, DshBridgeToolHandler>();
  const changed = vi.fn();
  const resolveSessionScheduleId = vi.fn<(id: string) => string | undefined>();
  const session = 'caller';
  const prompt = 'original instruction '.repeat(30).trim();
  const remoteRequestId = 'remote';
  const group = { mode: DeliveryMode.Announce, channel: PlatformRegistry.channelOf(RetainedImPlatform.Popo),
    accountId: 'bot', to: '12345' };
  const invoke = (toolName: DshScheduleTool, args: Record<string, unknown>, remote = false) =>
    handlers.get(toolName)!({ toolName, args, agentId: 'main', coworkSessionId: session,
      ...(remote ? { remoteRequestId } : {}) });
  const seed = (enabled = false) => scheduler.createTask({
    name: 'Existing task', description: 'metadata', agentId: 'main', enabled,
    schedule: { kind: ScheduleKind.Every, everyMs: 90_000, anchorMs: 123 },
    payload: { kind: PayloadKind.AgentTurn, message: prompt, workingDirectory: '/original', model: 'local', timeoutSeconds: 600 },
    delivery: { ...group, popoAtUids: ['123'] },
    sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now, sessionKey: 'original-session',
  });

  beforeEach(() => {
    db = new Database(':memory:');
    scheduler = new LobsterScheduler({ db });
    changed.mockClear();
    resolveSessionScheduleId.mockReset();
    wireDshHostBridge({
      hostManager: {
        registerBridgeToolHandler: (name, handler) => {
          handlers.set(name, handler);
          return () => handlers.delete(name);
        },
        setFallbackBridgeToolHandler: () => undefined,
        setApprovalEvaluator: () => undefined,
        syncHostTools: async () => ({}),
      },
      memoryService: {} as LobsterMemoryService,
      scheduler,
      resolveSessionScheduleId,
      resolvePopoScheduleGroup: (_sid, requested) => (requested === 'current' || requested === group.to ? group : undefined),
      resolveActiveImScheduleDelivery: () => ({
        platform: RetainedImPlatform.Popo, chatType: ImPeerKind.Group, delivery: group,
      }),
      onScheduleMutated: changed,
    });
  });

  afterEach(() => {
    db.close();
    handlers.clear();
  });

  test('registers only the four schedule_* tools and retires lobster_schedule', () => {
    expect([...Object.values(DshScheduleTool)].every(name => handlers.has(name))).toBe(true);
    expect(handlers.has('lobster_schedule')).toBe(false);
  });

  test('pages summaries in session scope and returns the entire instruction only on view', () => {
    const access = vi.spyOn(scheduler, 'withSessionAccess');
    const paused = seed();
    const active = seed(true);
    const list = invoke(DshScheduleTool.List, { limit: 1, offset: 1, action: LobsterScheduleAction.Delete, taskId: active.id });
    expect(list).toMatchObject({ total: 2, shown: 1, items: [{ id: paused.id, active: false, scheduledAt: null }] });
    expect(JSON.stringify(list)).not.toContain('original instruction');
    expect(invoke(DshScheduleTool.List, { active: true })).toMatchObject({ total: 1, items: [{ id: active.id }] });
    expect(invoke(DshScheduleTool.View, { id: active.id })).toMatchObject({ prompt, updatedAt: active.updatedAt });
    expect(() => invoke(DshScheduleTool.List, { limit: 501 })).toThrow();
    expect(access).toHaveBeenCalledTimes(4);
    expect(access.mock.calls.every(([id]) => id === session)).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  test('identifies the conversation task across pages only from the accessible session binding', () => {
    const current = seed();
    const other = seed(true);
    resolveSessionScheduleId.mockReturnValue(current.id);
    const args = { limit: 1, currentTaskId: other.id };
    expect(invoke(DshScheduleTool.List, args)).toMatchObject({
      currentTaskId: current.id, items: [{ id: other.id }],
    });
    expect(resolveSessionScheduleId).toHaveBeenCalledWith(session);
    expect(invoke(DshScheduleTool.List, args, true)).not.toHaveProperty('currentTaskId');
    expect(resolveSessionScheduleId).toHaveBeenCalledTimes(1);
    scheduler.deleteTask(current.id);
    expect(invoke(DshScheduleTool.List, args)).not.toHaveProperty('currentTaskId');
  });

  test('cannot reactivate an expired one-shot without a new time, but accepts empty timing placeholders or rescheduling', () => {
    const { id } = seed();
    const expired = scheduler.updateTask(id, { schedule: { kind: ScheduleKind.At, at: new Date(0).toISOString() } })!;
    expect(() => invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Update, active: true })).toThrow();
    expect(scheduler.getTask(id)).toEqual(expired);
    expect(changed).not.toHaveBeenCalled();

    // Prompt edit with empty placeholder timing/POPO fields succeeds on an expired paused one-shot.
    const promptEdited = invoke(DshScheduleTool.Edit, {
      id,
      action: ScheduleEditAction.Update,
      prompt: 'revised expired prompt',
      cronExpr: '',
      tz: '',
      at: '',
      popoGroup: '',
      popoAtUids: [],
    }) as { prompt: string; active: boolean };
    expect(promptEdited).toMatchObject({ prompt: 'revised expired prompt', active: false });

    // Rescheduling and resuming in one schedule_edit call succeeds.
    const futureAt = new Date(Date.now() + 3600_000).toISOString();
    const resumed = invoke(DshScheduleTool.Edit, {
      id,
      action: ScheduleEditAction.Update,
      active: true,
      scheduleKind: ScheduleKind.At,
      at: futureAt,
    }) as { active: boolean; scheduledAt: string };
    expect(resumed).toMatchObject({ active: true, scheduledAt: futureAt });
    expect(changed).toHaveBeenCalledTimes(2);
  });

  test('limits update_prompt to the message, including on an existing paused IM task', () => {
    const original = seed();
    const { id, updatedAt } = original;
    const args = {
      id, expectedUpdatedAt: updatedAt, action: ScheduleEditAction.UpdatePrompt, prompt: 'new instruction',
      active: true, title: 'unwanted', enabled: true, cronExpr: '0 7 * * *', scheduleKind: ScheduleKind.Cron,
      deliveryTarget: LobsterScheduleDeliveryTarget.Desktop, popoGroup: '', popoAtUids: [],
    };
    const saved = invoke(DshScheduleTool.Edit, args);
    const after = scheduler.getTask(id)!;
    expect(saved).toEqual(invoke(DshScheduleTool.View, { id }));
    expect(after.updatedAt).not.toBe(updatedAt);
    expect(after).toEqual({ ...original, updatedAt: after.updatedAt, payload: { ...original.payload, message: args.prompt } });
    expect(invoke(DshScheduleTool.Edit, { ...args, prompt: 'stale' })).toMatchObject({ code: ScheduleToolError.Conflict });
    expect(invoke(DshScheduleTool.Edit, { id, expectedUpdatedAt: updatedAt, action: ScheduleEditAction.Delete }))
      .toMatchObject({ code: ScheduleToolError.Conflict });
    expect(invoke(DshScheduleTool.Edit, { id, expectedUpdatedAt: '', action: ScheduleEditAction.Delete }))
      .toMatchObject({ code: ScheduleToolError.Conflict });
    expect(scheduler.getTask(id)).toEqual(after);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test('honors explicit desktop opt-out and POPO delivery on create and edit, rejecting unsupported fields', () => {
    const args = { title: 'local', prompt, scheduleKind: ScheduleKind.Every, everyMinutes: 5 };
    const chatTask = invoke(DshScheduleTool.Create, args) as { id: string };
    expect(scheduler.getTask(chatTask.id)?.delivery).toEqual(group);
    const desktop = { ...args, deliveryTarget: LobsterScheduleDeliveryTarget.Desktop, enabled: false };
    const saved = invoke(DshScheduleTool.Create, { ...desktop, popoGroup: '', popoAtUids: [] }) as { id: string };
    expect(scheduler.getTask(saved.id)).toMatchObject({ enabled: false, delivery: { mode: DeliveryMode.None } });
    expect(() => invoke(DshScheduleTool.Create, { ...desktop, popoGroup: group.to })).toThrow();
    expect(() => invoke(DshScheduleTool.Create, { ...args, target: 'this_session' })).toThrow();
    expect(() => invoke(DshScheduleTool.Edit, {
      id: saved.id, action: ScheduleEditAction.Update, prompt: 'partial', rrule: 'unsupported',
    })).toThrow();
    expect(() => invoke(DshScheduleTool.Edit, {
      id: saved.id, action: ScheduleEditAction.Delete, target: 'this_session',
    })).toThrow();
    expect(scheduler.getTask(saved.id)?.payload).toMatchObject({ message: prompt });

    // Edit delivery and timing via schedule_edit(action="update")
    invoke(DshScheduleTool.Edit, {
      id: saved.id,
      action: ScheduleEditAction.Update,
      popoGroup: 'current',
      popoAtUids: ['alice@example.com'],
      scheduleKind: ScheduleKind.Cron,
      cronExpr: '30 8 * * *',
      tz: 'Asia/Shanghai',
    });
    expect(scheduler.getTask(saved.id)).toMatchObject({
      schedule: { kind: ScheduleKind.Cron, expr: '30 8 * * *', tz: 'Asia/Shanghai' },
      delivery: { ...group, popoAtUids: ['alice@example.com'] },
    });

    // Empty-only placeholders with no actual field change are rejected.
    expect(() => invoke(DshScheduleTool.Edit, {
      id: saved.id, action: ScheduleEditAction.Update, cronExpr: '', tz: '', at: '', popoGroup: '', popoAtUids: [],
    })).toThrow();

    expect(scheduler.listTasks()).toHaveLength(2);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  test('edits a legacy system event without converting its payload or rearming its timer', () => {
    const { id } = seed(true);
    const original = scheduler.updateTask(id, { payload: { kind: PayloadKind.SystemEvent, text: prompt } })!;
    invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Update, prompt: 'revised' });
    expect(scheduler.getTask(id)).toMatchObject({
      state: original.state, delivery: original.delivery, payload: { kind: PayloadKind.SystemEvent, text: 'revised' },
    });
    expect(() => invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Update })).toThrow();
    expect(() => invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.UpdatePrompt, prompt: ' ' })).toThrow();
    expect(() => invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Delete, prompt })).toThrow();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test('handles full lifecycle (create, timing/delivery update, pause, delete) via schedule_* tools', () => {
    const created = invoke(DshScheduleTool.Create, {
      title: 'daily', prompt, scheduleKind: ScheduleKind.Cron, cronExpr: '20 18 * * *', tz: 'Asia/Shanghai',
    }) as { id: string };
    const { id } = created;
    expect(scheduler.listTasks()).toHaveLength(1);
    expect(invoke(DshScheduleTool.Edit, {
      id, action: ScheduleEditAction.Update, prompt: 'updated',
      deliveryTarget: LobsterScheduleDeliveryTarget.Desktop, popoGroup: '', popoAtUids: [],
      title: 'daily', scheduleKind: ScheduleKind.Cron, cronExpr: '20 18 * * *', tz: 'Asia/Shanghai',
      everyMinutes: 1, at: '', active: true,
    })).toMatchObject({ id, prompt: 'updated', active: true });
    expect(scheduler.getTask(id)?.delivery).toEqual({ mode: DeliveryMode.None });
    expect(invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Update, active: false }))
      .toMatchObject({ id, active: false, prompt: 'updated' });
    expect(invoke(DshScheduleTool.Edit, { id, action: ScheduleEditAction.Delete })).toEqual({ id, deleted: true });
    expect(invoke(DshScheduleTool.View, { id })).toMatchObject({ code: ScheduleToolError.NotFound });
    expect(scheduler.listTasks()).toHaveLength(0);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  test('tolerates malformed non-finite nextRunAtMs in stored task state', () => {
    const { id } = seed();
    db.prepare('UPDATE lobster_scheduled_tasks SET state_json = ? WHERE id = ?').run('{}', id);
    expect(invoke(DshScheduleTool.View, { id })).toMatchObject({ id, scheduledAt: null });
    expect(invoke(DshScheduleTool.List, {})).toMatchObject({ items: [{ id, scheduledAt: null }] });
  });

  test('only lists summaries remotely and refuses writes under a read-only preset', () => {
    const { id } = seed();
    const args = { id, action: ScheduleEditAction.Update };
    for (const toolName of [DshScheduleTool.Edit, DshScheduleTool.Create, DshScheduleTool.View]) {
      const request = { toolName, args, agentId: 'main', permissionPreset: DshPermissionPreset.FullAccess, remoteRequestId };
      expect(evaluateDshToolApproval(request).kind).toBe('deny');
      expect(() => invoke(toolName, args, true)).toThrow();
    }
    for (const toolName of [DshScheduleTool.Edit, DshScheduleTool.Create]) {
      expect(evaluateDshToolApproval({
        toolName, args: { action: ScheduleEditAction.Update }, agentId: 'main', permissionPreset: DshPermissionPreset.ReadOnly,
      }).kind).toBe('deny');
    }
    for (const toolName of [DshScheduleTool.List, DshScheduleTool.View]) {
      expect(evaluateDshToolApproval({
        toolName, args: { id }, agentId: 'main', permissionPreset: DshPermissionPreset.ReadOnly,
      }).kind).not.toBe('deny');
    }
    const remoteList = invoke(DshScheduleTool.List, {}, true);
    expect(remoteList).toMatchObject({ total: 1, items: [{ id }] });
    expect(JSON.stringify(remoteList)).not.toMatch(/original instruction|\/original|12345/);
    expect(changed).not.toHaveBeenCalled();
  });
});
