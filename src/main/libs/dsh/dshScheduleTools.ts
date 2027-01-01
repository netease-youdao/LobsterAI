import { PayloadKind, ScheduleKind } from '../../../scheduledTask/constants';
import type { ScheduledTask } from '../../../scheduledTask/types';
import {
  DshScheduleTool,
  LobsterScheduleAction,
  ScheduleEditAction,
  ScheduleToolError,
} from '../../../shared/dshEngine/hostConstants';
import { t } from '../../i18n';
import { formatScheduleCreateDeliveryNote, formatScheduleDeliverySummary } from '../../im/imScheduledDelivery';
import { hasPopoScheduleArgs } from '../../im/popoScheduledDelivery';
import type { executeLobsterScheduleTool, LobsterSchedulerBridgePort } from './dshHostBridgeWiring';

// Ignore blank placeholder strings populated by providers for unused timing fields.
export function hasScheduleTimingArgs(args: Record<string, unknown>): boolean {
  return (
    (typeof args.scheduleKind === 'string' && args.scheduleKind.trim().length > 0)
    || (typeof args.cronExpr === 'string' && args.cronExpr.trim().length > 0)
    || (typeof args.tz === 'string' && args.tz.trim().length > 0)
    || args.everyMinutes !== undefined
    || (typeof args.at === 'string' && args.at.trim().length > 0)
  );
}

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;

export function isScheduleWrite(tool: string): boolean {
  return tool === DshScheduleTool.Create || tool === DshScheduleTool.Edit;
}

export function isRemoteScheduleDenied(tool: string): boolean {
  // Remote clients can discover summaries, but cannot fetch a full instruction or mutate a task.
  return tool === DshScheduleTool.View || isScheduleWrite(tool);
}

function summary(task: ScheduledTask) {
  return {
    id: task.id,
    title: task.name,
    active: task.enabled,
    schedule: task.schedule,
    scheduledAt: typeof task.state.nextRunAtMs === 'number' && Number.isFinite(task.state.nextRunAtMs)
      ? new Date(task.state.nextRunAtMs).toISOString()
      : null,
    updatedAt: task.updatedAt,
    delivery: formatScheduleDeliverySummary(task.delivery),
  };
}

function detail(task: ScheduledTask | undefined) {
  if (!task) throw new Error(t('scheduleUnavailable'));
  const payload = task.payload;
  const note = formatScheduleCreateDeliveryNote(task.delivery);
  return {
    ...summary(task),
    prompt: payload.kind === PayloadKind.AgentTurn ? payload.message : payload.text,
    ...(payload.kind === PayloadKind.AgentTurn && payload.workingDirectory ? { workingDirectory: payload.workingDirectory } : {}),
    ...(note ? { deliveryNote: note } : {}),
  };
}

function listTasks(scheduler: LobsterSchedulerBridgePort, args: Record<string, unknown>, sessionTaskId?: string | null) {
  const { active, limit = DEFAULT_PAGE_SIZE, offset = 0 } = args;
  if ((active !== undefined && typeof active !== 'boolean')
    || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error(t('scheduleInvalidPage'));
  }
  const accessible = scheduler.listTasks();
  // A run conversation can identify its original task even on a different
  // page. Never trust an id supplied in tool arguments as the session binding.
  const currentTaskId = sessionTaskId && accessible.some(task => task.id === sessionTaskId) ? sessionTaskId : undefined;
  const tasks = accessible.filter(task => active === undefined || task.enabled === active);
  tasks.sort((a, b) => Number(b.enabled) - Number(a.enabled)
    || (a.enabled
      ? (a.state.nextRunAtMs ?? Infinity) - (b.state.nextRunAtMs ?? Infinity)
      : b.updatedAt.localeCompare(a.updatedAt))
    || a.id.localeCompare(b.id));
  const items = tasks.slice(offset, offset + limit).map(summary);
  return { items, shown: items.length, total: tasks.length, limit, offset, ...(currentTaskId ? { currentTaskId } : {}) };
}

