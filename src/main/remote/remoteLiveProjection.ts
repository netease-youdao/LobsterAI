import type Database from 'better-sqlite3';
import { createHash } from 'crypto';

import { isConversationArtifactFileName } from '../../shared/artifactPreview/displayPolicy';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { LanguageType } from '../i18n';
import { payloadHash, sameOwner, serverPayloadHash, stableJson } from './canonical';
import { type ArtifactProjectionJob, projectRemoteArtifacts, type RemoteArtifactProjection } from './remoteArtifactProjection';
import { matchesProjectedArtifact, projectDeliveryOutcomes, readDeliveryOutcome } from './remoteDeliveryOutcome';
import { type InputExpiry, inputExpiryKey } from './remoteInputExpiry';
import { liveRunFinished } from './remoteLiveFinalization';
import { isLiveIdentityValid, liveMetadataToolId, normalizeBoundedScalarMetadata, type NormalizedLiveMetadata, normalizeLiveMetadata, RemoteLiveEncodingError, RemoteLiveEncodingLimits, RemoteLiveMetadataMode } from './remoteLiveMetadata';
import { replyInputModel, replyMessageModelLabel, replyModelLabel, type ReplyModelPresetNames } from './remoteReplyModel';
import { redactReplyText, replyToolState, truncateRedactedBytes, truncateRedactedChars } from './remoteReplyProjection';
import { hasTaskUsageRunOrigin, isInheritedTaskUsage, readTaskUsageState, taskUsageForkAt, taskUsageVisible } from './remoteTaskCredits';

const SCALAR_ID_KEYS = ['remoteRunId', 'remoteCommandId', 'toolUseId', 'toolCallId'] as const;
const SCALAR_BOOL_KEYS = ['isStreaming', 'isFinal', 'isError', 'isCancelled', 'isThinking'] as const;
const SCALAR_LABEL_KEYS = ['kind', 'status', 'model', 'resolvedModelId', 'modelPresetId', 'toolName'] as const;
const SCALAR_PUBLIC_FIELD_BYTES = 16 * 1024;
const SCALAR_ERROR_BYTES = 8 * 1024;
const OVERSIZED_METADATA_SELECT_SQL = [
  'json_valid(metadata) AS valid',
  'CASE WHEN json_valid(metadata) THEN json_type(metadata) END AS root_type',
  ...SCALAR_ID_KEYS.flatMap(key => [
    `CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.${key}') END AS ${key}_type`,
    `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.${key}')='text' THEN octet_length(json_extract(metadata,'$.${key}')) END AS ${key}_len`,
    `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.${key}')='text' AND octet_length(json_extract(metadata,'$.${key}'))<=128 THEN json_extract(metadata,'$.${key}') END AS ${key}_val`,
  ]),
  ...SCALAR_BOOL_KEYS.map(key => `CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.${key}') END AS ${key}_type`),
  ...SCALAR_LABEL_KEYS.flatMap(key => key === 'toolName' ? [
    "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.toolName') END AS toolName_type",
    "CASE WHEN json_valid(metadata) AND json_type(metadata,'$.toolName')='text' THEN substr(json_extract(metadata,'$.toolName'),1,512) END AS toolName_val",
  ] : [
    `CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.${key}') END AS ${key}_type`,
    `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.${key}')='text' THEN octet_length(json_extract(metadata,'$.${key}')) END AS ${key}_len`,
    `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.${key}')='text' AND octet_length(json_extract(metadata,'$.${key}'))<=4096 THEN json_extract(metadata,'$.${key}') END AS ${key}_val`,
  ]),
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.error') END AS error_type",
  "CASE WHEN json_valid(metadata) AND json_type(metadata,'$.error')='text' THEN octet_length(json_extract(metadata,'$.error')) END AS error_len",
  `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.error')='text' AND octet_length(json_extract(metadata,'$.error'))<=${SCALAR_ERROR_BYTES} THEN json_extract(metadata,'$.error') END AS error_text`,
  "CASE WHEN json_valid(metadata) AND json_type(metadata,'$.error') IN ('integer','real') THEN json_extract(metadata,'$.error') END AS error_num",
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.toolInput') END AS toolInput_type",
  `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.toolInput') IN ('object','array','text','integer','real','true','false') AND octet_length(json_extract(metadata,'$.toolInput'))<=${SCALAR_PUBLIC_FIELD_BYTES} THEN json_extract(metadata,'$.toolInput') END AS toolInput_val`,
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.toolResult') END AS toolResult_type",
  `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.toolResult')='text' AND octet_length(json_extract(metadata,'$.toolResult'))<=${SCALAR_PUBLIC_FIELD_BYTES} THEN json_extract(metadata,'$.toolResult') END AS toolResult_val`,
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.selectedTextSnippets') END AS snippets_type",
  `CASE WHEN json_valid(metadata) AND json_type(metadata,'$.selectedTextSnippets')='array' AND octet_length(json_extract(metadata,'$.selectedTextSnippets'))<=${RemoteLiveEncodingLimits.RawMetadataBytes} THEN json_extract(metadata,'$.selectedTextSnippets') END AS snippets_json`,
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.browserAnnotations') END AS browserAnnotations_type",
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.imageEdits') END AS imageEdits_type",
  "CASE WHEN json_valid(metadata) THEN json_type(metadata,'$.errorDetail') END AS errorDetail_type",
  "CASE WHEN json_valid(metadata) AND json_type(metadata,'$.turnUsage')='object' AND octet_length(json_extract(metadata,'$.turnUsage'))<=4096 THEN json_extract(metadata,'$.turnUsage') END AS turnUsage_json",
].join(', ');

