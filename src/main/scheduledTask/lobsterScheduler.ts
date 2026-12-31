// Engine-independent SQLite-backed task scheduler for LobsterAI.
//
// Replaces OpenClaw's internal cron engine so scheduled tasks survive engine
// upgrades cleanly, persist directly in `lobsterai.sqlite`, support IANA
// timezones and `skipMissedJobs` on wake, and execute turns via DSH + deliver
// results to `[定时]` sessions or `@lobsterai/dsh-channels`.
import { isDeepStrictEqual } from 'node:util';

import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';

import {
  DeliveryMode,
  PayloadKind,
  RunDeliveryStatus,
  ScheduleKind,
  SessionTarget,
  TaskStatus,
  WakeMode,
} from '../../scheduledTask/constants';
import { hasRunDeliveryFailure } from '../../scheduledTask/runDelivery';
import type {
  RunFilter,
  RunNotice,
  Schedule,
  ScheduleCron,
  ScheduledTask,
  ScheduledTaskDelivery,
  ScheduledTaskInput,
  ScheduledTaskPayload,
  ScheduledTaskRun,
  ScheduledTaskRunWithName,
  TaskState,
} from '../../scheduledTask/types';
import { AgentAccessErrorCode, AgentId } from '../../shared/agent/constants';
import type { RemoteOwner } from '../../shared/remote/constants';
import { t } from '../i18n';
import { type AutomationOwnershipPort, scheduledAutomationSourceId } from '../remote/automationOwnership';

const WAIT_FOR_PREVIOUS_MS = 5 * 60_000;
const CHECK_PREVIOUS_MS = 15_000;

export interface LobsterSchedulerRunResult {
  blockedBeforeDispatch?: true;
  stopped?: boolean;
  error?: string | null;
  sessionId?: string | null;
  sessionKey?: string | null;
  summary?: string | null;
  deliveryStatus?: RunDeliveryStatus | null;
  deliveryError?: string | null;
}

export type LobsterSchedulerExecutor = (
  task: ScheduledTask,
  signal: AbortSignal,
  runId: string,
) => Promise<LobsterSchedulerRunResult>;

export interface LobsterSchedulerOptions {
  db: Database.Database;
  executor?: LobsterSchedulerExecutor;
  ownership?: AutomationOwnershipPort;
  /** Poll tick interval in ms (default 15_000). */
  tickIntervalMs?: number;
  /** Clock provider override for deterministic unit tests. */
  now?: () => number;
  /** Skip tasks whose scheduled time was missed while the app was asleep/closed (default true). */
  skipMissedJobs?: boolean;
}

export interface LegacyTaskImportRecord {
  id?: string;
  input: ScheduledTaskInput;
  state?: Partial<TaskState> | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface LegacyRunImportRecord {
  id: string;
  taskId: string;
  sessionId?: string | null;
  sessionKey?: string | null;
  status: TaskStatus;
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
  error?: string | null;
  summary?: string | null;
  deliveryError?: string | null;
  deliveryStatus?: RunDeliveryStatus | null;
  deliveryChannel?: string | null;
}

interface ParsedCronFields {
  minutes: Set<number>;
  sortedMinutes: number[];
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

interface TaskRow {
  id: string;
  creation_guard_version: number;
  name: string;
  description: string;
  enabled: number;
  schedule_json: string;
  session_target: string;
  wake_mode: string;
  payload_json: string;
  delivery_json: string;
  agent_id: string | null;
  session_key: string | null;
  state_json: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  task_id: string;
  task_name?: string;
  session_id: string | null;
  session_key: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
  summary: string | null;
  delivery_error: string | null;
  delivery_status: string | null;
  delivery_channel: string | null;
}

const DEFAULT_TICK_INTERVAL_MS = 15_000;
const MAX_CRON_SEARCH_YEARS = 8;
const MAX_CRON_SEARCH_MS = MAX_CRON_SEARCH_YEARS * 366 * 24 * 60 * 60_000;
const MAX_CRON_ITERATIONS = 32_000;
const DST_GUARD_MINUTES = 180;
const MAX_ZONED_FORMATTER_CACHE_SIZE = 128;

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const MONTH_ALIASES: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_ALIASES: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const CRON_MACROS: Readonly<Record<string, string>> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
}

const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = zonedFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    });
    if (zonedFormatterCache.size >= MAX_ZONED_FORMATTER_CACHE_SIZE) {
      const oldestKey = zonedFormatterCache.keys().next().value;
      if (oldestKey !== undefined) {
        zonedFormatterCache.delete(oldestKey);
      }
    }
    zonedFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function parseCronValue(
  raw: string,
  min: number,
  max: number,
  aliases?: Readonly<Record<string, number>>,
): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Empty cron value');
  }
  const lower = trimmed.toLowerCase();
  if (aliases && Object.prototype.hasOwnProperty.call(aliases, lower)) {
    return aliases[lower];
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid cron value "${raw}"`);
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid cron value "${raw}"`);
  }
  return value;
}

