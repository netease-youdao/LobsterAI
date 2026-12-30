import type Database from 'better-sqlite3';

import { OpenClawCronRunMetadataKey } from '../../shared/cowork/openclawCronSessionKey';
import { RemoteTaskCredits } from '../../shared/remote/taskCredits';
import { stableJson } from './canonical';
import { replaceCoreTrigger } from './remoteCoreTriggers';
import { initializeHistoryDiscovery } from './remoteHistoryDiscovery';
import { questionSessionSql, questionStatusSql } from './remoteQuestionEvidence';
import { ReplyModelMetadataBytes } from './remoteReplyModel';
import { truncateRedactedChars } from './remoteReplyProjection';
import { fitExpertSessionPreview, syncedSessionTitle } from './remoteSessionPreview';
import type { ProjectionRecord, RemoteRun, RemoteStore } from './remoteStore';

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const sourceTool = (ref: string): string => `COALESCE(CASE WHEN json_valid(${ref}.metadata)
  THEN COALESCE(json_extract(${ref}.metadata,'$.toolUseId'),json_extract(${ref}.metadata,'$.toolCallId')) END,${ref}.id)`;

// An unresolved dependency (both IDs NULL) invalidates the whole affected session.
// Unknown metadata cannot prove independence. The projection reader still owns all authorization.
function invalidateAttribution(dependencies: string): string {
  const affected = `FROM (${dependencies}) d JOIN cowork_messages m ON m.session_id=d.session_id
    WHERE CASE WHEN d.run_id IS NULL AND d.command_id IS NULL THEN 1
      WHEN m.metadata IS NULL THEN 0
      WHEN octet_length(m.metadata)>${ReplyModelMetadataBytes} OR NOT json_valid(m.metadata) THEN 1
      WHEN d.run_id IS NOT NULL THEN json_extract(m.metadata,'$.remoteRunId')=d.run_id
      ELSE json_extract(m.metadata,'$.remoteCommandId')=d.command_id END`;
  return `UPDATE remote_live_revisions SET revision=revision+1 WHERE deleted=0 AND (session_id,object_id) IN (
      SELECT m.session_id,m.id ${affected});
    UPDATE remote_live_tools SET revision=revision+1 WHERE (session_id,tool_id) IN (
      SELECT m.session_id,${sourceTool('m')} ${affected} AND m.type IN ('tool_use','tool_result'));`;
}