function readOversizedMetadataScalars(
  db: Database.Database,
  localId: string,
  messageId: string,
  mode: typeof RemoteLiveMetadataMode[keyof typeof RemoteLiveMetadataMode],
  options?: { message?: { type: string; content: string }; annotationLanguage?: LanguageType; turnDetailsSupported?: boolean; taskCreditsSupported?: boolean },
): NormalizedLiveMetadata {
  const row = db.prepare(`SELECT ${OVERSIZED_METADATA_SELECT_SQL} FROM cowork_messages WHERE session_id=? AND id=?`)
    .get(localId, messageId) as Record<string, any> | undefined;
  if (!row || row.valid !== 1 || row.root_type !== 'object') throw new Error(RemoteLiveEncodingError.MetadataInvalid);
  const source: Record<string, unknown> = {};
  for (const key of SCALAR_ID_KEYS) {
    const type = row[`${key}_type`];
    if (type === null || type === undefined) continue;
    if (type === 'null') { source[key] = null; continue; }
    if (type !== 'text') { source[key] = 42; continue; }
    source[key] = typeof row[`${key}_val`] === 'string' ? row[`${key}_val`] : 'x'.repeat(65);
  }
  for (const key of SCALAR_BOOL_KEYS) {
    const type = row[`${key}_type`];
    if (type === null || type === undefined) continue;
    if (type === 'true') source[key] = true;
    else if (type === 'false') source[key] = false;
    else source[key] = 'invalid';
  }
  for (const key of SCALAR_LABEL_KEYS) {
    const type = row[`${key}_type`];
    if (type === null || type === undefined || type === 'null') continue;
    if (type !== 'text') { source[key] = 42; continue; }
    if (key !== 'toolName' && (typeof row[`${key}_len`] !== 'number' || row[`${key}_len`] > 4096)) {
      throw new Error(RemoteLiveEncodingError.MetadataBudget);
    }
    source[key] = row[`${key}_val`];
  }
  let publicFieldsOmitted = false;
  const errorType = row.error_type;
  if (errorType === 'text') {
    if (typeof row.error_text === 'string') source.error = row.error_text;
    else {
      source.error = (row.error_len || 0) > 0;
      if (mode === RemoteLiveMetadataMode.Message && (options?.message?.type === 'tool_result' || options?.message?.type === 'system')) {
        publicFieldsOmitted = true;
      }
    }
  } else if (errorType === 'integer' || errorType === 'real') {
    source.error = Boolean(row.error_num);
  } else if (errorType === 'true' || errorType === 'object' || errorType === 'array') {
    source.error = true;
  }
  if (mode === RemoteLiveMetadataMode.Message) {
    const messageType = options?.message?.type;
    if (messageType === 'tool_use' && row.toolInput_type && row.toolInput_type !== 'null') {
      if (row.toolInput_type === 'true') source.toolInput = true;
      else if (row.toolInput_type === 'false') source.toolInput = false;
      else if ((row.toolInput_type === 'object' || row.toolInput_type === 'array') && typeof row.toolInput_val === 'string') {
        try { source.toolInput = JSON.parse(row.toolInput_val); } catch { publicFieldsOmitted = true; }
      } else if (row.toolInput_val !== null && row.toolInput_val !== undefined) {
        source.toolInput = row.toolInput_val;
      } else {
        publicFieldsOmitted = true;
      }
    }
    if (messageType === 'tool_result' && !options?.message?.content && row.toolResult_type === 'text') {
      if (typeof row.toolResult_val === 'string') source.toolResult = row.toolResult_val;
      else publicFieldsOmitted = true;
    }
    if (messageType === 'user') {
      if (typeof row.snippets_json === 'string') source.selectedTextSnippets = JSON.parse(row.snippets_json);
      else if (row.snippets_type === 'array') publicFieldsOmitted = true;
      if ((row.browserAnnotations_type && row.browserAnnotations_type !== 'null')
        || (row.imageEdits_type && row.imageEdits_type !== 'null')) {
        publicFieldsOmitted = true;
      }
      if (options?.taskCreditsSupported && typeof row.turnUsage_json === 'string') {
        try { source.turnUsage = JSON.parse(row.turnUsage_json); } catch { /* Ignore unreadable optional turn usage. */ }
      }
    }
    if (messageType === 'system' && row.errorDetail_type && row.errorDetail_type !== 'null') {
      publicFieldsOmitted = true;
    }
  }
  return normalizeBoundedScalarMetadata(source, mode, { ...options, publicFieldsOmitted });
}

