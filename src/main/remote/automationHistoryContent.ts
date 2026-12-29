import { RunDeliveryStatus, TaskStatus } from '../../scheduledTask/constants';
import { AgentId } from '../../shared/agent';
import { HistoryKind } from '../../shared/remote/automationHistory';
import type { RemoteOwner } from '../../shared/remote/constants';
import { historyTable, imSelector } from './automationHistoryLedger';
import { payloadHash, sameOwner } from './canonical';
import { hasPendingLocalDeletion, RESTORED_IM_CLAIM_SOURCE } from './remoteCloudSyncPolicy';
import { remotePublicationAllowed, RemotePublicationKind } from './remotePublicationOrigins';
import type { RemoteStore } from './remoteStore';

export interface HistoryContext {
  owner: RemoteOwner;
  deviceId: string;
  targetId: string;
  connection: string;
  epoch: number;
  route: string;
  writable: boolean;
  followUp?: boolean;
  allowed(agent: string, session?: string): boolean;
}

export interface Origin {
  key: string;
  kind: HistoryKind;
  name: string;
  instance?: string;
  group?: boolean;
  agent: string;
  ref: string;
  source: string;
  anonymous: boolean;
  blocked: boolean;
  ambiguous?: boolean;
  personal?: boolean;
}

export interface HistoryPosition { id: string; at: string | number }

export interface HistoryContent {
  kind: HistoryKind;
  occurredAt: string;
  title: string;
  question: string;
  answer: string;
  status: string;
  deliveryFailed: boolean;
  partial: boolean;
}

export const historyScope = (ctx: HistoryContext) =>
  JSON.stringify([ctx.owner.userId, ctx.owner.scopeKey, ctx.targetId, ctx.deviceId]);

interface ScheduleRow { id: string; name: string; agent_id: string; session_key: string | null; delivery_json: string }
interface Mapping { id: string; title: string; agent: string; platform: string; chat: string; aliases: number }
interface Turn { id: string; session_id: string; content: string; created_at: number; sequence: number; request: string }
interface Run {
  task_id: string; session_id: string | null; status: string; started_at: string; finished_at: string;
  summary: string | null; delivery_status: string; delivery_error: string;
}

