import type Database from 'better-sqlite3';

import { AgentId, AgentOwnerKind } from '../../shared/agent/constants';
import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { RETAINED_IM_PLATFORM_LIST, RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { DEFAULT_IM_INSTANCE_ID, resolveImAgentBinding } from '../../shared/im/agentBinding';
import { legacyWeixinAccountId } from '../../shared/im/weixin';
import { OwnershipTargetKind } from '../../shared/ownership/constants';
import { ImPeerKind, parseImConversationId } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import { resolveLegacyImAccountIds } from '../im/legacyDirectSessionMapping';
import { imAutomationSourceId, scheduledAutomationSourceId } from './automationOwnership';
import { sameOwner, stableJson } from './canonical';
import { AUTOMATION_OWNERSHIP_SOURCE } from './remoteCloudSyncPolicy';
import { RemotePublicationKind } from './remotePublicationOrigins';
import type { RemoteStore } from './remoteStore';

interface Claim extends RemoteOwner { agentId: string; claimedAt: number }
interface Session { id: string; agent_id: string | null; created_at: number; status: string }
interface Origin { owner_user_id: string | null; owner_scope_key: string | null; route: string | null; data_space_id: string | null }

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

// Startup is a retry for claims committed by older builds. Use a savepoint so
// a failed retry cannot leave partial bindings or prevent opening the database.
export function retryLegacyAutomationOwnership(remote: RemoteStore): void {
  try {
    remote.db.transaction(() => repairLegacyAutomationOwnership(remote))();
  } catch (error) {
    if (!remote.db.inTransaction) throw error;
    console.warn('[LegacyAutomationOwnership] Startup repair rolled back', error);
  }
}

// An Agent claim is the only authority for this repair. Never infer an owner
// from the signed-in desktop account, an inbound event or a settings edit.
export function repairLegacyAutomationOwnership(remote: RemoteStore, agentId?: string): void {
  const { db } = remote;
  if (!db.inTransaction) throw new Error('Automation repair requires the ownership transaction');
  if (!hasTable(db, 'ownership_association_operations') || !hasTable(db, 'agent_ownership')) return;
  const claims = db.prepare(`
    SELECT a.agent_id AS agentId, a.owner_user_id AS userId, a.owner_scope_key AS scopeKey,
           MIN(r.associated_at) AS claimedAt
    FROM agent_ownership a JOIN ownership_association_operations r
      ON r.target_kind=? AND r.target_id=a.agent_id
      AND r.owner_user_id=a.owner_user_id AND r.owner_scope_key=a.owner_scope_key
    WHERE a.owner_kind=? AND a.deleted_at IS NULL AND a.agent_id!=? AND r.associated_at>0
      AND TRIM(a.owner_user_id)<>'' AND TRIM(a.owner_scope_key)<>''
      AND CASE WHEN json_valid(r.manifest_json) THEN
        json_extract(r.manifest_json,'$.kind')=r.target_kind AND json_extract(r.manifest_json,'$.targetId')=r.target_id
        AND json_extract(r.manifest_json,'$.agentId')=a.agent_id END
      ${agentId ? 'AND a.agent_id=?' : ''}
    GROUP BY a.agent_id
  `).all(OwnershipTargetKind.Agent, AgentOwnerKind.Owned, AgentId.Main, ...(agentId ? [agentId] : [])) as Claim[];
  if (!claims.length) return;

  const bound = db.prepare('SELECT 1 FROM remote_source_owner WHERE source_id=?');
  if (hasTable(db, 'lobster_scheduled_tasks')) {
    const tasks = db.prepare('SELECT id,created_at,updated_at FROM lobster_scheduled_tasks WHERE agent_id=?');
    const sessions = db.prepare('SELECT id,agent_id,created_at,status FROM cowork_sessions WHERE scheduled_task_id=? AND parent_session_id IS NULL');
    for (const claim of claims) {
      for (const task of tasks.all(claim.agentId) as Array<{ id: string; created_at: string; updated_at: string }>) {
        const createdAt = Date.parse(task.created_at);
        if (!validTime(createdAt) || createdAt > claim.claimedAt) continue;
        const source = scheduledAutomationSourceId(task.id);
        if (bound.get(source)) continue;
        // Runs (including failed attempts) also advance updated_at.
        bindLegacySource(remote, source, claim, sessions.all(task.id) as Session[], Date.parse(task.updated_at));
      }
    }
  }
  repairImSources(remote, new Map(claims.map(claim => [claim.agentId, claim])));
}

function repairImSources(remote: RemoteStore, claimed: Map<string, Claim>): void {
  const { db } = remote;
  if (!hasTable(db, 'im_config') || !hasTable(db, 'im_session_mappings')) return;
  // IMStore upgrades older mapping tables after CoworkStore opens.
  const columns = db.pragma('table_info(im_session_mappings)') as Array<{ name: string }>;
  if (!['agent_id', 'created_at'].every(name => columns.some(column => column.name === name))) return;
  const settings = db.prepare("SELECT value,updated_at FROM im_config WHERE key='settings' AND json_valid(value)").get() as
    { value: string; updated_at: number } | undefined;
  if (!settings) return;
  const bindings = JSON.parse(settings.value)?.platformAgentBindings;
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return;

  const bound = db.prepare('SELECT 1 FROM remote_source_owner WHERE source_id=?');
  // Keep orphaned and mismatched mappings visible so they veto the binding.
  const mappings = db.prepare(`SELECT m.cowork_session_id AS id,CASE WHEN m.agent_id=s.agent_id THEN s.agent_id END AS agent_id,
    CASE WHEN s.created_at>0 AND m.created_at>0 THEN MAX(s.created_at,m.created_at) END AS created_at,s.status,m.im_conversation_id
    FROM im_session_mappings m LEFT JOIN cowork_sessions s ON s.id=m.cowork_session_id WHERE m.platform=?`);
  const collision = db.prepare('SELECT 1 FROM im_config WHERE substr(key,1,length(@prefix))=@prefix LIMIT 1 OFFSET 1');
  const rows = db.prepare(`SELECT key,updated_at,json_extract(value,'$.instanceId') AS instance,
    CASE WHEN key=? AND json_type(value,'$.accounts')='array' THEN json_extract(value,'$.accounts') END AS accounts
    FROM im_config WHERE json_valid(value)`).all(RetainedImPlatform.Weixin) as Array<{
      key: string; updated_at: number; instance: string | null; accounts: string | null;
    }>;
  for (const row of rows) {
    const platform = RETAINED_IM_PLATFORM_LIST.find(p => p === RetainedImPlatform.Weixin
      ? row.key === p : typeof row.instance === 'string' && row.instance && row.key === `${p}:${row.instance}`);
    if (!platform) continue;
    const instances = [platform === RetainedImPlatform.Weixin ? DEFAULT_IM_INSTANCE_ID : row.instance!];
    if (row.accounts) {
      for (const account of JSON.parse(row.accounts)) {
        if (typeof account?.accountId === 'string') instances.push(legacyWeixinAccountId(account.accountId));
      }
    }
    for (const instance of instances) {
      if (!instance) continue;
      // A shortened settings key must identify a single configured instance.
      const fullKey = `${platform}:${instance}`;
      if (!bindings[fullKey]) {
        const prefix = Object.keys(bindings).find(key => key.startsWith(`${platform}:`) && fullKey.startsWith(key));
        if (prefix && (collision.get({ prefix })
          || instances.filter(id => `${platform}:${id}`.startsWith(prefix)).length > 1)) continue;
      }
      const claim = claimed.get(resolveImAgentBinding(bindings, platform, instance));
      const source = imAutomationSourceId(platform, instance);
      if (!claim || bound.get(source)) continue;
      const key = instance === DEFAULT_IM_INSTANCE_ID ? platform : fullKey;
      const sessions = mappings.all(key) as Session[];
      // OpenClaw stored some DingTalk DMs under the platform and an eight-character
      // bot ID. Use the same identity and prefix collision checks as inbound routing.
      if (platform === RetainedImPlatform.DingTalk && key !== platform && hasTable(db, 'kv')) {
        const ids = resolveLegacyImAccountIds(db, platform, instance, '');
        for (const mapped of mappings.all(platform) as Array<Session & { im_conversation_id: string }>) {
          const { accountId, peerKind } = parseImConversationId(mapped.im_conversation_id);
          if (peerKind === ImPeerKind.Direct && accountId && ids.includes(accountId)) sessions.push(mapped);
        }
      }
      const configuredAt = validTime(settings.updated_at) && validTime(row.updated_at)
        ? Math.max(settings.updated_at, row.updated_at) : NaN;
      bindLegacySource(remote, source, claim, sessions, configuredAt);
    }
  }
}

function bindLegacySource(remote: RemoteStore, source: string, claim: Claim, sessions: Session[], configuredAt: number): void {
  const { db } = remote;
  const owner = { userId: claim.userId, scopeKey: claim.scopeKey };
  if (!validTime(claim.claimedAt) || sessions.some(session => !validTime(session.created_at))) return;
  const hasHistory = sessions.some(session => session.created_at <= claim.claimedAt);
  if (!hasHistory && (!validTime(configuredAt) || configuredAt > claim.claimedAt)) return;
  const origin = db.prepare('SELECT * FROM remote_publication_origins WHERE kind=? AND local_id=?');
  const previous = origin.get(RemotePublicationKind.Source, source) as Origin | undefined;
  // An owner-only origin is evidence of a broken binding, not an anonymous source.
  if (previous && (previous.owner_user_id !== null || previous.owner_scope_key !== null || previous.data_space_id !== null)) return;
  const unowned = new Set<string>();
  for (const session of sessions) {
    if (session.agent_id !== claim.agentId || session.status === CoworkSessionStatusValue.Running) return;
    const existing = origin.get(RemotePublicationKind.Session, session.id) as Origin | undefined;
    if (remote.ownershipRecord(session.id)) {
      if (!sameOwner(remote.owner(session.id), owner) || existing && (
        existing.owner_user_id !== null && existing.owner_user_id !== owner.userId
        || existing.owner_scope_key !== null && existing.owner_scope_key !== owner.scopeKey)) return;
      continue;
    }
    if (remote.sync(session.id) || session.created_at > claim.claimedAt
      || existing && (existing.owner_user_id !== null || existing.owner_scope_key !== null
        || existing.data_space_id !== null || existing.route !== (previous?.route ?? ''))) return;
    unowned.add(session.id);
  }

  // Preserve the original route. Missing publication evidence stays local, even
  // if a different service is active when the database is reopened.
  db.prepare('INSERT INTO remote_source_owner VALUES (?,?)').run(source, stableJson(owner));
  const updateOrigin = db.prepare(`UPDATE remote_publication_origins SET owner_user_id=?,owner_scope_key=?
    WHERE kind=? AND local_id=? AND owner_user_id IS NULL AND owner_scope_key IS NULL`);
  if (previous) updateOrigin.run(owner.userId, owner.scopeKey, RemotePublicationKind.Source, source);
  else remote.publicationOrigins.bindAutomationSource(source, owner, null, false);
  for (const id of unowned) {
    remote.associateHistorical(id, owner, claim.claimedAt, AUTOMATION_OWNERSHIP_SOURCE);
    updateOrigin.run(owner.userId, owner.scopeKey, RemotePublicationKind.Session, id);
    remote.publicationOrigins.inheritAutomationSession(id, source, owner);
  }
}