export interface LiveProjectionInput { replyModelLabelSupported?: boolean; annotationLanguage?: LanguageType; database: string; localId: string; sessionId: string; deviceId: string; owner: RemoteOwner; objectId: string; revision: string; objectKind?: 'message' | 'tool'; environment?: string; modelPresetNames?: ReplyModelPresetNames; turnDetailsSupported?: boolean; taskCreditsSupported?: boolean }
export interface LiveToolSource { messageId: string; toolId: string; sourceRevision: string }
/** Local diagnostics; tool values sum only the source rows actually read by this job. */
export interface LiveEncodingStats { rawMetadataBytes: number; normalizedMetadataBytes: number }
export interface LiveProjection { hasAnnotationText?: boolean; resolvedModelLabel?: string; toolSource?: LiveToolSource; encodingStats?: LiveEncodingStats; objectKind: 'message' | 'tool'; objectId: string; sourceObjectRevision: string; representation: 'complete' | 'desktop_only'; payloadHash: string; payload: Record<string, any> }
/** Read one bounded source object. No historic projection, outbox or NOS is consulted. */
export function projectLiveMessage(db: Database.Database, input: LiveProjectionInput): LiveProjection | null {
  return db.transaction((): LiveProjection | null => {
    const owner = db.prepare('SELECT owner_user_id,owner_scope_key,ownership_status FROM cowork_session_ownership WHERE session_id=?').get(input.localId) as any;
    const binding = db.prepare('SELECT session_id,device_id,migration_frozen FROM remote_sync WHERE local_id=?').get(input.localId) as any;
    if (!owner || owner.ownership_status !== 'confirmed' || !sameOwner({ userId: owner.owner_user_id, scopeKey: owner.owner_scope_key }, input.owner)
      || !binding || binding.session_id !== input.sessionId || binding.device_id !== input.deviceId || binding.migration_frozen) throw new Error(RemoteLiveEncodingError.OwnerChanged);
    if (input.objectKind === 'tool') return projectLiveTool(db, input);
    const revision = db.prepare('SELECT revision,deleted FROM remote_live_revisions WHERE session_id=? AND object_id=?').get(input.localId, input.objectId) as { revision: number; deleted: number } | undefined;
    if (!revision || revision.deleted || String(revision.revision) !== input.revision) return null;
    const row = db.prepare(`SELECT id,session_id,type,created_at,sequence,
      length(CAST(content AS BLOB)) AS content_bytes,length(CAST(metadata AS BLOB)) AS metadata_bytes,
      CASE WHEN octet_length(content)<=${RemoteLiveEncodingLimits.ContentBytes} THEN content ELSE substr(content,1,1024) END AS content,
      CASE WHEN octet_length(metadata)<=${RemoteLiveEncodingLimits.RawMetadataBytes} THEN metadata ELSE NULL END AS metadata
      FROM cowork_messages WHERE session_id=? AND id=?`).get(input.localId, input.objectId) as any;
    if (!row || !['user', 'assistant', 'system', 'tool_use', 'tool_result'].includes(row.type)) return null;
    const contentBytes = row.content_bytes ?? 0;
    if (!Number.isSafeInteger(contentBytes) || contentBytes < 0) throw new Error(RemoteLiveEncodingError.ContentSizeUnknown);
    const contentOversized = contentBytes > RemoteLiveEncodingLimits.ContentBytes;
    const metadataBytes = row.metadata_bytes ?? 0;
    if (!Number.isSafeInteger(metadataBytes) || metadataBytes < 0 || metadataBytes > RemoteLiveEncodingLimits.HardRawMetadataBytes) {
      throw new Error(RemoteLiveEncodingError.RawMetadataBudget);
    }
    const isToolMessage = row.type === 'tool_use' || row.type === 'tool_result';
    let normalized: NormalizedLiveMetadata;
    try {
      normalized = metadataBytes > RemoteLiveEncodingLimits.RawMetadataBytes
        ? readOversizedMetadataScalars(db, input.localId, row.id, RemoteLiveMetadataMode.Message, {
          message: row, annotationLanguage: input.annotationLanguage, taskCreditsSupported: input.taskCreditsSupported, turnDetailsSupported: input.turnDetailsSupported,
        })
        : normalizeLiveMetadata(row.metadata, row.metadata_bytes, RemoteLiveMetadataMode.Message, row, input.annotationLanguage, input.taskCreditsSupported, input.turnDetailsSupported);
    } catch (error) {
      // Legacy nested or provider-specific tool call IDs cannot enter the wire contract; drop the process step as local_only.
      if (isToolMessage && error instanceof Error && error.message === RemoteLiveEncodingError.ToolIdentityUnsupported) return null;
      throw error;
    }
    const metadata = normalized.metadata;
    if (!normalized.isPublic(row)) return null;
    const toolSource = isToolMessage
      ? { messageId: row.id, toolId: liveMetadataToolId(metadata, row.id), sourceRevision: input.revision } : undefined;
    const readState = (key: string): any => {
      const value = db.prepare('SELECT value FROM remote_state WHERE key=?').get(key) as { value: string } | undefined;
      return value ? JSON.parse(value.value) : null;
    };
    const targetHistory = readState(`syncTargetHistory:${input.localId}`);
    const foreign = new Set<string>(targetHistory?.runIds || []);
    const command = targetHistory?.targetId && metadata.remoteCommandId && !metadata.remoteRunId
      ? readState(`inbox:${targetHistory.targetId}:${metadata.remoteCommandId}`) || readState(`inbox:${metadata.remoteCommandId}`) : null;
    const foreignMessage = foreign.has(metadata.remoteRunId)
      || !!(targetHistory?.targetId && metadata.remoteCommandId && !metadata.remoteRunId && command?.targetId !== targetHistory.targetId);
    const forkedAt = taskUsageForkAt(db, input.localId);
    const inheritedFromFork = isInheritedTaskUsage(row.created_at, forkedAt);
    const ownRun = (id: string): boolean => readState(`run:${input.localId}`)?.runId === id
      || !!readState(`runHistory:${input.localId}:${id}`);
    const unownedRun = !!metadata.remoteRunId && !ownRun(metadata.remoteRunId)
      && (inheritedFromFork || readState(`liveUnownedRun:${input.localId}:${metadata.remoteRunId}`) === true);
    const runId = metadata.remoteRunId && !foreign.has(metadata.remoteRunId) && !unownedRun ? metadata.remoteRunId : null;
    if (runId && readState(`runPublished:${runId}`) === false) return null;
    let content = redactReplyText(row.content || '');
    const prepared = runId ? readState(`inputRun:${runId}`) : null;
    const desktop = runId ? readState(`desktopInputRun:${runId}`) : null;
    const model = prepared?.inputModel ?? (desktop && sameOwner(desktop.owner, input.owner) ? desktop.inputModel : null);
    let contentOverridden = false;
    if (row.type === 'user' && runId) {
      if (prepared) { content = redactReplyText(prepared.input.text); contentOverridden = true; }
      else if (desktop && sameOwner(desktop.owner, input.owner)) { content = redactReplyText(desktop.text); contentOverridden = true; }
    }
    const effectiveContentOversized = contentOversized && !contentOverridden;
    const blocks: Record<string, any>[] = effectiveContentOversized ? [] : normalized.blocks({ ...row, content });
    if (row.type === 'user' && !effectiveContentOversized) content = blocks.map(block => block.text).filter(Boolean).join('\n\n') || content;
    if (!effectiveContentOversized && row.type === 'user' && prepared) for (const asset of prepared.input.attachments || []) blocks.push({ type: 'attachment',
      assetId: asset.assetId, version: asset.version, name: asset.fileName, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, availability: 'ready', intent: asset.intent });
    if (!effectiveContentOversized && row.type === 'user' && desktop && sameOwner(desktop.owner, input.owner)) for (const [index, source] of (desktop.attachments || []).entries()) {
      const job = readState(`desktopAsset:${row.id}:${index}`);
      if (job?.availability === 'ready' && job.uploadedAsset && job.environment === input.environment) {
        const asset = job.uploadedAsset; blocks.push({ type: 'attachment', assetId: asset.assetId, version: asset.version, name: asset.fileName,
          mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, availability: 'ready', intent: asset.intent });
      } else blocks.push({ type: 'artifact', artifactId: job?.uploadRequestId || payloadHash([row.id,index]), name: source.fileName,
        mimeType: source.mimeType, sizeBytes: source.sizeBytes, availability: 'desktop_only' });
    }
    if (blocks.some(block => block.type === 'attachment')) {
      const expiry: InputExpiry | null = readState(inputExpiryKey(input.sessionId, input.deviceId, row.id));
      if (expiry?.handles.length) for (const [i, block] of blocks.entries()) {
        if (block.type !== 'attachment' || !expiry.handles.includes(block.assetId)) continue;
        blocks[i] = { type: 'artifact', artifactId: payloadHash([row.id, block.assetId]), name: block.name,
          mimeType: block.mimeType, sizeBytes: block.sizeBytes, availability: 'desktop_only' };
      }
    }
    if (!effectiveContentOversized) blocks.push(...liveArtifactBlocks(db, input, row.id));
    const blockBytes = Buffer.byteLength(stableJson(blocks));
    const originalBytes = effectiveContentOversized
      ? Math.max(blockBytes, contentBytes)
      : normalized.publicFieldsOmitted && metadataBytes > RemoteLiveEncodingLimits.RawMetadataBytes
        ? Math.max(blockBytes, metadataBytes)
        : blockBytes;
    const omitted = effectiveContentOversized || normalized.publicFieldsOmitted || originalBytes > RemoteLiveEncodingLimits.InlineBytes;
    let usageVisible = false;
    if (input.taskCreditsSupported && row.type === 'user' && metadata.turnUsage && !inheritedFromFork) {
      try { usageVisible = taskUsageVisible(metadata, readTaskUsageState(db, `syncTargetHistory:${input.localId}`),
        key => readTaskUsageState(db, key), id => hasTaskUsageRunOrigin(db, input.localId, id)); } catch { /* Invalid optional attribution cannot expose a usage snapshot. */ }
    }
    const modelLabel = input.replyModelLabelSupported && !foreignMessage
      && (!desktop || sameOwner(desktop.owner, input.owner))
      ? replyMessageModelLabel(db, input.localId, row, metadata, input.modelPresetNames, prepared?.modelPresetId, foreign) : null;
    const payload: Record<string, any> = {
      ...(modelLabel ? { modelLabel } : {}),
      messageId: row.id, ordinal: String(Math.max(1, row.sequence || 1)), runId,
      commandId: runId ? metadata.remoteCommandId || null : null,
      role: isToolMessage ? 'tool' : row.type === 'system' ? 'notice' : row.type, status: metadata.isStreaming && !liveRunFinished(db, input.localId, runId) ? 'streaming' : 'complete',
      createdAt: new Date(row.created_at).toISOString(), projectionVersion: 4,
      displayOrdinal: String(Math.max(1, row.sequence || 1)), contentState: omitted ? 'desktop_only' : 'complete',
      // Only structured blocks identify tool activity when clients render a reply.
      preview: isToolMessage ? '' : truncateRedactedBytes(content, 1000),
      originalContentBytes: String(originalBytes),
      blocks: omitted ? [] : blocks,
      ...(usageVisible ? { turnUsage: metadata.turnUsage } : {}),
      ...(model ? { inputModel: replyInputModel(row.type, metadata, model, input.modelPresetNames, prepared?.modelPresetId) } : {}),
      ...(omitted ? { contentUnavailableReason: 'CONTENT_LIMIT_EXCEEDED' } : {}),
    };
    const resolvedModelLabel = modelLabel ?? (model && (row.type === 'user' || row.type === 'assistant') ? replyModelLabel(metadata, input.modelPresetNames, prepared?.modelPresetId) : null);
    return { objectKind: 'message', objectId: row.id, sourceObjectRevision: input.revision,
      ...(row.type === 'user' && normalized.hasAnnotationText ? { hasAnnotationText: true } : {}),
      ...(resolvedModelLabel ? { resolvedModelLabel } : {}), ...(toolSource ? { toolSource } : {}),
      encodingStats: { rawMetadataBytes: metadataBytes, normalizedMetadataBytes: normalized.normalizedBytes },
      representation: omitted ? 'desktop_only' : 'complete', payloadHash: serverPayloadHash(payload), payload };
  })();
}

