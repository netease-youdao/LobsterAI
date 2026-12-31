import type Database from 'better-sqlite3';

import { AgentId } from '../../shared/agent/constants';
import { OwnershipTargetKind } from '../../shared/ownership/constants';
import type { RemoteAgentCatalogItem, RemoteOwner } from '../../shared/remote/constants';
import type { RemoteSyncTargetIdentity } from '../../shared/remote/syncTarget';
import { payloadHash } from './canonical';
import { hasNoRemoteAgentPublicationAuthority } from './remoteAgentPublicationEvidence';
import { hasTableCached, prepareCached } from './sqliteStmtCache';

export const RemotePublicationKind = { Session: 'session', Agent: 'agent', Source: 'source' } as const;
type Kind = typeof RemotePublicationKind[keyof typeof RemotePublicationKind];
interface Origin { route: string | null; data_space_id: string | null; owner_user_id: string | null; owner_scope_key: string | null }
export function matchesPublicationSource(
  origin: Origin, owner: RemoteOwner, current: { route: string; dataSpaceId: string | null },
): boolean {
  return origin.owner_user_id === owner.userId && origin.owner_scope_key === owner.scopeKey
    && (origin.route === current.route || (origin.route === null && !!origin.data_space_id))
    && (origin.data_space_id === null || origin.data_space_id === current.dataSpaceId);
}
export interface AutomationSessionFilter { sql: string; parameters: Array<string | null> }
const exists = (db: Database.Database, table: string): boolean => hasTableCached(db, table);
const normalize = (route: string): string => {
  const url = new URL(route);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Invalid remote publication route');
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
};
export { normalize as normalizePublicationRoute };
export const remotePublicationTargetSpace = (db: Database.Database, targetId: string): string | null => {
  if (!exists(db, 'remote_sync_targets')) return null;
  const row = prepareCached(db, 'SELECT sync_target_json FROM remote_sync_targets WHERE target_id=?').get(targetId) as { sync_target_json: string | null } | undefined;
  if (!row) return null;
  if (row.sync_target_json) return (JSON.parse(row.sync_target_json) as RemoteSyncTargetIdentity).dataSpaceId;
  if (!exists(db, 'remote_publication_legacy_targets')) return null;
  const legacy = prepareCached(db, 'SELECT route FROM remote_publication_legacy_targets WHERE target_id=?').get(targetId) as { route: string } | undefined;
  return legacy ? `legacy-route:${legacy.route}` : null;
};
const enabled = (db: Database.Database): boolean => exists(db, 'remote_publication_policy')
  && !!prepareCached(db, 'SELECT 1 FROM remote_publication_policy WHERE id=1').get();