// Only export visible text. In particular, never serialize metadata, prompts, raw
// error strings, delivery instructions, references, file paths or signed URLs.
const SENSITIVE_URL_PARAM_RE = /(?:^|[_-])(?:token|sig|signature|secret|key|apikey|auth|credential|expires|session|password|passwd|pwd|cookie|sas)$|^x-(?:amz|oss|cos|goog)-|^(?:aws|oss)accesskeyid$/iu;
const PRIVATE_HOST_RE = /^(?:localhost|0\.0\.0\.0|\[::1\]|::1|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/iu;
const URL_OR_LOCAL_PATH_RE = /(https?:\/\/[^\s)\]>'"）]+)|(file:\/\/[^\s)\]>'"）]+)|((?:^|[\s([：:]))(?:[a-z]:[\\/]|~?\/)[^\s)\]]+/gimu;

function isSensitiveHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password || PRIVATE_HOST_RE.test(parsed.hostname)) return true;
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_URL_PARAM_RE.test(key)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function shareText(value: string | null, max = 12000): string {
  return (value ?? '').slice(0, 60000)
    .split(/Quoted Feishu messages \(reference material\):/iu)[0]
    .replace(/<(think|thinking|analysis|tool_call|tool_result)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/giu, '')
    .replace(URL_OR_LOCAL_PATH_RE, (match, httpUrl: string | undefined, _fileUrl: string | undefined, prefix: string | undefined) => {
      if (httpUrl) return isSensitiveHttpUrl(httpUrl) ? '…' : match;
      return `${prefix ?? ''}…`;
    })
    .replace(/^.*(?:MEDIA:|\[\[reply_to|webhook|authorization:|bearer\s+|api[_-]?key|password|secret|token[=:]|sk-[\w-]{10,}|(?:open|chat|sender|user)[_-]?id[=:]|(?:ou|oc|om)_[\w-]{8,}).*$/gimu, '…')
    .trim().slice(0, max).replace(/[\uD800-\uDBFF]$/u, '');
}

export class HistoryContentReader {
  constructor(readonly store: RemoteStore, readonly ctx: HistoryContext) {}
  private get db() { return this.store.db; }

  private pristine(kind: string, id: string): boolean {
    const origin = this.db.prepare('SELECT * FROM remote_publication_origins WHERE kind=? AND local_id=?')
      .get(kind, id) as { route: string; data_space_id: string; owner_user_id: string; owner_scope_key: string } | undefined;
    if (origin && (origin.route === '' || origin.owner_user_id !== null || origin.owner_scope_key !== null || origin.data_space_id !== null
      || origin.route && origin.route !== this.ctx.route)) return false;
    if (kind === RemotePublicationKind.Source) return !this.db.prepare('SELECT 1 FROM remote_source_owner WHERE source_id=?').get(id);
    if (this.store.ownershipRecord(id) || this.store.sync(id) || this.store.get(`import:${id}`) || this.store.get(`executionSource:${id}`)) return false;
    for (const table of ['remote_object_state', 'remote_outbox', 'remote_projection_publications', 'remote_projection', 'local_execution_origin']) {
      if (historyTable(this.db, table) && this.db.prepare(`SELECT 1 FROM ${table} WHERE session_id=?`).get(id)) return false;
    }
    return !(historyTable(this.db, 'remote_sync_admission_evidence')
      && this.db.prepare('SELECT 1 FROM remote_sync_admission_evidence WHERE row_key=?').get(id));
  }

  private validSession(origin: Origin, session: string): boolean {
    const { owner, targetId } = this.ctx;
    const row = this.db.prepare(`SELECT scheduled_task_id,agent_id,parent_session_id FROM cowork_sessions WHERE id=?`)
      .get(session) as { scheduled_task_id?: string; agent_id?: string; parent_session_id?: string } | undefined;
    if (!row || row.parent_session_id || (row.agent_id || AgentId.Main) !== origin.agent
      || (origin.kind === HistoryKind.Scheduled ? row.scheduled_task_id !== origin.ref : !!row.scheduled_task_id)
      || !this.ctx.allowed(origin.agent, session) || hasPendingLocalDeletion(this.db, session)
      || this.store.sync(session)?.migration_frozen) return false;
    this.store.assertNoDeletionEffect(session);
    if (origin.anonymous) return this.pristine(RemotePublicationKind.Session, session);
    const binding = this.store.ownershipRecord(session);
    const evidence = this.store.get<{ sourceId: string; ownerHash: string }>(`executionSource:${session}`);
    return binding?.ownership_status === 'confirmed' && binding.source !== RESTORED_IM_CLAIM_SOURCE
      && sameOwner(this.store.owner(session), owner)
      && (!evidence || (evidence.sourceId === origin.source && evidence.ownerHash === payloadHash(owner)))
      && remotePublicationAllowed(this.db, RemotePublicationKind.Session, session, owner, targetId);
  }

  private check(origin: Origin): boolean {
    const { owner, targetId } = this.ctx;
    const bound = this.store.sourceOwner(origin.source);
    origin.anonymous = !bound;
    if (bound && !sameOwner(owner, bound) || !this.ctx.allowed(origin.agent)) return false;
    if (!remotePublicationAllowed(this.db, RemotePublicationKind.Agent, origin.agent, owner, targetId)) return false;
    if (bound ? !remotePublicationAllowed(this.db, RemotePublicationKind.Source, origin.source, owner, targetId)
      : !this.pristine(RemotePublicationKind.Source, origin.source)) return false;
    if (origin.kind === HistoryKind.Im) return this.validSession(origin, origin.ref);
    if (!origin.anonymous) return true;
    // A local-only claim may not bridge archived conversations with different owners.
    const sessions = this.db.prepare(`SELECT id FROM cowork_sessions WHERE scheduled_task_id=?
      UNION SELECT session_id AS id FROM lobster_scheduled_task_runs WHERE task_id=? AND session_id IS NOT NULL`)
      .all(origin.ref, origin.ref) as { id: string }[];
    return sessions.every(row => this.validSession(origin, row.id));
  }

  /** Phone access additionally requires explicit ownership of every associated session. */
  allowsSchedule(taskId: string, agent: string): boolean {
    const origin: Origin = { kind: HistoryKind.Scheduled, key: '', ref: taskId, source: 'cron:' + taskId,
      agent, name: '', blocked: true, anonymous: false };
    if (!sameOwner(this.ctx.owner, this.store.sourceOwner(origin.source))
      || !this.store.canUseSource(origin.source, this.ctx.owner) || !this.check(origin) || origin.anonymous) return false;
    const rows = this.db.prepare(`SELECT id FROM cowork_sessions WHERE scheduled_task_id=?
      UNION SELECT session_id AS id FROM lobster_scheduled_task_runs WHERE task_id=? AND session_id IS NOT NULL`)
      .all(taskId, taskId) as { id: string }[];
    return rows.every(row => this.validSession(origin, row.id));
  }

  sources(ref?: string): Origin[] {
    const result: Origin[] = [];
    const add = (item: Origin) => {
      try {
        if (!this.store.canUseSource(item.source, this.ctx.owner) || !this.ctx.allowed(item.agent)) return;
        if (item.kind === HistoryKind.Im) this.store.assertActor(item.ref, this.ctx.owner);
        item.blocked = !this.check(item);
        result.push(item);
      } catch { /* Corrupt or inaccessible ownership must not disclose the title. */ }
    };
    if (historyTable(this.db, 'lobster_scheduled_tasks')) {
      const tasks = this.db.prepare('SELECT id,name,agent_id,session_key,delivery_json FROM lobster_scheduled_tasks'
        + (ref ? ' WHERE id=?' : '')).all(...(ref ? [ref] : [])) as ScheduleRow[];
      for (const task of tasks) {
        const agent = task.agent_id || AgentId.Main;
        let personal = false;
        try {
          const delivery = JSON.parse(task.delivery_json);
          personal = !task.session_key && delivery.mode === 'none' && !delivery.channel && !delivery.to;
        } catch { continue; }
        add({ key: payloadHash([HistoryKind.Scheduled, task.id, agent, task.session_key, task.delivery_json]),
          ref: task.id, name: task.name, kind: HistoryKind.Scheduled, agent, source: 'cron:' + task.id,
          blocked: true, anonymous: false, personal });
      }
    }
    if (historyTable(this.db, 'im_session_origins')) {
      const mappings = this.db.prepare(`SELECT m.cowork_session_id AS id,s.title,m.platform,m.agent_id AS agent,
        m.im_conversation_id AS chat,(SELECT count(*) FROM im_session_mappings x WHERE x.cowork_session_id=s.id) AS aliases
        FROM im_session_mappings m JOIN cowork_sessions s ON s.id=m.cowork_session_id ${ref ? 'WHERE s.id=?' : ''}`)
        .all(...(ref ? [ref] : [])) as Mapping[];
      for (const row of mappings) {
        const key = imSelector(this.db, row.id, row.platform, row.chat, row.agent);
        const turn = this.db.prepare('SELECT group_chat FROM im_history_turns WHERE selector=? LIMIT 1').get(key) as { group_chat: number } | undefined;
        if (row.aliases > 1 && !turn) continue;
        const source = 'im:' + (row.platform.includes(':') ? row.platform : row.platform + ':default');
        add({ key, ref: row.id, name: row.title, instance: row.platform, agent: row.agent, kind: HistoryKind.Im,
          group: turn ? !!turn.group_chat : /group|topic|thread/iu.test(row.chat), source, blocked: true, anonymous: false, ambiguous: row.aliases > 1 });
      }
    }
    return result;
  }

  candidates(origin: Origin, from: number, until: number, limit: number, before?: HistoryPosition): HistoryPosition[] {
    const scheduled = origin.kind === HistoryKind.Scheduled;
    const time = scheduled ? 'started_at' : 'created_at';
    const source = scheduled
      ? `lobster_scheduled_task_runs WHERE task_id=? AND status<>'${TaskStatus.Running}'`
      : "cowork_messages WHERE session_id=? AND type='user'";
    const query = `SELECT id,${time} AS at FROM ${source} AND ${time} BETWEEN ? AND ?
      ${before ? `AND (${time},id)<(?,?)` : ''} ORDER BY ${time} DESC,id DESC LIMIT ?`;
    return this.db.prepare(query).all(origin.ref, scheduled ? new Date(from).toISOString() : from,
      scheduled ? new Date(until).toISOString() : until, ...(before ? [before.at, before.id] : []), limit) as HistoryPosition[];
  }

  read(origin: Origin, id: string): { content: HistoryContent; session: string | null; answerId?: string } | null {
    if (origin.blocked) return null;
    if (origin.anonymous && this.db.prepare(`SELECT 1 FROM automation_history_claims
        WHERE kind=? AND local_id=? AND scope<>?`).get(origin.kind, id, historyScope(this.ctx))) return null;
    if (origin.kind === HistoryKind.Scheduled) {
      const run = this.db.prepare('SELECT * FROM lobster_scheduled_task_runs WHERE task_id=? AND id=?').get(origin.ref, id) as Run | undefined;
      if (!run || !run.finished_at || run.status === TaskStatus.Running
        || (run.session_id && !this.validSession(origin, run.session_id))) return null;
      const { answer, answerId } = scheduledReport(this.store, id, run);
      return { session: run.session_id, ...(answerId ? { answerId } : {}), content: {
        kind: origin.kind, title: shareText(origin.name, 140), status: run.status, occurredAt: run.started_at,
        deliveryFailed: !!run.delivery_error || run.delivery_status === RunDeliveryStatus.NotDelivered,
        question: '', answer, partial: !answer || answer.length >= 12000,
      } };
    }
    if (!this.validSession(origin, origin.ref)) return null;
    const user = this.db.prepare(`SELECT id,session_id,content,created_at,sequence,
      CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.requestId') END AS request
      FROM cowork_messages WHERE id=? AND session_id=? AND type='user'`).get(id, origin.ref) as Turn | undefined;
    if (!user) return null;
    const proof = this.db.prepare('SELECT * FROM im_history_turns WHERE user_id=?').get(id) as {
      selector: string; question_length: number; question_hash: string; text_ranges: string; answer_id: string; started: number;
    } | undefined;
    let question = user.content;
    if (proof) {
      question = question.slice(0, proof.question_length);
      if (proof.selector !== origin.key || proof.question_hash !== payloadHash(question)) return null;
      try {
        const ranges = JSON.parse(proof.text_ranges) as [number, number][];
        if (!Array.isArray(ranges) || ranges.some(([start, end]) => !Number.isSafeInteger(start)
          || !Number.isSafeInteger(end) || start < 0 || start > end || end > question.length)) return null;
        question = ranges.map(([start, end]) => question.slice(start, end)).join('\n');
      } catch { return null; }
    } else {
      if (origin.ambiguous || origin.group || origin.anonymous || !user.request || !this.db.prepare(
        'SELECT 1 FROM im_session_origins WHERE session_id=? AND generation=1').get(origin.ref)
        || !this.db.prepare(`SELECT 1 FROM local_execution_origin
        WHERE session_id=? AND origin='im' AND owner_hash=? AND json_valid(evidence_json)
        AND json_extract(evidence_json,'$.sourceId')=? AND json_extract(evidence_json,'$.gatewayRunId')=?`)
        .get(origin.ref, payloadHash(this.ctx.owner), origin.source, user.request)) return null;
    }
    const reply = finalReply(this.store, origin.ref, user.sequence);
    if (!reply || proof && proof.answer_id !== reply.id) return null;
    const answer = shareText(reply.content);
    if (!answer) return null;
    return { session: origin.ref, answerId: reply.id, content: {
      kind: origin.kind, title: origin.instance!.split(':')[0].slice(0, 60), status: TaskStatus.Success,
      occurredAt: new Date(user.created_at).toISOString(), question: shareText(question, 4000), answer,
      deliveryFailed: false, partial: answer.length >= 12000 || question.length > 4000,
    } };
  }
}

export function scheduledReport(store: RemoteStore, id: string, run: Pick<Run, 'session_id' | 'status' | 'summary'>) {
  // Use only the exact request's final answer or the scheduler's own summary.
  let answer = run.status === TaskStatus.Success ? shareText(run.summary) : '';
  let answerId: string | undefined;
  if (run.session_id && run.status === TaskStatus.Success) {
    const anchor = store.db.prepare(`SELECT sequence FROM cowork_messages WHERE session_id=? AND type='user'
      AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.requestId') END=? LIMIT 2`)
      .all(run.session_id, id) as { sequence: number }[];
    if (anchor.length === 1) {
      const reply = finalReply(store, run.session_id, anchor[0].sequence);
      if (reply) { answerId = reply.id; answer = shareText(reply.content) || answer; }
    }
  }
  return { answer, answerId };
}

function finalReply(store: RemoteStore, session: string, sequence: number) {
  return store.db.prepare(`SELECT id,content FROM cowork_messages WHERE session_id=? AND type='assistant'
    AND sequence>? AND sequence<COALESCE((SELECT MIN(sequence) FROM cowork_messages
      WHERE session_id=? AND type='user' AND sequence>?),9223372036854775807)
    AND TRIM(content)<>'' AND (metadata IS NULL OR (json_valid(metadata) AND COALESCE(json_extract(metadata,'$.isThinking'),0)=0))
    ORDER BY sequence DESC LIMIT 1`).get(session, sequence, session, sequence) as { id: string; content: string } | undefined;
}
