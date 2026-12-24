import type Database from 'better-sqlite3';

import { AgentAccessErrorCode, AgentId, AgentOwnerKind } from '../shared/agent/constants';
import { RemoteHistoryRestore, type RemoteOwner } from '../shared/remote/constants';
import { t } from './i18n';
import { hasNoRemoteAgentPublicationAuthority } from './remote/remoteAgentPublicationEvidence';
import { RemotePublicationKind, RemotePublicationOrigins } from './remote/remotePublicationOrigins';

export interface AgentOwnershipRecord {
  agentId: string;
  ownerKind: AgentOwnerKind;
  owner: RemoteOwner | null;
  cloudSyncEnabled: boolean;
  version: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export class AgentAccessError extends Error {
  constructor(readonly code: AgentAccessErrorCode) {
    super(t(code));
    this.name = 'AgentAccessError';
  }
}

export const sameAgentOwner = (left: RemoteOwner | null, right: RemoteOwner | null): boolean =>
  left === null ? right === null : right !== null && left.userId === right.userId && left.scopeKey === right.scopeKey;

type SqlFilter = { sql: string; parameters: string[] };

/** Undefined is reserved for internal raw reads; null is a genuinely anonymous actor. */
export function sessionVisibilitySql(actor: RemoteOwner | null | undefined, alias = 's', includeRestoredHistory = false,
  anonymousAgent?: SqlFilter): SqlFilter {
  if (actor === undefined) return { sql: '1=1', parameters: [] };
  const unowned = `NOT EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id=${alias}.id)`;
  const visibleAnonymous = anonymousAgent ? `(${unowned} AND (${anonymousAgent.sql}))` : unowned;
  const parameters = anonymousAgent?.parameters ?? [];
  if (!actor) return { sql: visibleAnonymous, parameters };
  const status = includeRestoredHistory ? `o.ownership_status IN ('confirmed','${RemoteHistoryRestore.ReadOnly}')` : "o.ownership_status='confirmed'";
  return {
    sql: `(${visibleAnonymous} OR EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id=${alias}.id AND ${status} AND o.owner_user_id=? AND o.owner_scope_key=?))`,
    parameters: [...parameters, actor.userId, actor.scopeKey],
  };
}

const databasesWithAgentOwners = new WeakSet<Database.Database>();

/** Library and subagent queries can also read standalone pre-Agent databases. */
export function scopedSessionVisibilitySql(db: Database.Database, actor: RemoteOwner | null | undefined, alias = 's', includeRestoredHistory = false): SqlFilter {
  if (actor === undefined) return sessionVisibilitySql(actor, alias, includeRestoredHistory);
  const agentId = `COALESCE(NULLIF(TRIM(${alias}.agent_id), ''), 'main')`;
  if (!databasesWithAgentOwners.has(db)) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_ownership'").get()) {
      // If an old database has Agent references but no ownership records, only its built-in Agent is known.
      const hasAgentColumn = db.prepare("SELECT 1 FROM pragma_table_info('cowork_sessions') WHERE name='agent_id'").get();
      const legacy: SqlFilter | undefined = hasAgentColumn ? { sql: `${agentId}='main'`, parameters: [] } : undefined;
      return sessionVisibilitySql(actor, alias, includeRestoredHistory, legacy);
    }
    databasesWithAgentOwners.add(db);
  }
  const owned = actor ? " OR (a.owner_kind='owned' AND a.owner_user_id=? AND a.owner_scope_key=?)" : '';
  return sessionVisibilitySql(actor, alias, includeRestoredHistory, {
    sql: `${agentId}='main' OR EXISTS (SELECT 1 FROM agent_ownership a WHERE a.agent_id=${agentId}
      AND a.deleted_at IS NULL AND (a.owner_kind='anonymous'${owned}))`,
    parameters: actor ? [actor.userId, actor.scopeKey] : [],
  });
}

/** App-owned migrations and settings writes share the same atomic trust boundary. */
export function withTrustedAgentWrite<T>(db: Database.Database, operation: () => T): T {
  return db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_write_context'").get()) {
      return operation(); // Before ownership was introduced, no trust-aware triggers exist.
    }
    const context = db.prepare('SELECT trusted FROM agent_write_context WHERE id=1').get() as { trusted: number } | undefined;
    if (!context || (context.trusted !== 0 && context.trusted !== 1)) throw new Error('Invalid Agent write context');
    db.prepare('UPDATE agent_write_context SET trusted=1 WHERE id=1').run();
    try { return operation(); } finally {
      db.prepare('UPDATE agent_write_context SET trusted=? WHERE id=1').run(context.trusted);
    }
  })();
}