/** Local source authority is independent of mutable transport mappings and delivery receipts. */
export class RemotePublicationOrigins {
  private route: (() => string) | null = null;
  private currentTarget: (() => { owner: RemoteOwner; route: string; dataSpaceId: string } | null) | null = null;
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS remote_publication_origins(
      kind TEXT NOT NULL,local_id TEXT NOT NULL,route TEXT,data_space_id TEXT,owner_user_id TEXT,owner_scope_key TEXT,
      PRIMARY KEY(kind,local_id));
      CREATE TABLE IF NOT EXISTS remote_publication_routes(
        owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,route TEXT NOT NULL,data_space_id TEXT NOT NULL,
        PRIMARY KEY(owner_user_id,owner_scope_key,route,data_space_id));
      CREATE TABLE IF NOT EXISTS remote_publication_policy(id INTEGER PRIMARY KEY CHECK(id=1));
      CREATE TABLE IF NOT EXISTS remote_publication_legacy_targets(target_id TEXT PRIMARY KEY,route TEXT NOT NULL);`);
  }
  isEnabled(): boolean { return enabled(this.db); }
  setRouteProvider(route: () => string): void {
    this.route = route;
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_policy VALUES(1)').run();
  }
  setCurrentTargetProvider(provider: () => { owner: RemoteOwner; route: string; dataSpaceId: string } | null): void { this.currentTarget = provider; }
  private get(kind: Kind, id: string): Origin | undefined {
    return prepareCached(this.db, 'SELECT route,data_space_id,owner_user_id,owner_scope_key FROM remote_publication_origins WHERE kind=? AND local_id=?').get(kind, id) as Origin | undefined;
  }
  capture(kind: Kind, id: string, owner: RemoteOwner | null, parentId?: string): void {
    if (parentId) {
      this.inferSession(parentId);
      const parent = this.get(kind, parentId);
      this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,?,?,?)')
        .run(kind, id, parent?.route ?? null, parent?.data_space_id ?? null, owner?.userId ?? null, owner?.scopeKey ?? null);
      return;
    }
    const source = this.captureSource(owner);
    if (!source) return;
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,?,?,?)')
      .run(kind, id, source.route, source.dataSpaceId, owner?.userId ?? null, owner?.scopeKey ?? null);
  }
  captureSource(owner: RemoteOwner | null): { route: string; dataSpaceId: string | null } | null {
    if (!this.route) return null;
    const route = normalize(this.route());
    const current = this.currentTarget?.();
    return { route, dataSpaceId: owner && current?.owner.userId === owner.userId && current.owner.scopeKey === owner.scopeKey && normalize(current.route) === route
      ? current.dataSpaceId : null };
  }
  sourceFromSession(sessionId: string, owner: RemoteOwner | null): { route: string; dataSpaceId: string | null } | null {
    const source = this.get(RemotePublicationKind.Session, sessionId);
    return source && source.owner_user_id === owner?.userId && source.owner_scope_key === owner.scopeKey
      ? { route: source.route ?? '', dataSpaceId: source.data_space_id } : null;
  }
  /** Bind only a newly created automation; legacy bindings cannot acquire the current route. */
  bindAutomationSource(id: string, owner: RemoteOwner | null, source: { route: string; dataSpaceId: string | null } | null, hadOwnerBinding: boolean): void {
    const existing = this.get(RemotePublicationKind.Source, id);
    if (existing && (existing.owner_user_id !== (owner?.userId ?? null)
      || existing.owner_scope_key !== (owner?.scopeKey ?? null)
      || existing.owner_user_id !== null && !hadOwnerBinding)) {
      throw new Error('Automation source ownership cannot be reassigned');
    }
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,?,?,?)')
      .run(RemotePublicationKind.Source, id, source?.route ?? '', source?.dataSpaceId ?? null, owner?.userId ?? null, owner?.scopeKey ?? null);
  }
  private automationOrigin(sourceId: string | undefined, owner: RemoteOwner | null): Origin {
    const source = sourceId ? this.get(RemotePublicationKind.Source, sourceId) : undefined;
    let valid = false;
    try {
      valid = !!source && source.owner_user_id === (owner?.userId ?? null) && source.owner_scope_key === (owner?.scopeKey ?? null)
        && (source.route === null || typeof source.route === 'string' && source.route !== '' && normalize(source.route) === source.route)
        && (source.data_space_id === null || typeof source.data_space_id === 'string' && source.data_space_id.length > 0)
        && (source.route !== null || source.data_space_id !== null);
    } catch { /* Damaged or missing source evidence stays local. */ }
    // An unknown automation must not become eligible for the generic legacy-local confirmation path.
    return {
      route: valid ? source!.route : '', data_space_id: valid ? source!.data_space_id : null,
      owner_user_id: owner?.userId ?? null, owner_scope_key: owner?.scopeKey ?? null,
    };
  }
  inheritAutomationSession(id: string, sourceId: string | undefined, owner: RemoteOwner | null): void {
    const origin = this.automationOrigin(sourceId, owner);
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,?,?,?)')
      .run(RemotePublicationKind.Session, id, origin.route, origin.data_space_id, origin.owner_user_id, origin.owner_scope_key);
  }
  /** Reuse a task or group transcript only within the source's ownership and publication boundary. */
  automationSessionFilter(sourceId: string, owner: RemoteOwner | null): AutomationSessionFilter {
    const origin = this.automationOrigin(sourceId, owner);
    const ownership = owner ? `EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id = s.id
      AND o.ownership_status = 'confirmed' AND o.owner_user_id = ? AND o.owner_scope_key = ?)`
      : 'NOT EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id = s.id)';
    const sessionOrigin = `SELECT 1 FROM remote_publication_origins p WHERE p.kind = '${RemotePublicationKind.Session}' AND p.local_id = s.id`;
    // A legacy, unbound local automation may already have a transcript from before origins were tracked.
    const legacy = !owner && origin.route === '' ? ` OR NOT EXISTS (${sessionOrigin})` : '';
    return {
      sql: `(${ownership} AND (EXISTS (${sessionOrigin} AND p.route IS ? AND p.data_space_id IS ?
        AND p.owner_user_id IS ? AND p.owner_scope_key IS ?)${legacy}))`,
      parameters: [...(owner ? [owner.userId, owner.scopeKey] : []), origin.route, origin.data_space_id,
        origin.owner_user_id, origin.owner_scope_key],
    };
  }
  /** Read-only preview evidence; changing routes invalidates the original association plan. */
  associationSource(kind: Kind, id: string, owner: RemoteOwner): Origin | { route: string; dataSpaceId: string | null } | null {
    return this.get(kind, id) ?? this.captureSource(owner);
  }
  associate(kind: Kind, id: string, owner: RemoteOwner, captureMissingSource = false): void {
    // A new explicit claim may choose the route only when the caller proves no
    // historical publication authority. Existing origins, including unknown ones, stay intact.
    if (captureMissingSource && !this.get(kind, id)) this.capture(kind, id, owner);
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,NULL,NULL,?,?)').run(kind, id, owner.userId, owner.scopeKey);
    this.db.prepare('UPDATE remote_publication_origins SET owner_user_id=?,owner_scope_key=? WHERE kind=? AND local_id=? AND owner_user_id IS NULL')
      .run(owner.userId, owner.scopeKey, kind, id);
    this.promote(owner);
  }
  /** Continuing local history cannot give it a new publication destination. */
  canContinueOnCurrentTarget(kind: Kind, id: string, owner: RemoteOwner): boolean {
    const origin = this.get(kind, id);
    if (!origin) return true; // A task created locally with sync disabled has no binding.
    const current = this.captureSource(owner);
    return !!current && matchesPublicationSource(origin, owner, current);
  }
  private spaces(owner: RemoteOwner, route: string): string[] {
    return [...new Set((this.db.prepare('SELECT route,data_space_id FROM remote_publication_routes WHERE owner_user_id=? AND owner_scope_key=?')
      .all(owner.userId, owner.scopeKey) as Array<{ route: string; data_space_id: string }>).
      filter(row => row.route === route).map(row => row.data_space_id))];
  }
  private promote(owner: RemoteOwner): void {
    for (const row of this.db.prepare('SELECT kind,local_id,route FROM remote_publication_origins WHERE owner_user_id=? AND owner_scope_key=? AND data_space_id IS NULL AND route IS NOT NULL')
      .all(owner.userId, owner.scopeKey) as Array<{ kind: Kind; local_id: string; route: string }>) {
      const spaces = this.spaces(owner, row.route);
      if (spaces.length === 1) this.db.prepare('UPDATE remote_publication_origins SET data_space_id=? WHERE kind=? AND local_id=? AND data_space_id IS NULL')
        .run(spaces[0], row.kind, row.local_id);
    }
  }
  confirm(owner: RemoteOwner, route: string, target: RemoteSyncTargetIdentity | null, targetId?: string): void {
    this.inferLegacy(owner);
    const space = target?.dataSpaceId ?? (targetId ? `legacy-route:${normalize(route)}` : null);
    if (!space) return;
    if (!target && targetId) this.db.prepare('INSERT INTO remote_publication_legacy_targets VALUES(?,?) ON CONFLICT(target_id) DO UPDATE SET route=excluded.route').run(targetId, normalize(route));
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_routes VALUES(?,?,?,?)').run(owner.userId, owner.scopeKey, normalize(route), space);
    this.promote(owner);
  }
  private environmentOrigin(environment: string | null): { route: string | null; space: string | null } | null {
    if (!environment) return null;
    const space = remotePublicationTargetSpace(this.db, environment);
    if (space) return { route: null, space };
    try { return { route: normalize(environment), space: null }; } catch { return null; }
  }
  private damagedArchive(owner: RemoteOwner): boolean {
    return Boolean(exists(this.db, 'remote_sync_target_archives') && this.db.prepare(`SELECT 1 FROM remote_sync_target_archives a
      JOIN remote_sync_targets t ON t.target_id=a.target_id WHERE t.owner_user_id=? AND t.owner_scope_key=?
      AND a.table_name='remote_sync' AND COALESCE(CASE WHEN json_valid(a.row_json) THEN json_type(a.row_json)='object'
        AND json_type(a.row_json,'$.local_id')='text' AND length(json_extract(a.row_json,'$.local_id'))>0
        AND json_type(a.row_json,'$.session_id')='text' AND length(json_extract(a.row_json,'$.session_id'))>0
        AND json_type(a.row_json,'$.device_id')='text' ELSE 0 END,0)=0 LIMIT 1`).get(owner.userId, owner.scopeKey));
  }
  private inferSession(id: string, archiveDamaged?: boolean): void {
    if (this.get(RemotePublicationKind.Session, id) || !exists(this.db, 'remote_sync')) return;
    const owner = this.db.prepare('SELECT owner_user_id,owner_scope_key FROM cowork_session_ownership WHERE session_id=? AND ownership_status=\'confirmed\'').get(id) as Pick<Origin, 'owner_user_id' | 'owner_scope_key'> | undefined;
    if (!owner) return;
    const damagedArchive = archiveDamaged ?? this.damagedArchive({ userId: owner.owner_user_id!, scopeKey: owner.owner_scope_key! });
    const damagedAdmission = exists(this.db, 'remote_sync_admission_evidence') && this.db.prepare(`SELECT 1 FROM remote_sync_admission_evidence
      WHERE table_name='remote_sync' AND row_key=? AND COALESCE(CASE WHEN json_valid(row_json) THEN json_type(row_json)='object'
        AND json_extract(row_json,'$.local_id')=row_key AND json_type(row_json,'$.session_id')='text'
        AND length(json_extract(row_json,'$.session_id'))>0 AND json_type(row_json,'$.device_id')='text' ELSE 0 END,0)=0 LIMIT 1`).get(id);
    if (damagedArchive || damagedAdmission) {
      this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,NULL,?,?)')
        .run(RemotePublicationKind.Session, id, '', owner.owner_user_id, owner.owner_scope_key);
      return;
    }
    const environments: Array<string | null> = [];
    const current = this.db.prepare('SELECT sync_environment FROM remote_sync WHERE local_id=?').get(id) as { sync_environment: string | null } | undefined;
    if (current) environments.push(current.sync_environment);
    for (const table of ['remote_sync_target_archives', 'remote_sync_admission_evidence']) {
      if (!exists(this.db, table)) continue;
      for (const row of this.db.prepare(`SELECT CASE WHEN json_valid(row_json) THEN json_extract(row_json,'$.sync_environment') END AS environment FROM ${table}
        WHERE table_name='remote_sync' AND CASE WHEN json_valid(row_json) THEN json_extract(row_json,'$.local_id') END=?`).iterate(id) as Iterable<{ environment: string | null }>) environments.push(row.environment);
    }
    const origins = environments.map(value => this.environmentOrigin(value)).filter((value): value is NonNullable<typeof value> => value !== null);
    const spaces = [...new Set(origins.flatMap(value => value.space ? [value.space] : []))];
    const routes = [...new Set(origins.flatMap(value => value.route ? [value.route] : []))];
    const unresolved = environments.some(value => value !== null && !this.environmentOrigin(value))
      || origins.length > 0 && environments.some(value => value === null);
    const space = !unresolved && spaces.length === 1 && !routes.length ? spaces[0] : null;
    const route = unresolved ? '' : !spaces.length && routes.length === 1 ? routes[0] : spaces.length + routes.length > 1 ? '' : null;
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,?,?,?)')
      .run(RemotePublicationKind.Session, id, route, space, owner.owner_user_id, owner.owner_scope_key);
  }
  inferLegacy(owner: RemoteOwner): void {
    if (!enabled(this.db)) return;
    for (const table of ['remote_sync_target_archives', 'remote_sync_admission_evidence']) if (exists(this.db, table))
      this.db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_publication_origin ON ${table}(CASE WHEN json_valid(row_json) THEN json_extract(row_json,'$.local_id') END) WHERE table_name='remote_sync'`);
    const damagedArchive = this.damagedArchive(owner);
    const hasSyncTable = exists(this.db, 'remote_sync');
    const syncedSessionClause = hasSyncTable
      ? 'AND EXISTS(SELECT 1 FROM remote_sync rs WHERE rs.local_id=o.session_id)'
      : '';
    for (const row of this.db.prepare(`SELECT session_id FROM cowork_session_ownership o WHERE owner_user_id=? AND owner_scope_key=? AND ownership_status='confirmed' ${syncedSessionClause} AND NOT EXISTS(SELECT 1 FROM remote_publication_origins p WHERE p.kind='session' AND p.local_id=o.session_id)`)
      .all(owner.userId, owner.scopeKey) as Array<{ session_id: string }>) this.inferSession(row.session_id, damagedArchive);
    if (!exists(this.db, 'agent_ownership')) return;
    const hasAgentCloudSync = (this.db.prepare('PRAGMA table_info(agent_ownership)').all() as Array<{ name: string }>)
      .some(column => column.name === 'cloud_sync_enabled');
    const syncedAgentClause = hasAgentCloudSync ? 'AND a.cloud_sync_enabled!=0' : '';
    const agents = this.db.prepare(`SELECT agent_id FROM agent_ownership a WHERE owner_kind='owned' ${syncedAgentClause} AND owner_user_id=? AND owner_scope_key=? AND (NOT EXISTS(SELECT 1 FROM remote_publication_origins p WHERE p.kind='agent' AND p.local_id=a.agent_id) OR EXISTS(SELECT 1 FROM remote_publication_origins p WHERE p.kind='agent' AND p.local_id=a.agent_id AND p.route IS NULL AND p.data_space_id IS NULL AND p.owner_user_id=a.owner_user_id AND p.owner_scope_key=a.owner_scope_key))`)
      .all(owner.userId, owner.scopeKey) as Array<{ agent_id: string }>;
    if (!agents.length) return;
    const agentSpaces = new Map<string, Set<string>>();
    let damagedCatalog = false;
    const unresolvedAgents = new Set<string>();
    const awaitingLegacyTargets = new Set<string>();
    for (const catalog of this.db.prepare("SELECT key,value FROM remote_state WHERE key>='agentCatalog:' AND key<'agentCatalog;'").all() as Array<{ key: string; value: string }>) {
      try {
        const scope = JSON.parse(catalog.key.slice('agentCatalog:'.length)) as string[];
        const legacy = scope.length === 3;
        const offset = legacy ? 0 : 1;
        if ((!legacy && scope.length !== 4) || scope[offset] !== owner.userId || scope[offset + 1] !== owner.scopeKey) continue;
        // Pre-target catalogs used [owner, scope, device]. Resolve only an
        // unambiguous authenticated account/device mapping, never the active route.
        const candidates = legacy && exists(this.db, 'remote_sync_targets')
          ? (this.db.prepare('SELECT target_id FROM remote_sync_targets WHERE owner_user_id=? AND owner_scope_key=? AND device_id=?')
            .all(owner.userId, owner.scopeKey, scope[2]) as Array<{ target_id: string }>).map(row => remotePublicationTargetSpace(this.db, row.target_id))
          : [legacy ? null : remotePublicationTargetSpace(this.db, scope[0])];
        const known = [...new Set(candidates)];
        const space = known.length === 1 ? known[0] : null;
        const value = JSON.parse(catalog.value) as { syncedItems?: Array<{ agentId: string }>; pending?: { items?: Array<{ agentId: string }> } };
        for (const item of [...(value.syncedItems || []), ...(value.pending?.items || [])]) {
          if (!space) {
            unresolvedAgents.add(item.agentId);
            // Activation calls migration before registering the first target.
            // Missing registration is retryable evidence, not a conflicting origin.
            if (legacy && candidates.every(candidate => candidate === null)) awaitingLegacyTargets.add(item.agentId);
            continue;
          }
          const spaces = agentSpaces.get(item.agentId) || new Set<string>(); spaces.add(space); agentSpaces.set(item.agentId, spaces);
        }
      } catch { damagedCatalog = true; /* Missing evidence cannot establish a sole source. */ }
    }
    let repairedWithRouteOnly = false;
    for (const { agent_id: id } of agents) {
      const spaces = agentSpaces.get(id) || new Set<string>();
      const catalogSpace = !damagedCatalog && !unresolvedAgents.has(id) && spaces.size === 1 ? [...spaces][0] : null;
      const claimed = !catalogSpace && !damagedCatalog && !unresolvedAgents.has(id) && spaces.size === 0
        && hasNoRemoteAgentPublicationAuthority(this.db, id)
        ? this.inferClaimedAgentOrigin(owner, id)
        : null;
      const space = catalogSpace ?? claimed?.dataSpaceId ?? null;
      const claimedRoute = catalogSpace ? null : claimed?.route ?? null;
      this.db.transaction(() => {
        this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,?,NULL,?,?)')
          .run(RemotePublicationKind.Agent, id, damagedCatalog || unresolvedAgents.has(id) && !awaitingLegacyTargets.has(id) || spaces.size > 1 ? '' : null, owner.userId, owner.scopeKey);
        if (!space && !claimedRoute) return;
        const repaired = this.db.prepare(`UPDATE remote_publication_origins
          SET route=COALESCE(route,?),data_space_id=COALESCE(data_space_id,?)
          WHERE kind='agent' AND local_id=? AND route IS NULL AND data_space_id IS NULL AND owner_user_id=? AND owner_scope_key=?`)
          .run(claimedRoute, space, id, owner.userId, owner.scopeKey).changes;
        if (repaired && !space && claimedRoute) repairedWithRouteOnly = true;
        // Re-project existing tasks as well as publishing the recovered catalog.
        // Atomic durable revisions survive a crash before the next sync tick.
        if (repaired && exists(this.db, 'remote_session_revisions')) {
          this.db.prepare(`INSERT INTO remote_session_revisions(session_id,revision,dirty_at)
            SELECT s.id,1,? FROM cowork_sessions s JOIN cowork_session_ownership o ON o.session_id=s.id
            WHERE s.agent_id=? AND o.ownership_status='confirmed' AND o.owner_user_id=? AND o.owner_scope_key=?
            ON CONFLICT(session_id) DO UPDATE SET revision=revision+1,dirty_at=excluded.dirty_at`)
            .run(Date.now(), id, owner.userId, owner.scopeKey);
        }
        if (repaired && exists(this.db, 'agent_ownership_dirty')) {
          this.db.prepare('INSERT OR IGNORE INTO agent_ownership_dirty VALUES (?)').run(id);
        }
      })();
    }
    if (repairedWithRouteOnly) this.promote(owner);
  }
  private inferClaimedAgentOrigin(owner: RemoteOwner, agentId: string): { route: string | null; dataSpaceId: string | null } | null {
    if (!exists(this.db, 'ownership_association_operations')) return null;
    const receipts = this.db.prepare(`SELECT manifest_json, remote_admissions_json FROM ownership_association_operations
      WHERE owner_user_id=? AND owner_scope_key=? AND target_kind=? AND target_id=? ORDER BY associated_at, operation_id`)
      .all(owner.userId, owner.scopeKey, OwnershipTargetKind.Agent, agentId) as Array<{ manifest_json: string; remote_admissions_json: string }>;
    if (!receipts.length) return null;
    const sessionIds = new Set<string>();
    const admissionKeys = new Set<string>();
    for (const receipt of receipts) {
      let manifest: { agentId?: unknown; associatedSessionIds?: unknown };
      let admissions: Record<string, unknown>;
      try {
        manifest = JSON.parse(receipt.manifest_json);
        admissions = JSON.parse(receipt.remote_admissions_json);
      } catch { return null; }
      if (!manifest || typeof manifest !== 'object' || manifest.agentId !== agentId
        || !Array.isArray(manifest.associatedSessionIds)
        || !admissions || typeof admissions !== 'object' || Array.isArray(admissions)) {
        return null;
      }
      for (const sid of manifest.associatedSessionIds) {
        if (typeof sid !== 'string' || !sid) return null;
        sessionIds.add(sid);
      }
      for (const key of Object.keys(admissions)) admissionKeys.add(key);
    }
    if (sessionIds.size > 0) {
      const spaces = new Set<string>();
      const routes = new Set<string>();
      for (const sessionId of sessionIds) {
        const origin = this.get(RemotePublicationKind.Session, sessionId);
        if (!origin || origin.owner_user_id !== owner.userId || origin.owner_scope_key !== owner.scopeKey) return null;
        if (origin.route === '') return null;
        if (!origin.data_space_id && !origin.route) return null;
        if (origin.data_space_id) spaces.add(origin.data_space_id);
        if (origin.route) {
          try { routes.add(normalize(origin.route)); } catch { return null; }
        }
      }
      if (spaces.size === 1) {
        return { route: routes.size === 1 ? [...routes][0] : null, dataSpaceId: [...spaces][0] };
      }
      if (spaces.size === 0 && routes.size === 1) {
        return { route: [...routes][0], dataSpaceId: null };
      }
      return null;
    }
    if (admissionKeys.size > 0 && exists(this.db, 'remote_sync_targets')) {
      const targets = this.db.prepare('SELECT target_id, device_id FROM remote_sync_targets WHERE owner_user_id=? AND owner_scope_key=?')
        .all(owner.userId, owner.scopeKey) as Array<{ target_id: string; device_id: string }>;
      const matchedSpaces = new Set<string>();
      for (const key of admissionKeys) {
        let matched = false;
        for (const target of targets) {
          if (payloadHash({ owner, environment: target.target_id, deviceId: target.device_id }) === key) {
            matched = true;
            const space = remotePublicationTargetSpace(this.db, target.target_id);
            if (!space) return null;
            matchedSpaces.add(space);
          }
        }
        if (!matched) return null;
      }
      if (matchedSpaces.size === 1) return { route: null, dataSpaceId: [...matchedSpaces][0] };
    }
    return null;
  }
  claimLegacyAgents(owner: RemoteOwner, deviceId: string, targetId: string, items: RemoteAgentCatalogItem[]): void {
    if (!enabled(this.db)) return;
    const space = remotePublicationTargetSpace(this.db, targetId);
    if (!space || space.startsWith('legacy-route:')) return;
    const pending = this.db.prepare("SELECT local_id,data_space_id FROM remote_publication_origins WHERE kind='agent' AND owner_user_id=? AND owner_scope_key=? AND substr(data_space_id,1,13)='legacy-route:'")
      .all(owner.userId, owner.scopeKey) as Array<{ local_id: string; data_space_id: string }>;
    if (!pending.length) return;
    const publications = this.db.prepare("SELECT key,value FROM remote_state WHERE key>='agentCatalog:' AND key<'agentCatalog;'").all() as Array<{ key: string; value: string }>;
    for (const origin of pending) {
      if (!this.spaces(owner, origin.data_space_id.slice('legacy-route:'.length)).includes(space)) continue;
      const current = items.find(item => item.agentId === origin.local_id); if (!current) continue;
      const proved = publications.some(publication => {
        try {
          const scope = JSON.parse(publication.key.slice('agentCatalog:'.length)) as string[];
          if (scope.length !== 4 || scope[1] !== owner.userId || scope[2] !== owner.scopeKey || scope[3] !== deviceId
            || remotePublicationTargetSpace(this.db, scope[0]) !== origin.data_space_id) return false;
          const saved = JSON.parse(publication.value) as { syncedItems?: RemoteAgentCatalogItem[]; pending?: { items?: RemoteAgentCatalogItem[] } };
          return [...(saved.syncedItems || []), ...(saved.pending?.items || [])].some(item => item.agentId === current.agentId && payloadHash(item) === payloadHash(current));
        } catch { return false; }
      });
      if (proved) this.db.prepare("UPDATE remote_publication_origins SET data_space_id=? WHERE kind='agent' AND local_id=? AND data_space_id=?")
        .run(space, origin.local_id, origin.data_space_id);
    }
  }
  claimSession(id: string, owner: RemoteOwner, targetId: string, verified: boolean): boolean {
    if (!enabled(this.db)) return true;
    if (remotePublicationAllowed(this.db, RemotePublicationKind.Session, id, owner, targetId)) return true;
    const origin = this.get(RemotePublicationKind.Session, id);
    const space = remotePublicationTargetSpace(this.db, targetId); if (!space) return false;
    const legacy = origin?.data_space_id?.startsWith('legacy-route:') && this.spaces(owner, origin.data_space_id.slice('legacy-route:'.length)).includes(space);
    if (verified && legacy && origin?.owner_user_id === owner.userId && origin.owner_scope_key === owner.scopeKey) {
      this.db.prepare('UPDATE remote_publication_origins SET data_space_id=? WHERE kind=? AND local_id=? AND data_space_id=?').run(space, RemotePublicationKind.Session, id, origin.data_space_id);
      return true;
    }
    if (!verified || origin?.data_space_id || origin && origin.route !== null) return false;
    this.db.prepare('INSERT OR IGNORE INTO remote_publication_origins VALUES(?,?,NULL,?,?,?)').run(RemotePublicationKind.Session, id, space, owner.userId, owner.scopeKey);
    this.db.prepare('UPDATE remote_publication_origins SET data_space_id=? WHERE kind=? AND local_id=? AND data_space_id IS NULL AND route IS NULL AND owner_user_id=? AND owner_scope_key=?')
      .run(space, RemotePublicationKind.Session, id, owner.userId, owner.scopeKey);
    return remotePublicationAllowed(this.db, RemotePublicationKind.Session, id, owner, targetId);
  }
}

