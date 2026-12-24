import type Database from 'better-sqlite3';
import { createHash } from 'crypto';

import { isConversationArtifactFileName } from '../../shared/artifactPreview/displayPolicy';
import type { RemoteOwner } from '../../shared/remote/constants';
import { sameOwner, stableJson } from './canonical';
import { type RemoteArtifactProjection, remoteArtifactReasons } from './remoteArtifactProjection';

export const FILE_DELIVERY_OUTCOME_PREFIX = 'fileDeliveryOutcome:' as const;
export const MAX_OUTCOMES_PER_MESSAGE = 20;
export const OUTCOME_ARTIFACT_ID_PREFIX = 'outcome_' as const;

export const DeliveryOutcomeState = {
  NeedsConfirmation: 'needs_confirmation',
  Blocked: 'blocked',
} as const;
export type DeliveryOutcomeState = typeof DeliveryOutcomeState[keyof typeof DeliveryOutcomeState];

export interface DeliveryOutcomeScope {
  owner: RemoteOwner;
  environment: string;
  deviceId: string;
}

export interface DeliveryOutcomeItem {
  name: string;
  sizeBytes: string | null;
  state: DeliveryOutcomeState;
  /** Internal reason; projection emits only entries in `remoteArtifactReasons`. */
  reason: string;
  updatedAt: number;
  explicitDelivery?: true;
  localArtifactId?: string;
}

export interface DeliveryOutcomeRecord {
  owner: RemoteOwner;
  environment: string;
  deviceId: string;
  localSessionId: string;
  messageId: string;
  runId: string;
  items: Record<string, DeliveryOutcomeItem>;
}

const VALID_STATES = new Set<string>(Object.values(DeliveryOutcomeState));
const PATH_HASH_RE = /^[a-f0-9]{16,64}$/u;
const SAFE_BASENAME_MAX = 128;

export function deliveryScopeHash(environment: string, owner: RemoteOwner, deviceId: string): string {
  return createHash('sha256').update(JSON.stringify([environment, owner, deviceId])).digest('hex');
}

export function deliveryOutcomePrefix(scope: DeliveryOutcomeScope): string {
  return `${FILE_DELIVERY_OUTCOME_PREFIX}${deliveryScopeHash(scope.environment, scope.owner, scope.deviceId)}:`;
}

export function deliveryOutcomeKey(scope: DeliveryOutcomeScope, sessionId: string, messageId: string): string {
  return `${deliveryOutcomePrefix(scope)}${sessionId}:${messageId}`;
}

export function sanitizeOutcomeName(name: string): string {
  const leaf = String(name).split(/[\\/]/u).at(-1)?.trim() || '';
  return leaf.slice(0, SAFE_BASENAME_MAX);
}

export function parseDeliveryOutcomeRecord(raw: unknown): DeliveryOutcomeRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const owner = value.owner as Record<string, unknown> | undefined;
  if (!owner || typeof owner.userId !== 'string' || typeof owner.scopeKey !== 'string'
    || typeof value.environment !== 'string' || typeof value.deviceId !== 'string'
    || typeof value.localSessionId !== 'string' || typeof value.messageId !== 'string'
    || typeof value.runId !== 'string' || !value.items || typeof value.items !== 'object' || Array.isArray(value.items)) {
    return null;
  }
  const items: Record<string, DeliveryOutcomeItem> = {};
  for (const [hash, rawItem] of Object.entries(value.items as Record<string, unknown>)) {
    if (!PATH_HASH_RE.test(hash) || !rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const name = typeof item.name === 'string' ? sanitizeOutcomeName(item.name) : '';
    const state = typeof item.state === 'string' && VALID_STATES.has(item.state) ? item.state as DeliveryOutcomeState : null;
    if (!name || !state || typeof item.reason !== 'string' || typeof item.updatedAt !== 'number') continue;
    const sizeBytes = item.sizeBytes === null
      ? null
      : typeof item.sizeBytes === 'string' && /^\d+$/u.test(item.sizeBytes)
        ? item.sizeBytes
        : null;
    items[hash] = {
      name,
      sizeBytes,
      state,
      reason: item.reason,
      updatedAt: item.updatedAt,
      ...(item.explicitDelivery === true ? { explicitDelivery: true as const } : {}),
      ...(typeof item.localArtifactId === 'string' && item.localArtifactId.length > 0
        ? { localArtifactId: item.localArtifactId }
        : {}),
    };
  }
  return {
    owner: { userId: owner.userId, scopeKey: owner.scopeKey },
    environment: value.environment,
    deviceId: value.deviceId,
    localSessionId: value.localSessionId,
    messageId: value.messageId,
    runId: value.runId,
    items,
  };
}