/** Ownership survives Agent deletion. Runtime raw reads must not be used for UI authorization. */
export class AgentOwnerStore {
  readonly publicationOrigins: RemotePublicationOrigins;
  private depth = 0;
  private readonly listeners = new Set<(agentId: string) => void>();

  constructor(private readonly db: Database.Database) {
    this.publicationOrigins = new RemotePublicationOrigins(db);
    db.transaction(() => {
      const migrated = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_ownership'").get());
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_ownership (
          agent_id TEXT PRIMARY KEY, owner_kind TEXT NOT NULL,
          owner_user_id TEXT, owner_scope_key TEXT, version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
          cloud_sync_enabled INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX IF NOT EXISTS idx_agent_ownership_owner ON agent_ownership(owner_kind,owner_user_id,owner_scope_key,agent_id);
        CREATE TABLE IF NOT EXISTS agent_write_context (id INTEGER PRIMARY KEY CHECK(id=1), trusted INTEGER NOT NULL);
        INSERT OR IGNORE INTO agent_write_context VALUES (1,0);
        CREATE TABLE IF NOT EXISTS agent_ownership_dirty (agent_id TEXT PRIMARY KEY);
      `);
      const hasCloudSyncColumn = (db.prepare('PRAGMA table_info(agent_ownership)').all() as Array<{ name: string }>)
        .some(column => column.name === 'cloud_sync_enabled');
      if (!hasCloudSyncColumn) {
        db.exec('ALTER TABLE agent_ownership ADD COLUMN cloud_sync_enabled INTEGER NOT NULL DEFAULT 1');
        db.exec("UPDATE agent_ownership SET cloud_sync_enabled=0 WHERE owner_kind IN ('anonymous','quarantined')");
      }
      db.prepare(`INSERT OR IGNORE INTO agent_ownership
        (agent_id,owner_kind,owner_user_id,owner_scope_key,version,created_at,updated_at,deleted_at,cloud_sync_enabled)
        SELECT id,CASE WHEN id='main' THEN 'default' ELSE ? END,NULL,NULL,1,created_at,updated_at,NULL,
          CASE WHEN id='main' THEN 1 ELSE 0 END FROM agents`)
        .run(migrated ? AgentOwnerKind.Quarantined : AgentOwnerKind.Anonymous);
      // Availability facts must observe Agent summary edits even when no Agent directory is published.
      db.exec(`CREATE TRIGGER IF NOT EXISTS agent_ownership_control_revision AFTER UPDATE OF version ON agent_ownership
        WHEN NEW.version!=OLD.version BEGIN
          INSERT INTO remote_control_revisions(session_id,revision) SELECT id,1 FROM cowork_sessions WHERE agent_id=NEW.agent_id
          ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
        END;`);
      db.exec(`UPDATE agent_ownership SET owner_kind='quarantined',cloud_sync_enabled=0
        WHERE (owner_kind='owned' AND (owner_user_id IS NULL OR TRIM(owner_user_id)='' OR owner_scope_key IS NULL OR TRIM(owner_scope_key)=''))
          OR (owner_kind!='owned' AND (owner_user_id IS NOT NULL OR owner_scope_key IS NOT NULL))
          OR owner_kind NOT IN ('default','owned','anonymous','quarantined')
          OR (owner_kind='default' AND agent_id!='main');
        CREATE INDEX IF NOT EXISTS idx_cowork_sessions_agent ON cowork_sessions(agent_id);
        CREATE TRIGGER IF NOT EXISTS agent_identity_no_reuse BEFORE INSERT ON agents
        WHEN NEW.id!='main' AND EXISTS(SELECT 1 FROM agent_ownership WHERE agent_id=NEW.id)
        BEGIN SELECT RAISE(ABORT,'Agent identity cannot be reused'); END;
        DROP TRIGGER IF EXISTS agent_ownership_insert;
        CREATE TRIGGER agent_ownership_insert AFTER INSERT ON agents BEGIN
          INSERT OR IGNORE INTO agent_ownership
            (agent_id,owner_kind,owner_user_id,owner_scope_key,version,created_at,updated_at,deleted_at,cloud_sync_enabled)
            VALUES(NEW.id,CASE WHEN NEW.id='main' THEN 'default' ELSE 'quarantined' END,NULL,NULL,1,NEW.created_at,NEW.updated_at,NULL,CASE WHEN NEW.id='main' THEN 1 ELSE 0 END);
          INSERT OR IGNORE INTO agent_ownership_dirty VALUES(NEW.id);
        END;
        CREATE TRIGGER IF NOT EXISTS agent_owned_update_guard BEFORE UPDATE ON agents
        WHEN COALESCE((SELECT trusted FROM agent_write_context WHERE id=1),0)!=1
          AND EXISTS(SELECT 1 FROM agent_ownership WHERE agent_id=OLD.id AND owner_kind='owned')
        BEGIN SELECT RAISE(ABORT,'Use LobsterAI Agent settings to update an owned Agent'); END;
        CREATE TRIGGER IF NOT EXISTS agent_owned_delete_guard BEFORE DELETE ON agents
        WHEN COALESCE((SELECT trusted FROM agent_write_context WHERE id=1),0)!=1
          AND EXISTS(SELECT 1 FROM agent_ownership WHERE agent_id=OLD.id AND owner_kind='owned')
        BEGIN SELECT RAISE(ABORT,'Use LobsterAI Agent settings to delete an owned Agent'); END;
        DROP TRIGGER IF EXISTS agent_ownership_update;
        CREATE TRIGGER agent_ownership_update AFTER UPDATE ON agents BEGIN
          UPDATE agent_ownership SET version=version+1,updated_at=NEW.updated_at,
            owner_kind=CASE WHEN owner_kind='owned' AND (SELECT trusted FROM agent_write_context WHERE id=1)=0 THEN 'quarantined' ELSE owner_kind END
            WHERE agent_id=NEW.id;
          INSERT OR IGNORE INTO agent_ownership_dirty VALUES(NEW.id);
          INSERT INTO remote_session_revisions(session_id,revision,dirty_at) SELECT id,1,CAST(strftime('%s','now') AS INTEGER)*1000 FROM cowork_sessions WHERE agent_id=NEW.id
          ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
        END;
        DROP TRIGGER IF EXISTS agent_ownership_delete;
        CREATE TRIGGER agent_ownership_delete AFTER DELETE ON agents BEGIN
          UPDATE agent_ownership SET version=version+1,updated_at=CAST(strftime('%s','now') AS INTEGER)*1000,
            deleted_at=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE agent_id=OLD.id;
          INSERT OR IGNORE INTO agent_ownership_dirty VALUES(OLD.id);
          INSERT INTO remote_session_revisions(session_id,revision,dirty_at) SELECT id,1,CAST(strftime('%s','now') AS INTEGER)*1000 FROM cowork_sessions WHERE agent_id=OLD.id
          ON CONFLICT(session_id) DO UPDATE SET revision=revision+1;
        END;
      `);
    })();
  }

  get(agentId: string): AgentOwnershipRecord | null {
    const row = this.db.prepare('SELECT * FROM agent_ownership WHERE agent_id=?').get(agentId) as {
      agent_id: string; owner_kind: AgentOwnerKind; owner_user_id: string | null; owner_scope_key: string | null;
      version: number; created_at: number; updated_at: number; deleted_at: number | null;
      cloud_sync_enabled?: number;
    } | undefined;
    if (!row) return null;
    const owner = row.owner_kind === AgentOwnerKind.Owned && row.owner_user_id && row.owner_scope_key
      ? { userId: row.owner_user_id, scopeKey: row.owner_scope_key } : null;
    const cloudSyncEnabled = row.owner_kind === AgentOwnerKind.Default
      ? true
      : row.owner_kind === AgentOwnerKind.Owned && owner !== null && row.cloud_sync_enabled !== 0;
    return { agentId: row.agent_id, ownerKind: row.owner_kind,
      owner, cloudSyncEnabled,
      version: String(row.version), createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at };
  }

  list(): AgentOwnershipRecord[] {
    return (this.db.prepare('SELECT agent_id FROM agent_ownership').all() as { agent_id: string }[])
      .map(row => this.get(row.agent_id)!);
  }

  canView(agentId: string, actor: RemoteOwner | null): boolean {
    const record = this.get(agentId);
    return Boolean(record && record.deletedAt === null && (record.ownerKind === AgentOwnerKind.Default
      || record.ownerKind === AgentOwnerKind.Anonymous
      || (record.ownerKind === AgentOwnerKind.Owned && record.owner !== null && sameAgentOwner(record.owner, actor))));
  }

  canPublish(agentId: string, actor: RemoteOwner | null): boolean {
    const record = this.get(agentId);
    return actor !== null && this.canView(agentId, actor)
      && Boolean(record && record.ownerKind !== AgentOwnerKind.Anonymous && record.cloudSyncEnabled);
  }

  isLocalOnlyOwned(agentId: string, actor: RemoteOwner | null): boolean {
    if (!actor || agentId === AgentId.Main) return false;
    const record = this.get(agentId);
    return Boolean(
      record && record.deletedAt === null
      && record.ownerKind === AgentOwnerKind.Owned
      && sameAgentOwner(record.owner, actor)
      && !record.cloudSyncEnabled,
    );
  }

  assertAccess(agentId: string, actor: RemoteOwner | null): AgentOwnershipRecord {
    if (!this.canView(agentId, actor)) throw new AgentAccessError(AgentAccessErrorCode.Unavailable);
    return this.get(agentId)!;
  }

  assignNew(agentId: string, actor: RemoteOwner | null, options: { syncEnabled?: boolean } = {}): void {
    if (this.depth === 0 || agentId === AgentId.Main) throw new AgentAccessError(AgentAccessErrorCode.IdentityReused);
    const record = this.get(agentId);
    if (!record || record.deletedAt !== null || record.ownerKind !== AgentOwnerKind.Quarantined) {
      throw new AgentAccessError(AgentAccessErrorCode.IdentityReused);
    }
    const syncEnabled = Boolean(actor && (options.syncEnabled ?? true));
    if (syncEnabled) {
      this.publicationOrigins.capture(RemotePublicationKind.Agent, agentId, actor);
    }
    this.db.prepare('UPDATE agent_ownership SET owner_kind=?,owner_user_id=?,owner_scope_key=?,cloud_sync_enabled=? WHERE agent_id=?')
      .run(
        actor ? AgentOwnerKind.Owned : AgentOwnerKind.Anonymous,
        actor?.userId ?? null,
        actor?.scopeKey ?? null,
        syncEnabled ? 1 : 0,
        agentId,
      );
  }

  /** Historical association is intentionally separate from the creation-only assignNew. */
  associateHistorical(agentId: string, actor: RemoteOwner, associatedAt: number): string {
    const record = this.get(agentId);
    if (this.depth === 0 || !this.db.inTransaction || agentId === AgentId.Main
      || !record || record.deletedAt !== null || record.ownerKind !== AgentOwnerKind.Anonymous) {
      throw new AgentAccessError(AgentAccessErrorCode.IdentityReused);
    }
    this.publicationOrigins.associate(
      RemotePublicationKind.Agent,
      agentId,
      actor,
      hasNoRemoteAgentPublicationAuthority(this.db, agentId),
    );
    this.db.prepare(`UPDATE agent_ownership SET owner_kind=?,owner_user_id=?,owner_scope_key=?,cloud_sync_enabled=1,
      version=version+1,updated_at=? WHERE agent_id=?`)
      .run(AgentOwnerKind.Owned, actor.userId, actor.scopeKey, associatedAt, agentId);
    this.db.prepare('INSERT OR IGNORE INTO agent_ownership_dirty VALUES (?)').run(agentId);
    this.db.prepare(`INSERT INTO remote_session_revisions(session_id,revision,dirty_at) SELECT id,1,? FROM cowork_sessions WHERE agent_id=?
      ON CONFLICT(session_id) DO UPDATE SET revision=revision+1`).run(Date.now(), agentId);
    return this.get(agentId)!.version;
  }

  /** Opt an already-owned local-only Agent into cloud sync without changing its account owner. */
  enableCloudSyncForOwned(agentId: string, actor: RemoteOwner, enabledAt: number): string {
    if (this.depth === 0 || !this.db.inTransaction || !this.isLocalOnlyOwned(agentId, actor)) {
      throw new AgentAccessError(AgentAccessErrorCode.IdentityReused);
    }
    this.publicationOrigins.associate(
      RemotePublicationKind.Agent,
      agentId,
      actor,
      hasNoRemoteAgentPublicationAuthority(this.db, agentId),
    );
    this.db.prepare(`UPDATE agent_ownership SET cloud_sync_enabled=1,
      version=version+1,updated_at=? WHERE agent_id=?`)
      .run(enabledAt, agentId);
    this.db.prepare('INSERT OR IGNORE INTO agent_ownership_dirty VALUES (?)').run(agentId);
    this.db.prepare(`INSERT INTO remote_session_revisions(session_id,revision,dirty_at) SELECT id,1,? FROM cowork_sessions WHERE agent_id=?
      ON CONFLICT(session_id) DO UPDATE SET revision=revision+1`).run(Date.now(), agentId);
    return this.get(agentId)!.version;
  }

  subscribe(listener: (agentId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  transaction<T>(operation: () => T): T {
    if (this.depth > 0) return operation();
    const result = withTrustedAgentWrite(this.db, () => {
      this.depth++;
      try { return operation(); } finally { this.depth--; }
    });
    this.flushChanges();
    return result;
  }

  flushChanges(): void {
    if (this.db.inTransaction) return;
    const dirty = this.db.prepare('SELECT agent_id FROM agent_ownership_dirty').all() as { agent_id: string }[];
    this.db.prepare('DELETE FROM agent_ownership_dirty').run();
    for (const row of dirty) for (const listener of this.listeners) {
      try { listener(row.agent_id); } catch (error) { console.error('[AgentOwnership] Change listener failed:', error); }
    }
  }

  touch(agentId: string, includeDeleted = false): void {
    this.transaction(() => {
      this.db.prepare('UPDATE agent_ownership SET version=version+1,updated_at=? WHERE agent_id=? AND (deleted_at IS NULL OR ?=1)').run(Date.now(), agentId, includeDeleted ? 1 : 0);
      this.db.prepare('INSERT OR IGNORE INTO agent_ownership_dirty VALUES(?)').run(agentId);
      this.db.prepare(`INSERT INTO remote_session_revisions(session_id,revision,dirty_at) SELECT id,1,? FROM cowork_sessions WHERE agent_id=?
      ON CONFLICT(session_id) DO UPDATE SET revision=revision+1`).run(Date.now(), agentId);
    });
  }

  assertDeletable(agentId: string, actor: RemoteOwner | null): void {
    this.assertAccess(agentId, actor);
    if (agentId === AgentId.Main) throw new AgentAccessError(AgentAccessErrorCode.DefaultProtected);
    const access = sessionVisibilitySql(actor, 's', true);
    const foreign = this.db.prepare(`SELECT 1 FROM cowork_sessions s WHERE s.agent_id=? AND NOT (${access.sql}) LIMIT 1`)
      .get(agentId, ...access.parameters);
    if (foreign) throw new AgentAccessError(AgentAccessErrorCode.ForeignSessions);
    const sessions = this.db.prepare('SELECT id,status FROM cowork_sessions WHERE agent_id=?').all(agentId) as { id: string; status: string }[];
    if (sessions.some(session => session.status === 'running')) throw new AgentAccessError(AgentAccessErrorCode.Busy);
    const ids = new Set(sessions.map(session => session.id));
    const evidence = this.db.prepare("SELECT key,value FROM remote_state WHERE key LIKE 'run:%' OR key LIKE 'inbox:%' OR key LIKE 'approval:%'").all() as { key: string; value: string }[];
    for (const row of evidence) {
      let value: Record<string, any>;
      try { value = JSON.parse(row.value); } catch { throw new AgentAccessError(AgentAccessErrorCode.Busy); }
      if (row.key.startsWith('run:') && ids.has(row.key.slice(4)) && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(value.status)) {
        throw new AgentAccessError(AgentAccessErrorCode.Busy);
      }
      if (row.key.startsWith('inbox:') && (ids.has(value.localSessionId)
        || value.command?.request?.payload?.agentId === agentId || value.executionTarget?.agentId === agentId)
        && (!['applied', 'rejected'].includes(value.state) || !['applied', 'rejected', 'expired'].includes(value.command?.status))) {
        throw new AgentAccessError(AgentAccessErrorCode.Busy);
      }
      if (row.key.startsWith('approval:') && value.status === 'pending'
        && sessions.some(session => row.key.startsWith(`approval:${session.id}:`))) {
        throw new AgentAccessError(AgentAccessErrorCode.Busy);
      }
    }
  }
}