export function remotePublicationAllowed(db: Database.Database, kind: Kind, id: string, owner: RemoteOwner, targetId: string): boolean {
  if (kind === RemotePublicationKind.Agent && id === AgentId.Main) return true;
  if (!enabled(db)) return true;
  const origin = prepareCached(db, 'SELECT * FROM remote_publication_origins WHERE kind=? AND local_id=?').get(kind, id) as Origin | undefined;
  const space = remotePublicationTargetSpace(db, targetId);
  return !!space && origin?.owner_user_id === owner.userId && origin.owner_scope_key === owner.scopeKey && origin.data_space_id === space;
}

export function remotePublicationForeign(db: Database.Database, id: string, owner: RemoteOwner, targetId: string): boolean {
  if (!enabled(db)) return false;
  const origin = prepareCached(db, 'SELECT * FROM remote_publication_origins WHERE kind=? AND local_id=?').get(RemotePublicationKind.Session, id) as Origin | undefined;
  const space = remotePublicationTargetSpace(db, targetId);
  if (origin?.data_space_id?.startsWith('legacy-route:') && space && prepareCached(db, 'SELECT 1 FROM remote_publication_routes WHERE owner_user_id=? AND owner_scope_key=? AND route=? AND data_space_id=?')
    .get(owner.userId, owner.scopeKey, origin.data_space_id.slice('legacy-route:'.length), space)) return false; // State lookup only; publication still requires claimSession proof.
  return !!origin && (origin.route !== null || !!origin.data_space_id) && !remotePublicationAllowed(db, RemotePublicationKind.Session, id, owner, targetId);
}

/** Indexed source filtering keeps foreign history out of the bounded admission page. */
export function remotePublicationPendingSql(db: Database.Database, owner: RemoteOwner, targetId: string, idSql: string): { sql: string; params: Array<string | null> } {
  if (!enabled(db)) return { sql: '1=1', params: [] };
  const space = remotePublicationTargetSpace(db, targetId);
  return { sql: `NOT EXISTS(SELECT 1 FROM remote_publication_origins origin WHERE origin.kind='session' AND origin.local_id=${idSql}
    AND (origin.route IS NOT NULL OR COALESCE(origin.data_space_id,'')<>'')
    AND NOT (? IS NOT NULL AND origin.owner_user_id IS ? AND origin.owner_scope_key IS ? AND origin.data_space_id IS ?)
    AND NOT (? IS NOT NULL AND substr(origin.data_space_id,1,13)='legacy-route:' AND EXISTS(SELECT 1 FROM remote_publication_routes r
      WHERE r.owner_user_id=? AND r.owner_scope_key=? AND r.route=substr(origin.data_space_id,14) AND r.data_space_id=?)))`,
    params: [space, owner.userId, owner.scopeKey, space, space, owner.userId, owner.scopeKey, space] };
}