function matchesScope(record: DeliveryOutcomeRecord, scope: DeliveryOutcomeScope): boolean {
  return sameOwner(record.owner, scope.owner)
    && record.environment === scope.environment
    && record.deviceId === scope.deviceId;
}

export function readDeliveryOutcome(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  sessionId: string,
  messageId: string,
): DeliveryOutcomeRecord | null {
  const row = db.prepare('SELECT value FROM remote_state WHERE key=? AND length(CAST(value AS BLOB))<=65536')
    .get(deliveryOutcomeKey(scope, sessionId, messageId)) as { value: string } | undefined;
  if (!row) return null;
  try {
    const parsed = parseDeliveryOutcomeRecord(JSON.parse(row.value));
    return parsed && matchesScope(parsed, scope) && parsed.localSessionId === sessionId && parsed.messageId === messageId
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function listSessionDeliveryOutcomes(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  sessionId: string,
  limit = 64,
): DeliveryOutcomeRecord[] {
  const prefix = `${deliveryOutcomePrefix(scope)}${sessionId}:`;
  const rows = db.prepare(
    'SELECT value FROM remote_state WHERE key>=? AND key<? AND length(CAST(value AS BLOB))<=65536 ORDER BY key LIMIT ?',
  ).all(prefix, `${prefix}\uffff`, limit) as Array<{ value: string }>;
  const out: DeliveryOutcomeRecord[] = [];
  for (const row of rows) {
    try {
      const parsed = parseDeliveryOutcomeRecord(JSON.parse(row.value));
      if (parsed && matchesScope(parsed, scope) && parsed.localSessionId === sessionId) out.push(parsed);
    } catch { /* Ignore malformed outcome records so message projection never fails. */ }
  }
  return out;
}

export function listScopeDeliveryOutcomes(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  limit = 200,
): Array<{ key: string; record: DeliveryOutcomeRecord }> {
  const prefix = deliveryOutcomePrefix(scope);
  const rows = db.prepare(
    'SELECT key, value FROM remote_state WHERE key>=? AND key<? AND length(CAST(value AS BLOB))<=65536 ORDER BY key LIMIT ?',
  ).all(prefix, `${prefix}\uffff`, limit) as Array<{ key: string; value: string }>;
  const out: Array<{ key: string; record: DeliveryOutcomeRecord }> = [];
  for (const row of rows) {
    try {
      const parsed = parseDeliveryOutcomeRecord(JSON.parse(row.value));
      if (parsed && matchesScope(parsed, scope)) out.push({ key: row.key, record: parsed });
    } catch { /* Ignore malformed outcome records. */ }
  }
  return out;
}

export function upsertDeliveryOutcomeItem(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  params: {
    sessionId: string;
    messageId: string;
    runId: string;
    pathHash: string;
    item: DeliveryOutcomeItem;
  },
): boolean {
  const name = sanitizeOutcomeName(params.item.name);
  if (!name || !PATH_HASH_RE.test(params.pathHash)) return false;
  const key = deliveryOutcomeKey(scope, params.sessionId, params.messageId);
  const existing = readDeliveryOutcome(db, scope, params.sessionId, params.messageId);
  const items: Record<string, DeliveryOutcomeItem> = existing ? { ...existing.items } : {};
  if (!Object.prototype.hasOwnProperty.call(items, params.pathHash)
    && Object.keys(items).length >= MAX_OUTCOMES_PER_MESSAGE) {
    return false;
  }
  const normalized: DeliveryOutcomeItem = {
    name,
    sizeBytes: params.item.sizeBytes,
    state: params.item.state,
    reason: params.item.reason,
    updatedAt: params.item.updatedAt,
    ...(params.item.explicitDelivery ? { explicitDelivery: true as const } : {}),
    ...(params.item.localArtifactId ? { localArtifactId: params.item.localArtifactId } : {}),
  };
  items[params.pathHash] = normalized;
  const next: DeliveryOutcomeRecord = {
    owner: { userId: scope.owner.userId, scopeKey: scope.owner.scopeKey },
    environment: scope.environment,
    deviceId: scope.deviceId,
    localSessionId: params.sessionId,
    messageId: params.messageId,
    runId: params.runId,
    items,
  };
  const serialized = stableJson(next);
  if (existing && stableJson(existing) === serialized) return false;
  db.prepare('INSERT INTO remote_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, serialized);
  return true;
}

export function removeDeliveryOutcomeItem(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  sessionId: string,
  messageId: string,
  pathHash: string,
): boolean {
  const key = deliveryOutcomeKey(scope, sessionId, messageId);
  const existing = readDeliveryOutcome(db, scope, sessionId, messageId);
  if (!existing || !Object.prototype.hasOwnProperty.call(existing.items, pathHash)) return false;
  const items = { ...existing.items };
  delete items[pathHash];
  if (Object.keys(items).length === 0) {
    db.prepare('DELETE FROM remote_state WHERE key=?').run(key);
    return true;
  }
  db.prepare('INSERT INTO remote_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, stableJson({ ...existing, items }));
  return true;
}

export function removeDeliveryOutcomeByArtifactId(
  db: Database.Database,
  scope: DeliveryOutcomeScope,
  sessionId: string,
  messageId: string,
  localArtifactId: string,
): boolean {
  const existing = readDeliveryOutcome(db, scope, sessionId, messageId);
  if (!existing) return false;
  const matched = Object.entries(existing.items).filter(([, item]) => item.localArtifactId === localArtifactId);
  if (!matched.length) return false;
  let changed = false;
  for (const [hash] of matched) {
    changed = removeDeliveryOutcomeItem(db, scope, sessionId, messageId, hash) || changed;
  }
  return changed;
}

/**
 * Append unindexed per-file delivery outcomes without duplicating any artifact
 * already projected by `fileOutput:` jobs.
 */
export function projectDeliveryOutcomes(
  existing: readonly RemoteArtifactProjection[],
  outcomes: readonly DeliveryOutcomeRecord[],
  messageId: string,
): RemoteArtifactProjection[] {
  if (!outcomes.length) return [];
  const coveredIds = new Set(existing.map(entry => entry.localArtifactId));
  const coveredNames = new Set(
    existing
      .map(entry => (typeof entry.block?.name === 'string' ? entry.block.name : undefined))
      .filter((name): name is string => Boolean(name)),
  );
  const appended: RemoteArtifactProjection[] = [];
  for (const record of outcomes) {
    if (record.messageId !== messageId) continue;
    for (const [pathHash, item] of Object.entries(record.items)) {
      if (item.localArtifactId && coveredIds.has(item.localArtifactId)) continue;
      if (!item.localArtifactId && coveredNames.has(item.name)) continue;
      if (!item.explicitDelivery && !isConversationArtifactFileName(item.name)) continue;
      const localArtifactId = item.localArtifactId || `${OUTCOME_ARTIFACT_ID_PREFIX}${pathHash}`;
      if (coveredIds.has(localArtifactId)) continue;
      coveredIds.add(localArtifactId);
      const includeReason = item.state === DeliveryOutcomeState.Blocked && remoteArtifactReasons.has(item.reason);
      appended.push({
        localArtifactId,
        ...(item.localArtifactId ? {} : { matchName: item.name, matchSizeBytes: item.sizeBytes }),
        block: {
          type: 'artifact',
          artifactId: localArtifactId,
          name: item.name,
          mimeType: 'application/octet-stream',
          sizeBytes: item.sizeBytes,
          availability: 'desktop_only',
          ...(includeReason ? { reason: item.reason } : {}),
        },
      });
    }
  }
  return appended;
}

/** Shared deduplication predicate so raw catalog rows never duplicate an outcome or job block. */
export function matchesProjectedArtifact(
  projected: readonly RemoteArtifactProjection[],
  artifact: { id: string; file_name: string; size_bytes?: number | null },
): boolean {
  const leaf = sanitizeOutcomeName(artifact.file_name);
  const size = typeof artifact.size_bytes === 'number' && Number.isSafeInteger(artifact.size_bytes) && artifact.size_bytes >= 0
    ? String(artifact.size_bytes)
    : null;
  return projected.some(entry => entry.localArtifactId === artifact.id
    || (entry.matchName !== undefined && entry.matchName === leaf
      && (entry.matchSizeBytes === null || entry.matchSizeBytes === undefined || entry.matchSizeBytes === size)));
}