function projectLiveTool(db: Database.Database, input: LiveProjectionInput): LiveProjection | null {
  const revision = db.prepare('SELECT revision FROM remote_live_tools WHERE session_id=? AND tool_id=?').get(input.localId, input.objectId) as { revision: number } | undefined;
  if (!revision || String(revision.revision) !== input.revision) return null;
  if (!isLiveIdentityValid(input.objectId)) return null;
  // Select sizes before payloads; at most 256 KiB is parsed in JS while oversized valid JSON rows use SQLite scalar extraction up to the 16 MiB hard cap.
  const rows = db.prepare(`SELECT m.id,m.type,m.created_at,m.sequence,octet_length(m.metadata) AS metadata_bytes
    FROM remote_live_tool_sources t JOIN cowork_messages m ON m.id=t.message_id AND m.session_id=t.session_id
    WHERE t.session_id=? AND t.tool_id=? ORDER BY m.sequence DESC LIMIT 16`).all(input.localId, input.objectId) as any[];
  if (!rows.length) return null;
  let remainingParse: number = RemoteLiveEncodingLimits.RawMetadataBytes;
  let rawMetadataBytes = 0;
  let normalizedBytes = 0;
  const readMetadata = (row: any): Record<string, any> => {
    if (!['tool_use', 'tool_result'].includes(row.type)) throw new Error(RemoteLiveEncodingError.IdentityInvalid);
    const rowBytes = row.metadata_bytes ?? 0;
    if (row.metadata_bytes !== null && (!Number.isSafeInteger(rowBytes) || rowBytes < 0
      || rawMetadataBytes + rowBytes > RemoteLiveEncodingLimits.HardRawMetadataBytes)) {
      throw new Error(RemoteLiveEncodingError.RawMetadataBudget);
    }
    let normalized: NormalizedLiveMetadata;
    if (rowBytes <= remainingParse) {
      const source = db.prepare(`SELECT CASE WHEN octet_length(metadata)<=? THEN metadata ELSE NULL END AS metadata
        FROM cowork_messages WHERE session_id=? AND id=?`).get(remainingParse, input.localId, row.id) as { metadata: string | null } | undefined;
      if (!source) throw new Error(RemoteLiveEncodingError.IdentityInvalid);
      normalized = normalizeLiveMetadata(source.metadata, row.metadata_bytes, RemoteLiveMetadataMode.Tool);
      remainingParse -= rowBytes;
    } else {
      normalized = readOversizedMetadataScalars(db, input.localId, row.id, RemoteLiveMetadataMode.Tool);
    }
    rawMetadataBytes += rowBytes;
    normalizedBytes += normalized.normalizedBytes;
    if (liveMetadataToolId(normalized.metadata, row.id) !== input.objectId) throw new Error(RemoteLiveEncodingError.IdentityInvalid);
    return normalized.metadata;
  };
  const latest = rows[0];
  if (!latest.metadata_bytes) throw new Error(RemoteLiveEncodingError.MetadataInvalid);
  const metadata = readMetadata(latest);
  let name = metadata.toolName;
  if (!name) for (const row of rows.slice(1)) { name = readMetadata(row).toolName; if (name) break; }
  if (!name) {
    const fallback = db.prepare(`SELECT id,type,created_at,sequence,octet_length(metadata) AS metadata_bytes
      FROM cowork_messages
      WHERE session_id=? AND type IN ('tool_use','tool_result')
        AND octet_length(metadata)<=${RemoteLiveEncodingLimits.HardRawMetadataBytes}
        AND json_valid(metadata)
        AND COALESCE(json_extract(metadata,'$.toolUseId'),json_extract(metadata,'$.toolCallId'),id)=?
        AND json_type(metadata,'$.toolName')='text'
        AND length(json_extract(metadata,'$.toolName'))>0
      ORDER BY sequence DESC LIMIT 1`).get(input.localId, input.objectId) as any;
    if (fallback) name = readMetadata(fallback).toolName;
  }
  if (typeof name !== 'string' || !name) return null;
  const read = (key: string): any => { const row = db.prepare('SELECT value FROM remote_state WHERE key=?').get(key) as { value: string } | undefined; return row ? JSON.parse(row.value) : null; };
  const ownToolRun = !!metadata.remoteRunId
    && (read(`run:${input.localId}`)?.runId === metadata.remoteRunId || !!read(`runHistory:${input.localId}:${metadata.remoteRunId}`));
  const unownedToolRun = !!metadata.remoteRunId && !ownToolRun
    && (isInheritedTaskUsage(latest.created_at, taskUsageForkAt(db, input.localId))
      || read(`liveUnownedRun:${input.localId}:${metadata.remoteRunId}`) === true);
  const runId = !unownedToolRun ? metadata.remoteRunId || null : null;
  if (runId && (read(`runPublished:${runId}`) === false || (read(`syncTargetHistory:${input.localId}`)?.runIds || []).includes(runId))) return null;
  const status = replyToolState(latest.type, metadata);
  const payload: Record<string, any> = { toolCallId: input.objectId, runId, name: truncateRedactedChars(name, 128),
    status, summary: '', startedAt: new Date(rows.at(-1).created_at).toISOString(),
    finishedAt: ['succeeded','failed','cancelled'].includes(status) ? new Date(latest.created_at).toISOString() : null, error: null };
  return { objectKind: 'tool', objectId: input.objectId, sourceObjectRevision: input.revision, representation: 'complete',
    encodingStats: { rawMetadataBytes, normalizedMetadataBytes: normalizedBytes },
    payloadHash: serverPayloadHash(payload), payload };
}