/** Durable source versions and deletion identities belong to the core commit; cloud projection revisions are separate. */
export function initializeAvailabilitySource(db: Database.Database): void {
  db.transaction(() => {
  db.exec(`CREATE TABLE IF NOT EXISTS remote_live_revisions(
    session_id TEXT NOT NULL, object_id TEXT NOT NULL, revision INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(session_id,object_id));
    CREATE TABLE IF NOT EXISTS remote_live_tools(session_id TEXT NOT NULL,tool_id TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(session_id,tool_id));
    CREATE TABLE IF NOT EXISTS remote_control_revisions(session_id TEXT PRIMARY KEY,revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS remote_control_pending(session_id TEXT NOT NULL,object_key TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(session_id,object_key));
    CREATE INDEX IF NOT EXISTS idx_remote_live_revision_session ON remote_live_revisions(session_id,revision,object_id);
    CREATE INDEX IF NOT EXISTS idx_remote_live_deleted ON remote_live_revisions(session_id,object_id) WHERE deleted=1;
    CREATE INDEX IF NOT EXISTS idx_remote_message_model_turn ON cowork_messages(session_id,type,sequence);
    CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_sequence ON cowork_messages(session_id,sequence DESC);`);
  initializeHistoryDiscovery(db);
  const messageColumns = new Set(db.prepare('PRAGMA table_info(cowork_messages)').all().map(row => (row as { name: string }).name));
  const sourceColumns = ['id', 'session_id', 'type', 'content', 'metadata', 'created_at', 'sequence'];
  const messageChanged = sourceColumns.every(column => messageColumns.has(column))
    ? sourceColumns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ') : '1';
  // Only the delivery state, result and ACK fields may vary. History and live
  // attribution read the inbox target, and the credit reader also enforces a
  // byte limit. Fall back to full invalidation for unbound or oversized rows.
  const withoutAck = (ref: string) => `json_remove(${ref}.value,'$.state','$.result','$.command.status',
    '$.command.statusVersion','$.command.updatedAt','$.command.result','$.command.error','$.command.claimUntil','$.command.claimToken','$.command.claimId')`;
  const liveAttributionChanged = `CASE WHEN OLD.key=NEW.key AND NEW.key GLOB 'inbox:*'
      AND octet_length(OLD.value)<=${RemoteTaskCredits.MetadataBytes} AND octet_length(NEW.value)<=${RemoteTaskCredits.MetadataBytes}
      AND json_valid(OLD.value) AND json_valid(NEW.value)
    THEN CASE WHEN json_type(NEW.value,'$.targetId')='text' AND json_type(NEW.value,'$.localSessionId')='text'
        AND length(json_extract(NEW.value,'$.targetId'))>0 AND length(json_extract(NEW.value,'$.localSessionId'))>0
      THEN ${withoutAck('OLD')} IS NOT ${withoutAck('NEW')} ELSE 1 END
    ELSE 1 END`;
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    const ref = operation === 'DELETE' ? 'OLD' : 'NEW';
    const refs = operation === 'UPDATE' ? ['OLD', 'NEW'] : [ref];
    // A native run may resolve its preset after its assistant message is already
    // published. Version only the dependent display objects in that exact turn.
    const modelFields = ['modelPresetId', 'remoteRunId',
      OpenClawCronRunMetadataKey.SessionKey, OpenClawCronRunMetadataKey.EntryIndex];
    const modelValue = (value: string, field: string): string => `CASE WHEN octet_length(${value}.metadata)<=${ReplyModelMetadataBytes}
      THEN CASE WHEN json_valid(${value}.metadata) THEN json_extract(${value}.metadata,'$.${field}') END END`;
    const modelChanged = operation === 'UPDATE' ? `AND (OLD.session_id IS NOT NEW.session_id OR OLD.sequence IS NOT NEW.sequence
      OR OLD.type IS NOT NEW.type OR ${modelFields.map(field => `(${modelValue('OLD', field)}) IS NOT (${modelValue('NEW', field)})`).join(' OR ')})` : '';
    replaceCoreTrigger(db, `CREATE TRIGGER remote_reply_model_user_${operation.toLowerCase()} AFTER ${operation} ON cowork_messages
      WHEN (${refs.map(value => `${value}.type='user'`).join(' OR ')}) ${modelChanged} BEGIN
      UPDATE remote_live_revisions SET revision=revision+1 WHERE deleted=0 AND (session_id,object_id) IN (
        ${refs.map(value => `SELECT m.session_id,m.id FROM cowork_messages m WHERE ${value}.type='user' AND m.type='assistant'
          AND m.session_id=${value}.session_id AND m.sequence>${value}.sequence
          AND m.sequence<COALESCE((SELECT MIN(u.sequence) FROM cowork_messages u WHERE u.session_id=${value}.session_id
            AND u.type='user' AND u.sequence>${value}.sequence),9223372036854775807)`).join(' UNION ')}
      ); END;`);
    const dependencies = refs.map(value => `SELECT substr(${value}.key,19) AS session_id,NULL AS run_id,NULL AS command_id
        WHERE ${value}.key GLOB 'syncTargetHistory:*'
      UNION SELECT session_id,run_id,NULL FROM local_execution_origin WHERE ${value}.key GLOB 'runPublished:*' AND run_id=substr(${value}.key,14)
      UNION SELECT COALESCE(json_extract(${value}.value,'$.localSessionId'),
        (SELECT local_id FROM remote_sync WHERE session_id=json_extract(${value}.value,'$.remoteSessionId') LIMIT 1)),NULL,
        CASE WHEN octet_length(${value}.value)<=${RemoteTaskCredits.MetadataBytes}
          AND json_type(${value}.value,'$.command.commandId')='text' AND length(json_extract(${value}.value,'$.command.commandId'))>0
          AND ${value}.key IN ('inbox:'||json_extract(${value}.value,'$.command.commandId'),
            'inbox:'||json_extract(${value}.value,'$.targetId')||':'||json_extract(${value}.value,'$.command.commandId'))
          THEN json_extract(${value}.value,'$.command.commandId') END
        WHERE ${value}.key GLOB 'inbox:*' AND json_valid(${value}.value)`).join(' UNION ');
    const attributionSessions = `SELECT session_id FROM (${dependencies})`;
    replaceCoreTrigger(db, `CREATE TRIGGER remote_usage_state_${operation.toLowerCase()} AFTER ${operation} ON remote_state
      WHEN (${refs.map(value => `${value}.key GLOB 'syncTargetHistory:*' OR ${value}.key GLOB 'runPublished:*' OR ${value}.key GLOB 'inbox:*'`).join(' OR ')})
      ${operation === 'UPDATE' ? 'AND (OLD.key IS NOT NEW.key OR OLD.value IS NOT NEW.value)' : ''} BEGIN
      UPDATE remote_session_revisions SET revision=revision+1 WHERE session_id IN (${attributionSessions});
      UPDATE remote_control_revisions SET revision=revision+1 WHERE session_id IN (${attributionSessions});
      ${invalidateAttribution(operation === 'UPDATE' ? `SELECT * FROM (${dependencies}) WHERE ${liveAttributionChanged}` : dependencies)}
    END;`);

    replaceCoreTrigger(db, `CREATE TRIGGER remote_usage_origin_${operation.toLowerCase()} AFTER ${operation} ON local_execution_origin
      ${operation === 'UPDATE' ? 'WHEN OLD.session_id IS NOT NEW.session_id OR OLD.run_id IS NOT NEW.run_id OR OLD.owner_hash IS NOT NEW.owner_hash' : ''} BEGIN
      UPDATE remote_session_revisions SET revision=revision+1 WHERE session_id IN (${refs.map(value => `${value}.session_id`).join(',')});
      UPDATE remote_control_revisions SET revision=revision+1 WHERE session_id IN (${refs.map(value => `${value}.session_id`).join(',')});
      ${invalidateAttribution(refs.map(value => `SELECT ${value}.session_id AS session_id,${value}.run_id AS run_id,NULL AS command_id`).join(' UNION '))}
    END;`);
    const changed = operation === 'UPDATE' ? `WHEN ${messageChanged}` : '';
    replaceCoreTrigger(db, `CREATE TRIGGER remote_usage_${operation.toLowerCase()} AFTER ${operation} ON cowork_messages ${changed} BEGIN
      INSERT INTO remote_control_revisions ${refs.map(value => `SELECT ${value}.session_id,1 WHERE ${value}.type='user'`).join(' UNION ')}
      ON CONFLICT(session_id) DO UPDATE SET revision=revision+1; END;`);
    // A tool may have moved, been unpaired or changed type. Deduplicate OLD/NEW if they still identify one tool.
    replaceCoreTrigger(db, `CREATE TRIGGER remote_live_tool_${operation.toLowerCase()} AFTER ${operation} ON cowork_messages ${changed} BEGIN
      INSERT INTO remote_live_tools ${refs.map(value => `SELECT ${value}.session_id,${sourceTool(value)},1
        WHERE ${value}.type IN ('tool_use','tool_result')`).join(' UNION ')}
      ON CONFLICT(session_id,tool_id) DO UPDATE SET revision=revision+1; END;`);
    const oldRemoved = operation === 'UPDATE' ? '(OLD.session_id IS NOT NEW.session_id OR OLD.id IS NOT NEW.id)' : '1';
    replaceCoreTrigger(db, `CREATE TRIGGER remote_live_message_${operation.toLowerCase()} AFTER ${operation} ON cowork_messages ${changed} BEGIN
      ${operation === 'INSERT' ? '' : `INSERT INTO remote_live_revisions SELECT OLD.session_id,OLD.id,1,1 WHERE ${oldRemoved}
        ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1,deleted=1;
        INSERT INTO remote_control_revisions SELECT OLD.session_id,1 WHERE ${oldRemoved}
        ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
        INSERT INTO remote_control_pending SELECT OLD.session_id,'message.deleted:'||OLD.id,revision FROM remote_control_revisions
        WHERE session_id=OLD.session_id AND ${oldRemoved} ON CONFLICT(session_id,object_key) DO UPDATE SET revision=excluded.revision;`}
      ${operation === 'DELETE' ? '' : `INSERT INTO remote_live_revisions VALUES(NEW.session_id,NEW.id,1,0)
        ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1,deleted=0;
        DELETE FROM remote_control_pending WHERE session_id=NEW.session_id AND object_key='message.deleted:'||NEW.id;`}
    END;`);
    replaceCoreTrigger(db, `CREATE TRIGGER remote_control_session_${operation.toLowerCase()} AFTER ${operation} ON cowork_sessions BEGIN
      INSERT INTO remote_control_revisions VALUES(${ref}.id,1)
      ON CONFLICT(session_id) DO UPDATE SET revision=revision+1; END;`);
  }
  })();
}
/** Derived membership only: original messages plus durable object/tool revisions remain in core. */
export function initializeAvailabilityProjectionSources(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS remote_live_tool_sources(session_id TEXT NOT NULL,message_id TEXT NOT NULL,tool_id TEXT NOT NULL,PRIMARY KEY(session_id,message_id));
    CREATE INDEX IF NOT EXISTS idx_remote_live_tool_sources ON remote_live_tool_sources(session_id,tool_id,message_id);`);
  if ((db.prepare("SELECT type FROM sqlite_master WHERE name='remote_live_tool_sources'").get() as { type: string } | undefined)?.type !== 'table')
    throw new Error('REMOTE_AVAILABILITY_DERIVED_SCHEMA_INVALID');
}
export function touchAvailabilityControl(db: Database.Database, sessionId: string): void {
  db.prepare('INSERT INTO remote_control_revisions VALUES(?,1) ON CONFLICT(session_id) DO UPDATE SET revision=revision+1').run(sessionId);
}
export function touchAvailabilityMessage(db: Database.Database, sessionId: string, messageId: string): void {
  db.prepare(`INSERT INTO remote_live_revisions(session_id,object_id,revision,deleted)
    SELECT session_id,id,1,0 FROM cowork_messages WHERE session_id=? AND id=?
    ON CONFLICT(session_id,object_id) DO UPDATE SET revision=revision+1`).run(sessionId,messageId);
}
export function markAvailabilityControl(db: Database.Database, sessionId: string, objectKey: string): void {
  db.prepare(`INSERT INTO remote_control_pending SELECT ?,?,revision FROM remote_control_revisions WHERE session_id=?
    ON CONFLICT(session_id,object_key) DO UPDATE SET revision=excluded.revision`).run(sessionId, objectKey, sessionId);
}
export interface ControlSnapshot { revision: string; records: ProjectionRecord[]; hash: string }
/** Only private control facts are read here. A poisoned projection/outbox cannot poison this checkpoint. */
export function availabilityControlSnapshot(store: RemoteStore, localId: string, pendingRunIds: string[] = [], includeDirtyRuns = true, required: { approvalIds?: string[]; questionIds?: string[]; deletedMessageIds?: string[] } = {}, options: { incremental?: boolean; paged?: boolean } = {}): ControlSnapshot {
  return store.db.transaction(() => {
    let capturedBytes = 0;
    const boundedState = (key: string, maxBytes = 32 * 1024, countTowardsWire = true): void => {
      const header = store.db.prepare('SELECT octet_length(value) AS bytes FROM remote_state WHERE key=?').get(key) as { bytes: number } | undefined;
      const bytes = header?.bytes || 0;
      if (countTowardsWire) capturedBytes += bytes;
      if (bytes > maxBytes || capturedBytes > 1024 * 1024) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    };
    const session = store.db.prepare(`SELECT substr(title,1,128) AS title,created_at,updated_at,status,
      ${store.projectedPermissionDefault ? 'permission_preset,' : ''}
      ${store.hasForkParentColumn ? 'parent_session_id' : 'NULL'} AS parent_session_id FROM cowork_sessions WHERE id=?`).get(localId) as Record<string, any> | undefined;
    if (!session) throw new Error('REMOTE_CONTROL_CORE_SESSION_MISSING');
    const binding = store.controlBinding(localId);
    if (!binding || store.isSyncClosed(localId)) throw new Error('REMOTE_CONTROL_CORE_SESSION_CLOSED');
    // Local-only foreign-run filter never enters wire payloads; allow up to 1 MiB so long-lived sessions stay controllable.
    boundedState(`syncTargetHistory:${localId}`, 1024 * 1024, false);
    for (const key of ['run','origin','workspace','inputModel','inputFence','deletionGuard']) boundedState(`${key}:${localId}`);
    const targetHistory = store.get<{ runIds: string[] }>(`syncTargetHistory:${localId}`);
    const foreignRuns = new Set(targetHistory?.runIds || []);
    const visible = (runId: string): boolean => !foreignRuns.has(runId) && store.get<boolean>(`runPublished:${runId}`) !== false;
    const current = store.run(localId);
    const run = current && visible(current.runId) ? current : null;
    const controlVersion = store.controlVersion(localId);
    const pending = store.db.prepare(`SELECT object_key FROM remote_control_pending WHERE session_id=? ORDER BY revision,object_key LIMIT ${options.incremental ? 16 : 65}`).all(localId) as Array<{ object_key: string }>;
    const pendingRuns = pending.filter(item => item.object_key.startsWith('run.updated:')).map(item => item.object_key.slice('run.updated:'.length));
    pendingRunIds = [...new Set([...pendingRunIds, ...(includeDirtyRuns ? pendingRuns.slice(0,8) : [])])].filter(visible);
    const decisionChanges = includeDirtyRuns ? pending : [];
    const requiredApprovals = [...new Set([...(required.approvalIds || []), ...decisionChanges.filter(item => item.object_key.startsWith('approval.updated:')).map(item => item.object_key.slice('approval.updated:'.length))])];
    const requiredQuestions = [...new Set([...(required.questionIds || []), ...decisionChanges.filter(item => item.object_key.startsWith('question.updated:')).map(item => item.object_key.slice('question.updated:'.length))])];
    const limit = 65;
    const decisionRows = (kind: string, ids: string[]): Array<Record<string, any>> => {
      if (ids.length > 64) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
      const prefix = `${kind}:${localId}:`;
      const rows = store.db.prepare(`SELECT key,octet_length(value) AS bytes FROM remote_state WHERE key>=? AND key<?
        AND (key IN (SELECT ?||value FROM json_each(?)) ${options.incremental ? '' : "OR CASE WHEN octet_length(value)>1048576 THEN 1 WHEN json_valid(value) THEN json_extract(value,'$.status')='pending' ELSE 1 END"})
        ORDER BY key LIMIT ?`).all(prefix, `${prefix}\uffff`, prefix, JSON.stringify(ids), limit) as Array<{ key: string; bytes: number }>;
      capturedBytes += rows.reduce((sum, row) => sum + row.bytes, 0);
      if (rows.length > 64 || rows.some(row => row.bytes > 32768) || capturedBytes > 1024 * 1024) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
      return rows.map(row => JSON.parse((store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(row.key) as { value: string }).value) as Record<string, any>);
    };
    const approvalRows = decisionRows('approval', requiredApprovals);
    const approvals = approvalRows.filter(item => visible(item.runId));
    const publicQuestions = decisionRows('question', requiredQuestions);
    const questionIds = [...new Set([...requiredQuestions, ...publicQuestions.map(item => String(item.questionId))])];
    if (!store.questionEvidenceHealthy(localId)) throw new Error('REMOTE_CONTROL_DECISION_EVIDENCE_MISSING');
    if (!options.incremental) {
      const privateRows = store.db.prepare(`SELECT json_extract(value,'$.state.questionId') AS id FROM remote_state
        WHERE key>='questionDecision:' AND key<'questionDecision;'
          AND ${questionSessionSql}=? AND ${questionStatusSql}='pending' LIMIT ?`)
        .all(localId, limit) as Array<{ id: string }>;
      questionIds.push(...privateRows.map(item => item.id).filter(id => !questionIds.includes(id)));
    }
    if (questionIds.length > 64 || pendingRunIds.length > 64) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    const questionRows: ReturnType<RemoteStore['questionStates']> = [];
    for (let offset = 0; offset < questionIds.length; offset += 64)
      questionRows.push(...store.questionStates(localId, undefined, questionIds.slice(offset, offset + 64)));
    // A valid foreign decision is historical evidence, not a missing current-target decision.
    // Still require the original row: absence cannot be explained by a guessed foreign origin.
    if ((required.approvalIds || []).some(id => !approvalRows.some(item => item.approvalId === id))
      || (required.questionIds || []).some(id => !questionRows.some(item => item.questionId === id))) throw new Error('REMOTE_CONTROL_DECISION_EVIDENCE_MISSING');
    const questions = questionRows.filter(item => visible(item.runId));
    const neededRuns = new Set([...pendingRunIds, ...approvals.map(item => item.runId), ...questions.map(item => item.runId)]);
    if (run) neededRuns.add(run.runId);
    const runs = new Map<string, RemoteRun>();
    if (run) runs.set(run.runId, run);
    for (const runId of neededRuns) {
      if (!runs.has(runId)) {
        boundedState(`runHistory:${localId}:${runId}`);
        const historical = store.get<RemoteRun>(`runHistory:${localId}:${runId}`);
        if (!historical || !visible(runId)) throw new Error('REMOTE_CONTROL_CORE_RUN_MISSING');
        runs.set(runId, historical);
      }
    }
    // Refresh the independently persisted input version before sealing the core revision.
    const inputVersion = store.inputVersion(localId);
    const recent = store.db.prepare("SELECT substr(content,1,512) AS content FROM cowork_messages WHERE session_id=? AND type IN ('user','assistant') ORDER BY sequence DESC LIMIT 1").get(localId) as { content: string } | undefined;
    const summary = fitExpertSessionPreview({
      sessionId: binding.session_id, title: syncedSessionTitle(truncateRedactedChars(String(session.title || ''), 128), Boolean(session.parent_session_id?.trim())), origin: store.get(`origin:${localId}`) || 'desktop',
      workspaceId: store.get(`workspace:${localId}`), preview: truncateRedactedChars(recent?.content || '', 512), createdAt: new Date(session.created_at).toISOString(),
      updatedAt: new Date(session.updated_at).toISOString(), localStatus: session.status, controlVersion, run,
      ...(store.currentTaskUsage(localId) ? { taskUsage: store.currentTaskUsage(localId) } : {}),
      agent: store.currentAgentSummary(localId), deletionGuard: store.deletionGuard(localId), inputVersion, inputModel: store.get(`inputModel:${localId}`),
      ...(store.projectedPermissionDefault ? { permissionPreset: session.permission_preset || store.projectedPermissionDefault } : {}),
    });
    const records: ProjectionRecord[] = [{ eventType: 'session.upsert', payload: { session: summary } }];
    // Closed decisions precede terminal runs. Pending decisions follow introduction of their run.
    const decisions: ProjectionRecord[] = approvals.map(item => {
      const { pendingDecision: _pending, ...approval } = item;
      return { eventType: 'approval.updated', payload: { approval, controlVersion } };
    });
    decisions.push(...questions.map(question => ({ eventType: 'question.updated', payload: { question, controlVersion } })));
    for (const item of runs.values()) if (!terminal.has(item.status)) records.push({ eventType: 'run.updated', payload: { run: item, controlVersion } });
    records.push(...decisions);
    for (const item of runs.values()) if (terminal.has(item.status)) records.push({ eventType: 'run.updated', payload: { run: item, controlVersion } });
    const requiredDeletedIds = [...new Set(required.deletedMessageIds || [])];
    const deletedIds = [...new Set([...requiredDeletedIds, ...(options.incremental
      ? pending.filter(item => item.object_key.startsWith('message.deleted:')).map(item => item.object_key.slice('message.deleted:'.length)) : [])])];
    if (deletedIds.length > 64) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    const maxRecords = options.paged ? 4096 : 64;
    const deletedLimit = options.incremental
      ? deletedIds.length
      : includeDirtyRuns
        ? 24
        : Math.max(0, maxRecords - records.length);
    if (requiredDeletedIds.length > deletedLimit) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    const prioritizeRequired = !options.incremental && requiredDeletedIds.length > 0;
    // A reconciliation page must contain every required source object. Extra historical tombstones
    // beyond the checkpoint budget are left for incremental reconciliation after activation.
    const deleted = !options.incremental && deletedLimit === 0
      ? []
      : store.db.prepare(`SELECT object_id,revision FROM remote_live_revisions r WHERE session_id=? AND deleted=1
      ${options.incremental ? 'AND object_id IN (SELECT value FROM json_each(?))' : includeDirtyRuns ? `AND (EXISTS(SELECT 1 FROM remote_control_pending p WHERE p.session_id=r.session_id AND p.object_key='message.deleted:'||r.object_id)
        OR object_id IN (SELECT value FROM json_each(?)))` : ''} ORDER BY ${prioritizeRequired ? 'CASE WHEN object_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END,' : ''}object_id LIMIT ${deletedLimit}`)
        .all(localId,...(includeDirtyRuns || options.incremental ? [JSON.stringify(deletedIds)] : []),
          ...(prioritizeRequired ? [JSON.stringify(requiredDeletedIds)] : [])) as Array<{ object_id: string; revision: number }>;
    if (requiredDeletedIds.some(id => !deleted.some(item => item.object_id === id))) throw new Error('REMOTE_CONTROL_DELETION_EVIDENCE_MISSING');
    records.push(...deleted.map(item => ({ eventType: 'message.deleted', payload: { messageId: item.object_id, sourceObjectRevision: String(item.revision) } })));
    if (records.length > maxRecords || Buffer.byteLength(stableJson(records)) > (options.paged ? 16 * 1024 * 1024 : 240 * 1024)) throw new Error('REMOTE_CONTROL_CHECKPOINT_BUDGET');
    const revision = (store.db.prepare('SELECT revision FROM remote_control_revisions WHERE session_id=?').get(localId) as { revision: number } | undefined)?.revision || 1;
    // hash is calculated by the caller after this small core transaction.
    return { revision: String(revision), records, hash: '' };
  })();
}