function parseCronField(
  token: string,
  min: number,
  max: number,
  options?: {
    normalizeSevenToZero?: boolean;
    aliases?: Readonly<Record<string, number>>;
    allowQuestionMark?: boolean;
  },
): { values: Set<number>; isWildcard: boolean } {
  const trimmed = token.trim();
  if (!trimmed) throw new Error('Empty cron field');
  const normalizeSevenToZero = options?.normalizeSevenToZero ?? false;
  const aliases = options?.aliases;
  const allowQuestionMark = options?.allowQuestionMark ?? false;
  const isWildcard = trimmed === '*' || (allowQuestionMark && trimmed === '?');
  const values = new Set<number>();

  for (const rawPart of trimmed.split(',')) {
    const part = rawPart.trim();
    if (!part) throw new Error(`Empty cron segment in "${token}"`);
    const slashParts = part.split('/');
    if (slashParts.length > 2) {
      throw new Error(`Invalid cron step "${part}"`);
    }
    const [rangePart, stepPart] = slashParts;
    if (stepPart !== undefined && !/^\d+$/.test(stepPart.trim())) {
      throw new Error(`Invalid cron step "${part}"`);
    }
    const step = stepPart !== undefined ? Number(stepPart.trim()) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${part}"`);
    }

    let start: number;
    let end: number;
    if (rangePart === '*' || (allowQuestionMark && rangePart === '?')) {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const rangeTokens = rangePart.split('-');
      if (rangeTokens.length !== 2) {
        throw new Error(`Invalid cron range "${part}"`);
      }
      const [rawStart, rawEnd] = rangeTokens;
      const s = parseCronValue(rawStart, min, max, aliases);
      let e = parseCronValue(rawEnd, min, max, aliases);
      if (normalizeSevenToZero && rawEnd.trim().toLowerCase() === 'sun' && s > 0) {
        e = 7;
      }
      if (s > e) {
        throw new Error(`Invalid cron range "${part}"`);
      }
      start = s;
      end = e;
    } else {
      const single = parseCronValue(rangePart, min, max, aliases);
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  return { values, isWildcard };
}

export function parseCronExpression(expr: string): ParsedCronFields {
  const trimmed = expr.trim();
  if (!trimmed) {
    throw new Error('Cron expression cannot be empty');
  }
  let expanded = trimmed;
  if (trimmed.startsWith('@')) {
    const macro = CRON_MACROS[trimmed.toLowerCase()];
    if (!macro) {
      throw new Error(`Unsupported cron macro "${expr}"`);
    }
    expanded = macro;
  }

  const rawParts = expanded.split(/\s+/);
  let parts: string[];
  if (rawParts.length === 5) {
    parts = rawParts;
  } else if (rawParts.length === 6) {
    // 6-field cron (leading seconds field): validate seconds and schedule at minute precision.
    parseCronField(rawParts[0], 0, 59);
    parts = rawParts.slice(1);
  } else {
    throw new Error(`Cron expression must have 5 or 6 fields (min hour dom month dow): "${expr}"`);
  }

  const minute = parseCronField(parts[0], 0, 59);
  const hour = parseCronField(parts[1], 0, 23);
  const dom = parseCronField(parts[2], 1, 31, { allowQuestionMark: true });
  const month = parseCronField(parts[3], 1, 12, { aliases: MONTH_ALIASES });
  const dow = parseCronField(parts[4], 0, 7, {
    normalizeSevenToZero: true,
    aliases: DOW_ALIASES,
    allowQuestionMark: true,
  });

  return {
    minutes: minute.values,
    sortedMinutes: [...minute.values].sort((a, b) => a - b),
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    domWildcard: dom.isWildcard,
    dowWildcard: dow.isWildcard,
  };
}

function getZonedDateParts(timestampMs: number, timeZone?: string): ZonedDateParts {
  if (!timeZone) {
    const d = new Date(timestampMs);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      weekday: d.getDay(),
      hour: d.getHours(),
      minute: d.getMinutes(),
    };
  }
  const formatter = getZonedFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(timestampMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'weekday') weekday = WEEKDAY_MAP[part.value] ?? 0;
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
  }
  return { year, month, day, weekday, hour, minute };
}