function liveArtifactBlocks(db: Database.Database, input: LiveProjectionInput, messageId: string): Record<string, unknown>[] {
  if (!input.environment) return [];
  const prefix = `fileOutput:${createHash('sha256').update(JSON.stringify([input.environment,input.owner,input.deviceId])).digest('hex')}:${input.localId}:`;
  const jobs = db.prepare('SELECT value FROM remote_state WHERE key>=? AND key<? AND length(CAST(value AS BLOB))<=131072 LIMIT 64')
    .all(prefix,`${prefix}\uffff`) as Array<{ value: string }>;
  const projected: RemoteArtifactProjection[] = [];
  for (const row of jobs) {
    try {
      const job = JSON.parse(row.value) as ArtifactProjectionJob & { owner: RemoteOwner; environment: string; deviceId: string; localSessionId: string };
      if (sameOwner(job.owner,input.owner) && job.environment === input.environment && job.deviceId === input.deviceId && job.localSessionId === input.localId)
        projected.push(...projectRemoteArtifacts([job],messageId));
    } catch { /* One damaged file display never removes the message text. */ }
  }
  const outcome = readDeliveryOutcome(db, { owner: input.owner, environment: input.environment, deviceId: input.deviceId }, input.localId, messageId);
  if (outcome) projected.push(...projectDeliveryOutcomes(projected, [outcome], messageId));
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_local_artifacts'").get()) {
    const local = db.prepare(`SELECT a.id,a.file_name,a.extension,a.size_bytes,a.availability FROM library_local_artifacts a
      JOIN library_artifact_sessions r ON r.artifact_id=a.id WHERE r.session_id=? AND r.last_message_id=? ORDER BY a.id LIMIT 64`)
      .all(input.localId,messageId) as any[];
    for (const item of local) if (isConversationArtifactFileName(item.file_name) && !matchesProjectedArtifact(projected, item)) projected.push({ localArtifactId: item.id, block: {
      type: 'artifact', artifactId: item.id, name: String(item.file_name).split(/[\\/]/u).at(-1)!.slice(0,128),
      mimeType: 'application/octet-stream', sizeBytes: Number.isSafeInteger(item.size_bytes) && item.size_bytes >= 0 ? String(item.size_bytes) : null,
      availability: item.availability === 'missing' ? 'missing' : 'desktop_only',
    } });
  }
  return projected.flatMap(item => item.block ? [item.block] : []);
}