/** Dispatch inside withSessionAccess. A named read must never forward an action supplied by the model. */
export function executeDshScheduleTool(
  tool: DshScheduleTool,
  args: Record<string, unknown>,
  scheduler: LobsterSchedulerBridgePort,
  execute: (args: Record<string, unknown>) => ReturnType<typeof executeLobsterScheduleTool>,
  context: { sessionTaskId?: string | null },
): { mutated: boolean; value: unknown } {
  if (tool === DshScheduleTool.List) {
    return { mutated: false, value: listTasks(scheduler, args, context.sessionTaskId) };
  }
  if (tool === DshScheduleTool.Create) {
    // The DSH parameter root is open; reject undeclared keys such as upstream rrule/target.
    const { title, prompt, scheduleKind, cronExpr, tz, everyMinutes, at,
      deliveryTarget, popoGroup, popoAtUids, enabled, ...unsupported } = args;
    if (Object.keys(unsupported).length || (enabled !== undefined && typeof enabled !== 'boolean')) {
      throw new Error(t('scheduleUnsupportedFields'));
    }
    const result = execute({
      action: LobsterScheduleAction.Create, name: title, prompt, scheduleKind, cronExpr, tz, everyMinutes, at,
      deliveryTarget, popoGroup, popoAtUids, enabled,
    });
    return { mutated: true, value: detail(result.task) };
  }

  const { id: rawId, expectedUpdatedAt, action, ...patch } = args;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  const task = id && scheduler.getTask(id);
  if (!task) return { mutated: false, value: { id, code: ScheduleToolError.NotFound } };
  if (tool === DshScheduleTool.View) return { mutated: false, value: detail(task) };

  // No await between the revision check and the synchronous SQLite mutation.
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== task.updatedAt) {
    return { mutated: false, value: { id, code: ScheduleToolError.Conflict, message: t('scheduleRevisionConflict') } };
  }
  if (action === ScheduleEditAction.Delete) {
    if (Object.keys(patch).length) throw new Error(t('scheduleInvalidEdit'));
    execute({ action: LobsterScheduleAction.Delete, taskId: id });
    return { mutated: true, value: { id, deleted: true } };
  }
  // Some providers fill every optional property. Only this action can unconditionally
  // discard all placeholders (including a valid-looking title, active=true, timing, or delivery).
  const promptOnly = action === ScheduleEditAction.UpdatePrompt;
  const {
    title, prompt, active,
    scheduleKind, cronExpr, tz, everyMinutes, at,
    deliveryTarget, popoGroup, popoAtUids,
    ...unsupported
  } = patch;
  if (!promptOnly && Object.keys(unsupported).length) throw new Error(t('scheduleUnsupportedFields'));
  const hasTimingChange = !promptOnly && hasScheduleTimingArgs(patch);
  const hasDeliveryChange = !promptOnly && (deliveryTarget !== undefined || hasPopoScheduleArgs(patch));
  if ((!promptOnly && action !== ScheduleEditAction.Update)
    || ((promptOnly || prompt !== undefined) && (typeof prompt !== 'string' || !prompt.trim()))
    || (!promptOnly && title !== undefined && (typeof title !== 'string' || !title.trim()))
    || (!promptOnly && active !== undefined && typeof active !== 'boolean')
    || (title === undefined && prompt === undefined && active === undefined && !hasTimingChange && !hasDeliveryChange)) {
    throw new Error(t('scheduleInvalidEdit'));
  }
  if (!promptOnly && !hasTimingChange && active === true && !task.enabled && task.schedule.kind === ScheduleKind.At
    && !(Date.parse(task.schedule.at) > Date.now())) {
    throw new Error(t('scheduleExpiredTime'));
  }
  const result = execute({
    action: LobsterScheduleAction.Update,
    taskId: id,
    prompt,
    ...(!promptOnly ? {
      name: title,
      enabled: active,
      scheduleKind,
      cronExpr,
      tz,
      everyMinutes,
      at,
      deliveryTarget,
      popoGroup,
      popoAtUids,
    } : {}),
  });
  return { mutated: true, value: detail(result.task) };
}