function cronDayMatches(parsed: ParsedCronFields, day: number, weekday: number): boolean {
  const domMatch = parsed.daysOfMonth.has(day);
  const dowMatch = parsed.daysOfWeek.has(weekday);
  if (parsed.domWildcard && parsed.dowWildcard) return true;
  if (parsed.domWildcard) return dowMatch;
  if (parsed.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

function advancePastBucket(
  candidateMs: number,
  estimatedDeltaMin: number,
  tz: string | undefined,
  inSameBucket: (parts: ZonedDateParts) => boolean,
): number {
  const safeDelta = Math.max(1, estimatedDeltaMin);
  if (safeDelta > DST_GUARD_MINUTES) {
    return candidateMs + (safeDelta - DST_GUARD_MINUTES) * 60_000;
  }
  const probeMs = candidateMs + safeDelta * 60_000;
  if (inSameBucket(getZonedDateParts(probeMs, tz))) {
    return probeMs;
  }
  const prevMs = probeMs - 60_000;
  if (prevMs <= candidateMs || inSameBucket(getZonedDateParts(prevMs, tz))) {
    return probeMs;
  }
  // DST spring-forward shifted the boundary earlier than `probeMs`; binary-search
  // the exact first minute outside the bucket within `(candidateMs, probeMs]`.
  let low = Math.floor(candidateMs / 60_000);
  let high = Math.floor(probeMs / 60_000);
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (inSameBucket(getZonedDateParts(mid * 60_000, tz))) {
      low = mid;
    } else {
      high = mid;
    }
  }
  return high * 60_000;
}

function computeNextCronRunMs(schedule: ScheduleCron, afterMs: number): number | null {
  const parsed = parseCronExpression(schedule.expr);
  // Start on the next whole minute strictly after `afterMs`.
  let candidate = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const maxSearchMs = afterMs + MAX_CRON_SEARCH_MS;

  for (let iter = 0; iter < MAX_CRON_ITERATIONS && candidate <= maxSearchMs; iter += 1) {
    const parts = getZonedDateParts(candidate, schedule.tz);

    if (!parsed.months.has(parts.month)) {
      const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
      const remainingMin =
        (daysInMonth - parts.day) * 1440
        + (23 - parts.hour) * 60
        + (60 - parts.minute);
      candidate = advancePastBucket(
        candidate,
        remainingMin,
        schedule.tz,
        (p) => p.year === parts.year && p.month === parts.month,
      );
      continue;
    }

    if (!cronDayMatches(parsed, parts.day, parts.weekday)) {
      const remainingMin = (23 - parts.hour) * 60 + (60 - parts.minute);
      candidate = advancePastBucket(
        candidate,
        remainingMin,
        schedule.tz,
        (p) => p.year === parts.year && p.month === parts.month && p.day === parts.day,
      );
      continue;
    }

    if (!parsed.hours.has(parts.hour)) {
      candidate = advancePastBucket(
        candidate,
        60 - parts.minute,
        schedule.tz,
        (p) =>
          p.year === parts.year
          && p.month === parts.month
          && p.day === parts.day
          && p.hour === parts.hour,
      );
      continue;
    }

    if (!parsed.minutes.has(parts.minute)) {
      const nextMinute = parsed.sortedMinutes.find((m) => m > parts.minute);
      if (nextMinute !== undefined) {
        const probeMs = candidate + (nextMinute - parts.minute) * 60_000;
        const probeParts = getZonedDateParts(probeMs, schedule.tz);
        if (
          probeParts.year === parts.year
          && probeParts.month === parts.month
          && probeParts.day === parts.day
          && probeParts.hour === parts.hour
          && probeParts.minute === nextMinute
        ) {
          candidate = probeMs;
        } else {
          candidate += 60_000;
        }
      } else {
        candidate = advancePastBucket(
          candidate,
          60 - parts.minute,
          schedule.tz,
          (p) =>
            p.year === parts.year
            && p.month === parts.month
            && p.day === parts.day
            && p.hour === parts.hour,
        );
      }
      continue;
    }

    return candidate;
  }

  return null;
}

/**
 * Compute the next execution epoch millisecond strictly after `nowMs`,
 * or `null` when a one-shot schedule has already passed.
 */
export function computeNextRunAtMs(schedule: Schedule, nowMs: number): number | null {
  if (schedule.kind === ScheduleKind.At) {
    const targetMs = Date.parse(schedule.at);
    if (!Number.isFinite(targetMs)) return null;
    return targetMs > nowMs ? targetMs : null;
  }
  if (schedule.kind === ScheduleKind.Every) {
    if (!Number.isFinite(schedule.everyMs) || schedule.everyMs <= 0) return null;
    const anchor = typeof schedule.anchorMs === 'number' && Number.isFinite(schedule.anchorMs)
      ? schedule.anchorMs
      : nowMs;
    if (anchor > nowMs) return anchor;
    const elapsed = nowMs - anchor;
    const intervals = Math.floor(elapsed / schedule.everyMs) + 1;
    return anchor + intervals * schedule.everyMs;
  }
  return computeNextCronRunMs(schedule, nowMs);
}

function sameScheduleTiming(previous: Schedule, next: Schedule): boolean {
  if (previous === next) return true;
  switch (previous.kind) {
    case ScheduleKind.At:
      return next.kind === ScheduleKind.At && Date.parse(previous.at) === Date.parse(next.at);
    case ScheduleKind.Every:
      return next.kind === ScheduleKind.Every && previous.everyMs === next.everyMs && previous.anchorMs === next.anchorMs;
    case ScheduleKind.Cron:
      return next.kind === ScheduleKind.Cron && previous.expr === next.expr
        && previous.tz === next.tz && previous.staggerMs === next.staggerMs;
  }
}

// updatedAt doubles as the revision used by conversational edits. Keep it
// increasing across same-millisecond writes and wall clock adjustments.
function nextTaskUpdatedAt(task: ScheduledTask, nowMs: number): string {
  const previous = Date.parse(task.updatedAt);
  return new Date(Number.isFinite(previous) ? Math.max(nowMs, previous + 1) : nowMs).toISOString();
}

function defaultState(nextRunAtMs: number | null): TaskState {
  return {
    nextRunAtMs,
    lastRunAtMs: null,
    lastStatus: null,
    lastError: null,
    lastDurationMs: null,
    runningAtMs: null,
    consecutiveErrors: 0,
  };
}

export class LobsterScheduler extends EventEmitter {
  private readonly db: Database.Database;
  private readonly dueTasks: Database.Statement;
  private readonly ownership?: AutomationOwnershipPort;
  private toolContext?: { sessionId?: string; actor: RemoteOwner | null };
  private executor: LobsterSchedulerExecutor | null;
  private readonly tickIntervalMs: number;
  private readonly now: () => number;
  private readonly skipMissedJobs: boolean;

  private timer: ReturnType<typeof setInterval> | null = null;
  private stopGeneration = 0;
  private readonly runningControllers = new Map<string, AbortController>();

  constructor(options: LobsterSchedulerOptions) {
    super();
    this.db = options.db;
    this.ownership = options.ownership;
    this.executor = options.executor ?? null;
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.skipMissedJobs = options.skipMissedJobs ?? true;
    this.ensureSchema();
    // Do not load prompts, delivery settings or ownership for every task on each idle tick.
    this.dueTasks = this.db.prepare(`
      SELECT id, json_extract(state_json, '$.nextRunAtMs') AS nextRunAtMs
      FROM lobster_scheduled_tasks
      WHERE enabled = 1 AND json_valid(state_json) AND json_extract(state_json, '$.nextRunAtMs') <= ?
      ORDER BY created_at DESC
    `);
  }

  setExecutor(executor: LobsterSchedulerExecutor | null): void {
    this.executor = executor;
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS lobster_scheduled_tasks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        creation_guard_version INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule_json TEXT NOT NULL,
        session_target TEXT NOT NULL DEFAULT 'isolated',
        wake_mode TEXT NOT NULL DEFAULT 'now',
        payload_json TEXT NOT NULL,
        delivery_json TEXT NOT NULL,
        agent_id TEXT,
        session_key TEXT,
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS lobster_scheduled_task_runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        session_id TEXT,
        session_key TEXT,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        error TEXT,
        summary TEXT,
        delivery_error TEXT,
        delivery_status TEXT,
        delivery_channel TEXT,
        FOREIGN KEY (task_id) REFERENCES lobster_scheduled_tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS scheduled_run_notices (
        run_id TEXT PRIMARY KEY REFERENCES lobster_scheduled_task_runs(id) ON DELETE CASCADE,
        scope TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lobster_scheduled_runs_task_started
        ON lobster_scheduled_task_runs(task_id, started_at DESC);
    `);
    this.db.transaction(() => {
      const columns = this.db.pragma('table_info(lobster_scheduled_tasks)') as { name: string }[];
      if (!columns.some(column => column.name === 'creation_guard_version')) {
        this.db.exec('ALTER TABLE lobster_scheduled_tasks ADD COLUMN creation_guard_version INTEGER NOT NULL DEFAULT 0');
      }
    })();
  }

  start(): void {
    if (this.timer) return;
    this.reconcileInterruptedRuns();
    if (this.skipMissedJobs) {
      this.reconcileMissedJobs();
    }
    this.timer = setInterval(() => {
      void this.tick().catch(error => {
        console.error('[LobsterScheduler] Scheduled tick failed', error);
      });
    }, this.tickIntervalMs);
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  hasRunningTasks(): boolean {
    return this.runningControllers.size > 0;
  }

  getRunningTaskIds(): string[] {
    return [...this.runningControllers.keys()];
  }

  stop(): void {
    // A previous tick can still be awaiting a run when a new timer starts.
    this.stopGeneration += 1;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const controller of this.runningControllers.values()) {
      controller.abort(new Error('LobsterScheduler stopped'));
    }
  }

  private reconcileInterruptedRuns(tasks: ScheduledTask[] = this.listTasks()): void {
    const closeRuns = this.db.prepare(`
      UPDATE lobster_scheduled_task_runs SET status = ?, finished_at = ?, delivery_status = ?
      WHERE task_id = ? AND status = ?
    `);
    const now = this.now();
    const finishedAt = new Date(now).toISOString();
    this.db.transaction(() => {
      for (const task of tasks) {
        if (this.runningControllers.has(task.id)) continue;
        closeRuns.run(TaskStatus.Stopped, finishedAt, RunDeliveryStatus.NotRequested, task.id, TaskStatus.Running);
        if (task.state.runningAtMs !== null || task.state.lastStatus === TaskStatus.Running) {
          const nextRunAtMs = task.enabled ? computeNextRunAtMs(task.schedule, now) : null;
          const enabled =
            task.enabled
            && (task.schedule.kind !== ScheduleKind.At || nextRunAtMs !== null);
          const state: TaskState = {
            ...task.state,
            nextRunAtMs: enabled ? nextRunAtMs : null,
            lastRunAtMs: task.state.runningAtMs ?? task.state.lastRunAtMs,
            lastStatus: TaskStatus.Stopped,
            lastDurationMs: null,
            lastError: null,
            runningAtMs: null,
          };
          this.saveTaskState(task, state, now, enabled);
        }
      }
    })();
  }

  /**
   * Advance overdue tasks past `now()` without firing stale runs after sleep
   * or prolonged app shutdown (`skipMissedJobs` policy).
   */
  reconcileMissedJobs(): number {
    const nowMs = this.now();
    let skipped = 0;
    for (const task of this.listTasks()) {
      if (!task.enabled || this.runningControllers.has(task.id)) continue;
      if (task.state.waitingRun) continue; // tick checks the original deadline, including after restart.
      if (task.state.nextRunAtMs !== null && task.state.nextRunAtMs < nowMs - this.tickIntervalMs) {
        const nextRunAtMs = computeNextRunAtMs(task.schedule, nowMs);
        task.state.nextRunAtMs = nextRunAtMs;
        const keepEnabled =
          task.schedule.kind === ScheduleKind.At ? nextRunAtMs !== null : task.enabled;
        this.saveTaskState(task, task.state, nowMs, keepEnabled);
        this.emit('statusUpdate', { taskId: task.id, state: task.state, enabled: keepEnabled });
        skipped += 1;
      }
    }
    return skipped;
  }

  private get actor(): RemoteOwner | null {
    return this.toolContext ? this.toolContext.actor : this.ownership?.remoteCreationOwner?.() ?? null;
  }

  /** Host tools run with the calling Cowork session's authority, including anonymous legacy turns. */
  withSessionAccess<T>(sessionId: string | undefined, operation: () => T): T {
    const remote = this.ownership?.remote;
    if (!remote) return operation();
    if (sessionId) {
      if (!this.db.prepare('SELECT 1 FROM cowork_sessions WHERE id = ?').get(sessionId)) throw new Error('Session is unavailable');
      remote.assertActor(sessionId, this.ownership?.remoteCreationOwner?.() ?? null);
    }
    const previous = this.toolContext;
    this.toolContext = { sessionId, actor: sessionId ? remote.owner(sessionId) : null };
    try { return operation(); } finally { this.toolContext = previous; }
  }

  private canAccess(taskId: string): boolean {
    return this.ownership?.remote?.canUseSource(scheduledAutomationSourceId(taskId), this.actor) ?? true;
  }

  listTasks(): ScheduledTask[] {
    const rows = this.db
      .prepare('SELECT * FROM lobster_scheduled_tasks ORDER BY created_at DESC')
      .all() as TaskRow[];
    return rows.filter(row => this.canAccess(row.id)).map((row) => this.rowToTask(row));
  }

  getTask(taskId: string): ScheduledTask | null {
    return this.canAccess(taskId) ? this.readTask(taskId) : null;
  }

  private readTask(taskId: string): ScheduledTask | null {
    const row = this.db
      .prepare('SELECT * FROM lobster_scheduled_tasks WHERE id = ?')
      .get(taskId) as TaskRow | undefined;
    return row ? this.rowToTask(row) : null;
  }

  private assertAgentAccess(agentId: string | null | undefined): void {
    if (this.ownership?.agentOwnership?.canView(agentId || AgentId.Main, this.actor) === false) {
      throw new Error(t(AgentAccessErrorCode.Unavailable));
    }
  }

  createTask(input: ScheduledTaskInput, explicitId?: string): ScheduledTask {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = explicitId || randomUUID();
    const delivery: ScheduledTaskDelivery = input.delivery ?? { mode: DeliveryMode.None };
    const nextRunAtMs = input.enabled ? computeNextRunAtMs(input.schedule, nowMs) : null;
    const state = defaultState(nextRunAtMs);

    const bind = this.ownership?.remote?.prepareSourceBinding(this.actor, this.toolContext?.sessionId);
    this.db.transaction(() => {
      this.assertAgentAccess(input.agentId);
      this.db
        .prepare(`
          INSERT INTO lobster_scheduled_tasks (
            id, name, description, enabled, schedule_json, session_target, wake_mode,
            payload_json, delivery_json, agent_id, session_key, state_json, created_at, updated_at, creation_guard_version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `)
        .run(
          id,
          input.name,
          input.description ?? '',
          input.enabled ? 1 : 0,
          JSON.stringify(input.schedule),
          input.sessionTarget ?? SessionTarget.Isolated,
          input.wakeMode ?? WakeMode.Now,
          JSON.stringify(input.payload),
          JSON.stringify(delivery),
          input.agentId ?? null,
          input.sessionKey ?? null,
          JSON.stringify(state),
          nowIso,
          nowIso,
        );
      bind?.(scheduledAutomationSourceId(id));
    })();

    return this.getTask(id)!;
  }

  updateTask(taskId: string, patch: Partial<ScheduledTaskInput>): ScheduledTask | null {
    const existing = this.getTask(taskId);
    if (!existing) return null;

    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const nextSchedule = patch.schedule !== undefined ? patch.schedule : existing.schedule;
    const nowMs = this.now();
    const rawPayload = patch.payload ?? existing.payload;
    const nextPayload =
      rawPayload.kind === PayloadKind.AgentTurn && existing.payload.kind === PayloadKind.AgentTurn
        ? {
            ...rawPayload,
            ...(rawPayload.workingDirectory === undefined && existing.payload.workingDirectory
              ? { workingDirectory: existing.payload.workingDirectory }
              : {}),
            ...(rawPayload.timeoutSeconds === undefined && existing.payload.timeoutSeconds !== undefined
              ? { timeoutSeconds: existing.payload.timeoutSeconds }
              : {}),
          }
        : rawPayload;

    const agentId = patch.agentId !== undefined ? patch.agentId : existing.agentId;
    this.assertAgentAccess(agentId);
    const sameTrigger = nextEnabled && nextSchedule.kind === ScheduleKind.At && existing.schedule.kind === ScheduleKind.At
      && Date.parse(nextSchedule.at) === Date.parse(existing.schedule.at)
      && isDeepStrictEqual(nextPayload, existing.payload) && agentId === existing.agentId
      && isDeepStrictEqual(patch.delivery ?? existing.delivery, existing.delivery)
      && (patch.sessionTarget ?? existing.sessionTarget) === existing.sessionTarget
      && (patch.sessionKey === undefined || patch.sessionKey === existing.sessionKey);
    const activeOneShot = existing.state.waitingRun
      || (existing.schedule.kind === ScheduleKind.At && existing.state.runningAtMs !== null);
    const preserve = sameTrigger && Boolean(activeOneShot);
    const abandoned = !preserve && existing.state.waitingRun;
    // Re-arming an unchanged rule shifts unanchored intervals and skips a
    // due occurrence when the user edits the prompt just before a tick.
    const recomputeNextRun = activeOneShot
      ? !preserve
      : (nextEnabled !== existing.enabled || !sameScheduleTiming(existing.schedule, nextSchedule));
    const nextState: TaskState = {
      ...existing.state,
      waitingRun: preserve ? existing.state.waitingRun : undefined,
      nextRunAtMs: recomputeNextRun
        ? (nextEnabled ? computeNextRunAtMs(nextSchedule, nowMs) : null)
        : existing.state.nextRunAtMs,
    };
    if (abandoned) {
      nextState.lastError = null;
      nextState.lastStatus = TaskStatus.Stopped;
    }
    const updatedAt = nextTaskUpdatedAt(existing, nowMs);
    this.db.transaction(() => {
      if (abandoned) this.stopWaitingRun(taskId, abandoned.id);
      this.db
        .prepare(`
          UPDATE lobster_scheduled_tasks
          SET name = ?, description = ?, enabled = ?, schedule_json = ?, session_target = ?,
              wake_mode = ?, payload_json = ?, delivery_json = ?, agent_id = ?, session_key = ?,
              state_json = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          patch.name ?? existing.name,
          patch.description ?? existing.description,
          nextEnabled && (!abandoned || nextState.nextRunAtMs !== null) ? 1 : 0,
          JSON.stringify(nextSchedule),
          patch.sessionTarget ?? existing.sessionTarget,
          patch.wakeMode ?? existing.wakeMode,
          JSON.stringify(nextPayload),
          JSON.stringify(patch.delivery ?? existing.delivery),
          agentId,
          patch.sessionKey !== undefined ? patch.sessionKey : existing.sessionKey,
          JSON.stringify(nextState),
          updatedAt,
          taskId,
        );
    })();

    const updated = this.getTask(taskId)!;
    this.emit('statusUpdate', { taskId, state: updated.state, enabled: updated.enabled });
    return updated;
  }

  toggleTask(taskId: string, enabled: boolean): ScheduledTask | null {
    return this.updateTask(taskId, { enabled });
  }

  deleteTask(taskId: string): boolean {
    if (!this.canAccess(taskId)) return false;
    const controller = this.runningControllers.get(taskId);
    if (controller) {
      controller.abort(new Error('Scheduled task deleted'));
    }
    const res = this.db.prepare('DELETE FROM lobster_scheduled_tasks WHERE id = ?').run(taskId);
    return res.changes > 0;
  }

  private stopWaitingRun(taskId: string, id: string): void {
    this.db.prepare('UPDATE lobster_scheduled_task_runs SET status=?,error=NULL WHERE task_id=? AND id=? AND status=?')
      .run(TaskStatus.Stopped, taskId, id, TaskStatus.Error);
  }

  stopTask(taskId: string): boolean {
    if (!this.canAccess(taskId)) return false;
    const controller = this.runningControllers.get(taskId);
    if (!controller) return this.getTask(taskId)?.state.waitingRun ? Boolean(this.toggleTask(taskId, false)) : false;
    controller.abort(new Error('Scheduled task stopped by user'));
    return true;
  }

  countRuns(taskId: string): number {
    if (!this.canAccess(taskId)) return 0;
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM lobster_scheduled_task_runs WHERE task_id = ?')
      .get(taskId) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listRuns(taskId: string, limit = 50, offset = 0, filter?: RunFilter): ScheduledTaskRun[] {
    if (!this.canAccess(taskId)) return [];
    const clauses = ['task_id = ?'];
    const params: unknown[] = [taskId];
    if (filter?.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.startDate) {
      clauses.push('started_at >= ?');
      params.push(filter.startDate);
    }
    if (filter?.endDate) {
      clauses.push('started_at <= ?');
      params.push(filter.endDate);
    }
    params.push(limit, offset);
    const rows = this.db
      .prepare(`
        SELECT * FROM lobster_scheduled_task_runs
        WHERE ${clauses.join(' AND ')}
        ORDER BY started_at DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params) as RunRow[];
    return rows.map((row) => this.rowToRun(row));
  }

  private noticeScope(owner: RemoteOwner | null): string {
    return JSON.stringify([owner?.userId, owner?.scopeKey]);
  }

  // Only live executions create receipts. Upgrades and imports cannot produce old alerts.
  runNotices(readIds: string[] = []): RunNotice[] {
    const scope = this.noticeScope(this.actor);
    if (readIds.length) {
      this.db.prepare(`DELETE FROM scheduled_run_notices WHERE scope=? AND run_id IN
        (SELECT id FROM lobster_scheduled_task_runs WHERE status<>? AND id IN (SELECT value FROM json_each(?)))`)
        .run(scope, TaskStatus.Running, JSON.stringify(readIds));
    }
    const rows = this.db.prepare(`SELECT r.id,r.task_id AS taskId,r.status,t.agent_id AS agentId,
      (r.delivery_status=? OR COALESCE(r.delivery_error,'')<>'') AS failed
      FROM scheduled_run_notices n JOIN lobster_scheduled_task_runs r ON r.id=n.run_id
      JOIN lobster_scheduled_tasks t ON t.id=r.task_id WHERE n.scope=? AND r.status IN (?,?,?)
      ORDER BY r.started_at DESC,r.id`).all(RunDeliveryStatus.NotDelivered, scope,
      TaskStatus.Running, TaskStatus.Error, TaskStatus.Success) as (RunNotice & { failed: number; agentId: string })[];
    const access = new Map<string, boolean>();
    return rows.filter(row => {
      if (!access.has(row.taskId)) {
        access.set(row.taskId, this.canAccess(row.taskId)
          && this.ownership?.agentOwnership?.canView(row.agentId || AgentId.Main, this.actor) !== false);
      }
      return access.get(row.taskId);
    }).map(({ id, taskId, status, failed }) => ({ id, taskId, status, deliveryFailed: Boolean(failed) }));
  }

  listAllRuns(limit = 50, offset = 0, filter?: RunFilter): ScheduledTaskRunWithName[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.status) {
      clauses.push('r.status = ?');
      params.push(filter.status);
    }
    if (filter?.startDate) {
      clauses.push('r.started_at >= ?');
      params.push(filter.startDate);
    }
    if (filter?.endDate) {
      clauses.push('r.started_at <= ?');
      params.push(filter.endDate);
    }
    if (Array.isArray(filter?.runIds)) {
      clauses.push('r.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(filter.runIds));
    }
    if (this.ownership?.remote) {
      clauses.push(`NOT EXISTS (SELECT 1 FROM remote_source_owner source WHERE source.source_id = 'cron:' || r.task_id
        AND (json_extract(source.owner_json,'$.userId') IS NOT ? OR json_extract(source.owner_json,'$.scopeKey') IS NOT ?))`);
      clauses.push(`NOT EXISTS (SELECT 1 FROM remote_publication_origins p LEFT JOIN remote_source_owner s ON s.source_id=p.local_id
        WHERE p.kind='source' AND p.local_id='cron:' || r.task_id AND
          (p.owner_user_id IS NOT json_extract(s.owner_json,'$.userId') OR p.owner_scope_key IS NOT json_extract(s.owner_json,'$.scopeKey')))`);
      params.push(this.actor?.userId ?? null, this.actor?.scopeKey ?? null);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit, offset);
    const rows = this.db
      .prepare(`
        SELECT r.*, t.name AS task_name
        FROM lobster_scheduled_task_runs r
        LEFT JOIN lobster_scheduled_tasks t ON t.id = r.task_id
        ${whereSql}
        ORDER BY r.started_at DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params) as RunRow[];
    return rows.map((row) => ({
      ...this.rowToRun(row),
      taskName: row.task_name ?? row.task_id,
    }));
  }

  /**
   * Import legacy OpenClaw cron job records idempotently (used by
   * `LegacyOpenClawMigrator` during v1 -> v2 upgrade and backup backfill).
   * Preserves original job IDs, timestamps, and historical last-run state.
   */
  importLegacyJobs(jobs: LegacyTaskImportRecord[]): number {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO lobster_scheduled_tasks (
        id, name, description, enabled, schedule_json, session_target, wake_mode,
        payload_json, delivery_json, agent_id, session_key, state_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let imported = 0;
    const importTx = this.db.transaction(() => {
      for (const item of jobs) {
        if (item.id && this.readTask(item.id)) continue;
        const id = item.id || randomUUID();
        const delivery: ScheduledTaskDelivery = item.input.delivery ?? { mode: DeliveryMode.None };
        let nextRunAtMs: number | null = null;
        if (item.input.enabled) {
          try {
            nextRunAtMs = computeNextRunAtMs(item.input.schedule, nowMs);
          } catch {
            nextRunAtMs = null;
          }
        }
        const rawLastStatus = item.state?.lastStatus ?? null;
        const safeLastStatus =
          rawLastStatus === TaskStatus.Running
            ? (item.state?.lastError ? TaskStatus.Error : null)
            : rawLastStatus;
        const state: TaskState = {
          nextRunAtMs,
          lastRunAtMs:
            typeof item.state?.lastRunAtMs === 'number' && Number.isFinite(item.state.lastRunAtMs)
              ? item.state.lastRunAtMs
              : null,
          lastStatus: safeLastStatus,
          lastError: typeof item.state?.lastError === 'string' ? item.state.lastError : null,
          lastDurationMs:
            typeof item.state?.lastDurationMs === 'number' && Number.isFinite(item.state.lastDurationMs)
              ? item.state.lastDurationMs
              : null,
          runningAtMs: null,
          consecutiveErrors:
            typeof item.state?.consecutiveErrors === 'number' && Number.isFinite(item.state.consecutiveErrors)
              ? Math.max(0, Math.floor(item.state.consecutiveErrors))
              : 0,
        };
        const createdAt = item.createdAt && Number.isFinite(Date.parse(item.createdAt))
          ? item.createdAt
          : nowIso;
        const updatedAt = item.updatedAt && Number.isFinite(Date.parse(item.updatedAt))
          ? item.updatedAt
          : createdAt;

        const res = insertStmt.run(
          id,
          item.input.name,
          item.input.description ?? '',
          item.input.enabled ? 1 : 0,
          JSON.stringify(item.input.schedule),
          item.input.sessionTarget ?? SessionTarget.Isolated,
          item.input.wakeMode ?? WakeMode.Now,
          JSON.stringify(item.input.payload),
          JSON.stringify(delivery),
          item.input.agentId ?? null,
          item.input.sessionKey ?? null,
          JSON.stringify(state),
          createdAt,
          updatedAt,
        );
        if (res.changes > 0) imported += 1;
      }
    });
    importTx();
    return imported;
  }

  /**
   * Import historical OpenClaw cron run logs idempotently.
   * Skips orphan runs whose `taskId` is not present in `lobster_scheduled_tasks`
   * and avoids duplicating existing `(task_id, started_at)` records.
   */
  importLegacyRuns(runs: LegacyRunImportRecord[]): number {
    if (runs.length === 0) return 0;

    const existingTasks = new Map<string, ScheduledTask>();
    for (const task of this.listTasks()) {
      existingTasks.set(task.id, task);
    }
    if (existingTasks.size === 0) return 0;

    const existingRunKeys = new Set<string>();
    const existingRows = this.db
      .prepare('SELECT task_id, started_at FROM lobster_scheduled_task_runs')
      .all() as Array<{ task_id: string; started_at: string }>;
    for (const row of existingRows) {
      existingRunKeys.add(`${row.task_id}|${row.started_at}`);
    }

    const insertRunStmt = this.db.prepare(`
      INSERT OR IGNORE INTO lobster_scheduled_task_runs (
        id, task_id, session_id, session_key, status, started_at, finished_at,
        duration_ms, error, summary, delivery_error, delivery_status, delivery_channel
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let imported = 0;
    const latestRunByTask = new Map<string, { startedMs: number; run: LegacyRunImportRecord }>();

    const importTx = this.db.transaction(() => {
      for (const run of runs) {
        const task = existingTasks.get(run.taskId);
        if (!task) continue;
        const startedMs = Date.parse(run.startedAt);
        if (!Number.isFinite(startedMs)) continue;

        const dedupeKey = `${run.taskId}|${run.startedAt}`;
        if (existingRunKeys.has(dedupeKey)) continue;

        const safeStatus =
          run.status === TaskStatus.Running ? TaskStatus.Error : run.status;
        const safeError =
          safeStatus === TaskStatus.Success
            ? null
            : (run.error ?? (run.status === TaskStatus.Running ? 'Interrupted before completion' : null));
        const durationMs =
          typeof run.durationMs === 'number' && Number.isFinite(run.durationMs)
            ? Math.max(0, Math.round(run.durationMs))
            : null;
        const deliveryChannel =
          run.deliveryChannel !== undefined
            ? run.deliveryChannel
            : (task.delivery.mode === DeliveryMode.Announce ? (task.delivery.channel ?? null) : null);

        const res = insertRunStmt.run(
          run.id,
          run.taskId,
          run.sessionId ?? null,
          run.sessionKey ?? null,
          safeStatus,
          run.startedAt,
          run.finishedAt ?? null,
          durationMs,
          safeError,
          run.summary ?? null,
          run.deliveryError ?? null,
          run.deliveryStatus ?? null,
          deliveryChannel,
        );
        if (res.changes > 0) {
          imported += 1;
          existingRunKeys.add(dedupeKey);
          const prev = latestRunByTask.get(run.taskId);
          if (!prev || startedMs > prev.startedMs) {
            latestRunByTask.set(run.taskId, {
              startedMs,
              run: { ...run, status: safeStatus, error: safeError, durationMs },
            });
          }
        }
      }

      // Backfill task summary state when imported runs exist but `lastRunAtMs` was empty.
      for (const [taskId, latest] of latestRunByTask.entries()) {
        const task = existingTasks.get(taskId);
        if (!task || task.state.lastRunAtMs !== null) continue;
        const patchedState: TaskState = {
          ...task.state,
          lastRunAtMs: latest.startedMs,
          lastStatus: latest.run.status,
          lastError: latest.run.error ?? null,
          lastDurationMs: latest.run.durationMs ?? null,
          runningAtMs: null,
        };
        this.saveTaskState(task, patchedState, this.now());
      }
    });
    importTx();
    return imported;
  }

  /**
   * Evaluate all enabled tasks due at `now()` and execute them.
   */
  async tick(): Promise<string[]> {
    const generation = this.stopGeneration;
    const nowMs = this.now();
    const firedIds: string[] = [];
    const due = this.dueTasks.all(nowMs) as { id: string; nextRunAtMs: number }[];
    for (const candidate of due.filter(row => this.canAccess(row.id))) {
      if (generation !== this.stopGeneration) break;
      if (this.runningControllers.has(candidate.id)) continue;
      // Another tick or manual run may have finished while a preceding task was awaited.
      const task = this.getTask(candidate.id);
      if (!task?.enabled || task.state.nextRunAtMs !== candidate.nextRunAtMs) continue;
      // The executor can finish while SQLite rejects the terminal write. The
      // original due time is still present, but replaying it could repeat an action.
      if (task.state.runningAtMs !== null || task.state.lastStatus === TaskStatus.Running) {
        this.reconcileInterruptedRuns([task]);
        this.emit('refresh');
        continue;
      }
      const waiting = task.state.waitingRun;
      if (waiting && (waiting.expiresAtMs <= this.now() || waiting.scope !== this.taskScope(task.id)
        || task.schedule.kind !== ScheduleKind.At || task.state.lastStatus !== TaskStatus.Error)) {
        this.expireWaitingRun(task, waiting.id);
        continue;
      }
      firedIds.push(task.id);
      await this.startTaskExecution(task, { manual: false }).completion;
    }
    return firedIds;
  }

  /**
   * Validate and launch a manual task run immediately without blocking the caller
   * on the full LLM turn. Returns the run ID and a completion promise.
   */
  startRunNow(taskId: string): { runId: string; completion: Promise<ScheduledTaskRun> } {
    const task = this.getTask(taskId);
    if (!task) {
      throw new Error(`Scheduled task "${taskId}" not found`);
    }
    return this.startTaskExecution(task, { manual: true });
  }

  async runNow(taskId: string): Promise<ScheduledTaskRun> {
    return this.startRunNow(taskId).completion;
  }

  private taskScope(id: string): string {
    return this.noticeScope(this.ownership?.remote?.sourceOwner(scheduledAutomationSourceId(id)) ?? this.actor);
  }

  private expireWaitingRun(task: ScheduledTask, runId: string): void {
    const state: TaskState = { ...task.state, waitingRun: undefined, nextRunAtMs: null, lastError: t('scheduledPreviousRunUnconfirmed') };
    this.db.transaction(() => {
      this.db.prepare('UPDATE lobster_scheduled_task_runs SET error=? WHERE task_id=? AND id=? AND status=?')
        .run(state.lastError, task.id, runId, TaskStatus.Error);
      this.saveTaskState(task, state, this.now(), false);
    })();
    this.emit('statusUpdate', { taskId: task.id, state, enabled: false });
  }

  private startTaskExecution(
    task: ScheduledTask,
    options: { manual: boolean },
  ): { runId: string; completion: Promise<ScheduledTaskRun> } {
    if (this.runningControllers.has(task.id)) {
      throw new Error(`Scheduled task "${task.id}" is already running`);
    }
    const startedMs = this.now();
    const startedIso = new Date(startedMs).toISOString();
    const waiting = options.manual ? undefined : task.state.waitingRun;
    const runId = waiting?.id ?? randomUUID();
    const scope = this.taskScope(task.id);
    const controller = new AbortController();

    const nextState: TaskState = {
      ...task.state,
      waitingRun: undefined,
      runningAtMs: startedMs,
      lastStatus: TaskStatus.Running,
    };
    this.db.transaction(() => {
      if (options.manual && task.state.waitingRun) this.stopWaitingRun(task.id, task.state.waitingRun.id);
      // Disarm the retry in the same transaction as claiming its one run row.
      // A crash from here on has an unknown outcome and cannot auto-resubmit.
      if (waiting) {
        const claimed = this.db.prepare(`
          UPDATE lobster_scheduled_task_runs SET status=?, started_at=?, finished_at=NULL, duration_ms=NULL,
            error=NULL, delivery_status=NULL WHERE id=? AND task_id=? AND status=? AND EXISTS (
              SELECT 1 FROM lobster_scheduled_tasks WHERE id=? AND enabled=1
                AND json_extract(state_json, '$.waitingRun.id')=?)
        `).run(TaskStatus.Running, startedIso, runId, task.id, TaskStatus.Error, task.id, runId);
        if (!claimed.changes) throw new Error('Scheduled run reservation changed');
        this.saveTaskState(task, nextState, startedMs);
        this.db.prepare('INSERT OR IGNORE INTO scheduled_run_notices(run_id, scope) VALUES (?,?)').run(runId, scope);
        return;
      }
      this.saveTaskState(task, nextState, startedMs);
      this.db
        .prepare(`
          INSERT INTO lobster_scheduled_task_runs (
            id, task_id, session_id, session_key, status, started_at, delivery_channel
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          runId,
          task.id,
          null,
          task.sessionKey,
          TaskStatus.Running,
          startedIso,
          task.delivery.channel ?? null,
        );
      this.db.prepare('INSERT INTO scheduled_run_notices(run_id, scope) VALUES (?,?)').run(runId, scope);
    })();
    this.runningControllers.set(task.id, controller);
    this.emit('statusUpdate', { taskId: task.id, state: nextState, enabled: task.enabled });
    const initialRunRecord: ScheduledTaskRun = {
      id: runId,
      taskId: task.id,
      sessionId: null,
      sessionKey: task.sessionKey ?? null,
      status: TaskStatus.Running,
      startedAt: startedIso,
      finishedAt: null,
      durationMs: null,
      error: null,
      summary: null,
      deliveryError: null,
      deliveryStatus: null,
      deliveryChannel: task.delivery.channel ?? null,
    };
    this.emit('runUpdate', { run: { ...initialRunRecord, taskName: task.name } });

    const completion = this.finishTaskExecution(
      task,
      runId,
      startedMs,
      startedIso,
      controller,
      options.manual,
      scope,
    );
    return { runId, completion };
  }

  private async finishTaskExecution(
    task: ScheduledTask,
    runId: string,
    startedMs: number,
    startedIso: string,
    controller: AbortController,
    isManual: boolean,
    scope: string,
  ): Promise<ScheduledTaskRun> {
    let status: TaskStatus = TaskStatus.Success;
    let errorMsg: string | null = null;
    let runResult: LobsterSchedulerRunResult = {};

    try {
      if (!this.executor) {
        throw new Error('No scheduler executor configured');
      }
      runResult = await this.executor(task, controller.signal, runId);
      if (runResult.error) {
        status = TaskStatus.Error;
        errorMsg = runResult.error;
      }
    } catch (error) {
      status = TaskStatus.Error;
      errorMsg = error instanceof Error ? error.message : String(error);
    } finally {
      this.runningControllers.delete(task.id);
    }
    if (controller.signal.aborted || runResult.stopped) {
      status = TaskStatus.Stopped;
      errorMsg = null;
      runResult.deliveryStatus ??= RunDeliveryStatus.NotRequested;
    }

    const finishedMs = this.now();
    const finishedIso = new Date(finishedMs).toISOString();
    const durationMs = Math.max(0, finishedMs - startedMs);

    const runRecord: ScheduledTaskRun = {
      id: runId, taskId: task.id,
      sessionId: runResult.sessionId ?? null,
      sessionKey: runResult.sessionKey ?? task.sessionKey ?? null,
      status, startedAt: startedIso, finishedAt: finishedIso, durationMs,
      error: errorMsg, summary: runResult.summary ?? null,
      deliveryError: runResult.deliveryError ?? null,
      deliveryStatus: runResult.deliveryStatus ?? (status === TaskStatus.Success && task.delivery.mode !== DeliveryMode.None
        ? RunDeliveryStatus.Delivered : RunDeliveryStatus.NotRequested),
      deliveryChannel: task.delivery.channel ?? null,
    };

    // Scheduled one-shot `at` tasks disable automatically after firing; a manual
    // `runNow` before a future `at` timestamp preserves `enabled` and its future
    // `nextRunAtMs`. Recurring tasks compute the next slot after completion.
    const latestTask = this.readTask(task.id);
    if (!latestTask) return runRecord;
    const expiresAtMs = task.state.waitingRun?.expiresAtMs ?? startedMs + WAIT_FOR_PREVIOUS_MS;
    const defer = runResult.blockedBeforeDispatch && status === TaskStatus.Error && !isManual
      && latestTask.enabled && latestTask.schedule.kind === ScheduleKind.At && expiresAtMs > finishedMs
      && this.taskScope(task.id) === scope && latestTask.state.nextRunAtMs === task.state.nextRunAtMs;
    let keepEnabled = latestTask.enabled;
    let nextRunAtMs: number | null = null;
    if (keepEnabled) {
      if (latestTask.schedule.kind === ScheduleKind.At) {
        if (defer) {
          nextRunAtMs = Math.min(expiresAtMs, finishedMs + CHECK_PREVIOUS_MS);
          runRecord.error = errorMsg = t('scheduledWaitingForPreviousRun');
        } else if (isManual || latestTask.state.nextRunAtMs !== task.state.nextRunAtMs) {
          const futureRunMs = computeNextRunAtMs(latestTask.schedule, finishedMs);
          keepEnabled = futureRunMs !== null;
          nextRunAtMs = futureRunMs;
        } else {
          keepEnabled = false;
          nextRunAtMs = null;
        }
      } else {
        nextRunAtMs = computeNextRunAtMs(latestTask.schedule, finishedMs);
      }
    }

    const deliveryFailed =
      status === TaskStatus.Success && hasRunDeliveryFailure(runRecord, latestTask.delivery);
    const updatedState: TaskState = {
      ...(defer ? { waitingRun: { id: runId, expiresAtMs, scope } } : {}),
      nextRunAtMs,
      lastRunAtMs: startedMs,
      lastStatus: status,
      lastError: errorMsg,
      lastDurationMs: durationMs,
      runningAtMs: null,
      consecutiveErrors: defer ? latestTask.state.consecutiveErrors
        : status === TaskStatus.Error ? latestTask.state.consecutiveErrors + 1 : 0,
      ...(deliveryFailed ? { lastDeliveryFailed: true } : {}),
    };
    const shouldDeleteAfterRun = Boolean(
      latestTask.schedule.kind === ScheduleKind.At
      && !isManual && latestTask.state.nextRunAtMs === task.state.nextRunAtMs
      && latestTask.schedule.deleteAfterRun === true
      && status === TaskStatus.Success
      && runRecord.deliveryStatus !== RunDeliveryStatus.NotDelivered
      && !runRecord.deliveryError,
    );
    const accessible = this.canAccess(task.id);
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE lobster_scheduled_task_runs
        SET session_id = @sessionId, session_key = @sessionKey, status = @status, finished_at = @finishedAt,
            duration_ms = @durationMs, error = @error, summary = @summary,
            delivery_error = @deliveryError, delivery_status = @deliveryStatus
        WHERE id = @id
      `).run(runRecord);
      if (shouldDeleteAfterRun) {
        this.db.prepare('DELETE FROM lobster_scheduled_tasks WHERE id = ?').run(task.id);
      } else {
        this.saveTaskState(latestTask, updatedState, finishedMs, keepEnabled);
      }
    })();
    if (accessible) {
      if (shouldDeleteAfterRun) {
        this.emit('refresh');
      } else {
        this.emit('statusUpdate', { taskId: task.id, state: updatedState, enabled: keepEnabled });
        this.emit('runUpdate', { run: { ...runRecord, taskName: latestTask.name } });
      }
    }
    return runRecord;
  }

  private saveTaskState(task: ScheduledTask, state: TaskState, nowMs: number, enabled = task.enabled): void {
    this.db
      .prepare('UPDATE lobster_scheduled_tasks SET enabled = ?, state_json = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, JSON.stringify(state), nextTaskUpdatedAt(task, nowMs), task.id);
  }

  private rowToTask(row: TaskRow): ScheduledTask {
    return {
      id: row.id,
      ...(row.creation_guard_version > 0 ? {} : { requiresOriginReview: true }),
      name: row.name,
      description: row.description,
      enabled: row.enabled === 1,
      schedule: JSON.parse(row.schedule_json) as Schedule,
      sessionTarget: row.session_target as SessionTarget,
      wakeMode: row.wake_mode as WakeMode,
      payload: JSON.parse(row.payload_json) as ScheduledTaskPayload,
      delivery: JSON.parse(row.delivery_json) as ScheduledTaskDelivery,
      agentId: row.agent_id,
      sessionKey: row.session_key,
      state: JSON.parse(row.state_json) as TaskState,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private rowToRun(row: RunRow): ScheduledTaskRun {
    return {
      id: row.id,
      taskId: row.task_id,
      sessionId: row.session_id,
      sessionKey: row.session_key,
      status: row.status as TaskStatus,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: row.duration_ms,
      error: row.error,
      summary: row.summary,
      deliveryError: row.delivery_error,
      deliveryStatus: row.delivery_status as RunDeliveryStatus | null,
      deliveryChannel: row.delivery_channel,
    };
  }
}
