import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import { isWorkspaceEnvFileName } from '../../shared/artifactPreview/textFormats';
import {
  type RemoteOwner,
  RemoteRunStatus,
  type RemoteSyncFileIssue,
  RemoteSyncFileIssueKind,
  RemoteSyncFileIssueReason,
  RemoteSyncFileIssueStatus,
} from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { DesktopDeliveryAction, type DesktopDeliveryRequest, type DesktopDeliveryResult, DesktopDeliveryState } from '../../shared/remote/desktopDelivery';
import { negotiatedArtifactRule, previewRequiresUtf8, REMOTE_DIRECTORY_MIME_TYPE, type RemoteArtifactManifest, type RemoteFilePolicy, RemoteFileReason, remoteFileRule } from '../../shared/remote/files';
import type { RemoteInputAsset } from '../../shared/remote/input';
import { payloadHash, sameOwner, stableJson } from './canonical';
import { DesktopDeliveryHistory, type DesktopSource as Source, manualDeliveryUnavailable } from './desktopDeliveryHistory';
import type { DesktopInputSource } from './desktopInputMetadata';
import { hasRemoteArtifactSyncFailure, projectRemoteArtifacts, type RejectedArtifactMessage,type RemoteArtifactProjection, remoteArtifactReasons } from './remoteArtifactProjection';
import { touchAvailabilityMessage } from './remoteAvailabilitySource';
import { isCloudSyncExcludedSession } from './remoteCloudSyncPolicy';
import { captureCompatibleImagePreview, captureCompatibleWordPreview } from './remoteCompatiblePreview';
import { type DeliveredFileDependencies,RemoteDeliveredFileSync } from './remoteDeliveredFileSync';
import { deliveryPathHash, RemoteDeliveryLedger } from './remoteDeliveryLedger';
import { DeliveryOutcomeState, listScopeDeliveryOutcomes, projectDeliveryOutcomes, readDeliveryOutcome, removeDeliveryOutcomeByArtifactId, removeDeliveryOutcomeItem, upsertDeliveryOutcomeItem } from './remoteDeliveryOutcome';
import { type DesktopMessageAssetJob, uploadDesktopMessageAsset } from './remoteDesktopAssetUpload';
import { captureDocumentPreviewOnly } from './remoteDocumentPreviewOnly';
import { samePersistedRemoteEnvironment } from './remoteEnvironmentMigration';
import { remoteFileDiagnostic } from './remoteFileDiagnostics';
import { fileRequestRejection, fileRetryAllowed, nextFileRetry, RemoteFileContextRequired, RemoteFileRequestError, RemoteFileRetryPhase, type RemoteFileRetryState, RemoteFileWriterStale } from './remoteFileRetry';
import { captureRemoteFileSnapshot, remoteFileCacheDirectory, type RemoteFileSnapshot, verifyRemoteFileSnapshot } from './remoteFileSnapshots';
import { captureRemoteFileTelemetry, remoteFileRequestBytes, remoteFileRequestFailure, remoteFileRequestFailureFields, remoteFileRequestOperation, RemoteFileTelemetry as Telemetry,remoteFileTelemetryReason } from './remoteFileTelemetry';
import { requestRemoteFilePart } from './remoteFileTransferLog';
import { captureHtmlPreview, htmlBundleMode, type HtmlPreviewWatch, htmlWatchSignature } from './remoteHtmlPreview';
import { capturePreparedInputSnapshot, type RemotePreparedInputSource } from './remotePreparedInputSnapshots';
import type { RemoteStore } from './remoteStore';
import { captureSvgPreviewOnly } from './remoteSvgPreviewOnly';
import { archivedRemoteSyncReferences } from './remoteSyncTargetStore';
import { activeRemoteSyncTargetContext } from './remoteSyncTargetStore';
import { captureRemoteTelemetry } from './remoteTelemetry';
import { withRemoteTelemetryRequest } from './remoteTelemetryTransport';
import { captureWorkbookPreviewOnly } from './remoteWorkbookPreviewOnly';

const fileCapabilityUnsupported = 'CAPABILITY_UNSUPPORTED';
interface PublicationPreviews { previewBundle?: RemoteFileSnapshot; compatiblePreview?: RemoteFileSnapshot }
interface Publication extends PublicationPreviews {
  manual?: true;
  preview?: RemoteFileSnapshot; // Previously persisted HTML bundle.
  publicationId: string; captureSequence: string; messageId: string; runId: string; fileName: string; mimeType: string;
  snapshot: RemoteFileSnapshot; terminal: boolean; expectedLatestVersion?: string; assetId?: string; artifactVersion?: string;
  generation?: string; previewOnly?: { originalName: string; originalSha256: string }; artifactPreviewVersion?: '1'; explicitDelivery?: true;
  previewRecoveryAttempted?: true;
  capabilityRejectedAt?: number;
  capabilityRecoveryAttempted?: true;
  wordPreviewAttempted?: true;
}
interface ArtifactJob {
  owner: RemoteOwner; environment: string; deviceId: string; localSessionId: string; sessionId: string; localArtifactId: string;
  artifactId?: string; name: string; revision: string; latest: RemoteArtifactManifest['latest'];
  captureSequence: string; queue: Publication[]; htmlWatch?: HtmlPreviewWatch & { messageId: string; runId: string }; signature?: string; dirtyAt?: number; changedAt?: number; lastCaptureAt?: number;
  terminalCaptureRetries?: number;
  terminalRuns: string[]; references: Record<string, { runId: string; latest: NonNullable<RemoteArtifactManifest['latest']>; pinned: boolean; explicitDelivery?: true }>;
  completedPublications?: string[]; rejectedMessages?: Record<string, RejectedArtifactMessage>;
  messageId?: string; sizeBytes?: string;
  rename?: { operationId: string; name: string; expectedRevision?: string };
  reason?: string; retryAt?: number; retry?: RemoteFileRetryState;
}
interface InputJob extends DesktopMessageAssetJob {
  localSessionId: string; snapshot?: RemoteFileSnapshot; availability: string; uploadedAsset?: RemoteInputAsset; reason?: string; retryAt?: number; captureReason?: string; retry?: RemoteFileRetryState;
  environment?: string;
  preparedSource?: RemotePreparedInputSource;
}
interface Connection { owner: RemoteOwner; environment: string; deviceId: string; generation: string; routeEpoch?: number }
interface TerminalBoundary { owner: RemoteOwner; environment: string; deviceId: string; ordinal: string; finishedAt: string; userStopped?: boolean }
export interface RemoteFileSyncDependencies {
  store: RemoteStore; cacheRoot: string; owner(): RemoteOwner | null; environment(): string; enabled(): boolean;
  access(filePath: string): { assertAllowed(): void };
  recordArtifact?: DeliveredFileDependencies['recordArtifact'];
  isMessageContextSynced?(sessionId: string, messageId: string, runId: string): boolean;
  wakeAvailability?(): void;
  backgroundRetryAt?(): number;
  onBusy?(code: number, status: number, data: unknown, retryAfter: string | null): void;
  /** Only an already sealed producer version may be pinned to a completed run. Must not perform file I/O here. */
  terminalSnapshot?(source: Source): { snapshot: RemoteFileSnapshot; runId: string; artifactId: string; producerRevision: string } | null;
  request(connection: Connection, pathname: string, init: RequestInit): Promise<Response>;
}
const MAX_TERMINAL_CAPTURE_RETRIES = 3;
const REMOTE_FILE_CONTEXT_WAIT_FALLBACK_MS = 15_000;
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const expiredUploadStates = new Set(['deleted', 'expired']);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const mimeTypes: Record<string, string> = {
  markdown: 'text/markdown', svg: 'image/svg+xml', tsv: 'text/tab-separated-values', bmp: 'image/bmp', avif: 'image/avif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', xls: 'application/vnd.ms-excel', vtt: 'text/vtt', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', json: 'application/json',
  html: 'text/html', htm: 'text/html', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const mime = (name: string): string => isWorkspaceEnvFileName(name) ? 'text/plain' : mimeTypes[path.extname(name).slice(1).toLowerCase()] || 'text/plain';
const escapeId = (value: string): string => encodeURIComponent(value);
const durableJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const REMOTE_FILE_ISSUE_LIMIT = 20;
const QUOTA_FILE_REASONS = new Set<string>([
  'ARTIFACT_COUNT_LIMIT',
  'TASK_FILE_QUOTA_EXCEEDED',
  'ACCOUNT_FILE_QUOTA_EXCEEDED',
  'ACCOUNT_FILE_COUNT_LIMIT',
  'UPLOAD_DAILY_QUOTA_EXCEEDED',
  'UNBOUND_FILE_QUOTA_EXCEEDED',
  'FILE_QUOTA_INCONSISTENT',
]);
const STORAGE_FILE_REASONS = new Set<string>([
  'NOS_PRIVATE_STORAGE_UNAVAILABLE',
  'PRIVATE_INPUT_STORAGE_UNAVAILABLE',
]);
const DOCUMENT_PREVIEW_EXTENSIONS = new Set<string>(['.docx', '.pptx', '.pdf']);
const LEGACY_PREVIEW_RECOVERY_EXTENSIONS = new Set<string>([...DOCUMENT_PREVIEW_EXTENSIONS, '.svg']);

export interface RemoteFileIssueSummary {
  issues: RemoteSyncFileIssue[];
  total: number;
  truncated: boolean;
}

interface JobHealthEntry {
  pending: number;
  degraded: boolean;
  issue?: RemoteSyncFileIssue;
}

function terminalCaptureReason(error: unknown): string {
  // Only surface policy codes. Filesystem errors may include the private path.
  if (error instanceof Error && (error.message === RemoteFileReason.Type || error.message === RemoteFileReason.Size
    || error.message === RemoteSyncFileIssueReason.ContentInvalid)) return error.message;
  return RemoteFileReason.Final;
}

function sameObservedSignature(persisted: string | undefined, current: string): boolean {
  if (!persisted) return false;
  if (persisted === current) return true;
  // Accept legacy 7-part signatures prefixed by library_local_artifacts.updated_at.
  const colon = persisted.indexOf(':');
  return colon > 0 && /^\d+$/u.test(persisted.slice(0, colon)) && persisted.slice(colon + 1) === current;
}

function safeDisplayFileName(name: string | undefined): string {
  const trimmed = (name || '').trim();
  return trimmed ? path.basename(trimmed).slice(0, 256) : '';
}

function normalizeFileIssueReason(
  reason: string | undefined,
  status: RemoteSyncFileIssueStatus,
): RemoteSyncFileIssueReason {
  if (reason === RemoteFileReason.Type) return RemoteSyncFileIssueReason.TypeNotAllowed;
  if (reason === RemoteFileReason.Size) return RemoteSyncFileIssueReason.TooLarge;
  if (reason === 'INPUT_TOTAL_TOO_LARGE') return RemoteSyncFileIssueReason.InputTotalTooLarge;
  if (reason === 'FILE_CONTENT_INVALID') return RemoteSyncFileIssueReason.ContentInvalid;
  if (reason === RemoteFileReason.Source) return RemoteSyncFileIssueReason.SourceChanged;
  if (reason === RemoteFileReason.Final) return RemoteSyncFileIssueReason.FinalSnapshotUnavailable;
  if (reason === 'FILE_MISSING' || reason?.startsWith('ENOENT:')) return RemoteSyncFileIssueReason.Missing;
  if (reason === RemoteFileReason.Access || reason?.startsWith('EACCES:') || reason?.startsWith('EPERM:')) {
    return RemoteSyncFileIssueReason.AccessDenied;
  }
  if (reason === RemoteFileContextRequired) return RemoteSyncFileIssueReason.ContextRequired;
  if (reason === RemoteFileReason.Policy) return RemoteSyncFileIssueReason.PolicyChanged;
  if (reason === RemoteFileReason.Transfer) return RemoteSyncFileIssueReason.TransferBusy;
  if (reason && QUOTA_FILE_REASONS.has(reason)) return RemoteSyncFileIssueReason.QuotaExceeded;
  if (reason && STORAGE_FILE_REASONS.has(reason)) return RemoteSyncFileIssueReason.StorageUnavailable;
  return status === RemoteSyncFileIssueStatus.Retrying
    ? RemoteSyncFileIssueReason.TransferBusy
    : RemoteSyncFileIssueReason.Unknown;
}

function fileIssueSortRank(issue: RemoteSyncFileIssue): number {
  if (issue.retryable) return 0;
  if (issue.status === RemoteSyncFileIssueStatus.Retrying) return 1;
  if (issue.status === RemoteSyncFileIssueStatus.Waiting) return 2;
  return 3;
}

function shouldRestoreLegacyPreviewIsolation(job: ArtifactJob, policy: RemoteFilePolicy | null): boolean {
  if (!policy?.artifactPreview?.previewOnly || !job.artifactId || job.retry?.phase !== RemoteFileRetryPhase.Isolated) {
    return false;
  }
  const head = job.queue[0];
  if (!head || !head.assetId || head.artifactPreviewVersion !== '1' || head.previewOnly || head.previewRecoveryAttempted) {
    return false;
  }
  const extension = path.extname(head.fileName).toLowerCase();
  if (!LEGACY_PREVIEW_RECOVERY_EXTENSIONS.has(extension)) return false;
  return job.reason === RemoteFileReason.Final
    || normalizeFileIssueReason(job.reason, RemoteSyncFileIssueStatus.Isolated) === RemoteSyncFileIssueReason.Unknown;
}


/** One account-bound scheduler; persisted snapshots survive HTTP/WS and process restarts. */
export class RemoteFileSync {
  private connection: Connection | null = null;
  private policy: RemoteFilePolicy | null = null;
  private policyAt = 0;
  private policyRetryAt = 0;
  private readonly awaitingPolicy = new Map<string, { runId: string; boundary: TerminalBoundary }>();
  private cleanupAt = 0;
  private work: Promise<void> | null = null;
  private rerunRequested = false;
  private enabled = false;
  private fileHealth: { degraded: boolean; pending: number | null } = { degraded: false, pending: null };
  private fileIssueSummary: RemoteFileIssueSummary = { issues: [], total: 0, truncated: false };
  private readonly jobHealth = new Map<string, JobHealthEntry>();
  private readonly staleDirtyChecked = new Map<string, string>();
  private readonly pendingArtifactKeys = new Set<string>();
  private readonly contextWaitStartedAt = new Map<string, number>();
  private readonly scheduleCursors = new Map<string, string>();
  private fileEntryStatements: { db: Database.Database; paged: Database.Statement; full: Database.Statement } | null = null;
  health(): { degraded: boolean; pending: number | null } { return { ...this.fileHealth }; }
  hasPendingForSession(sessionId: string): boolean {
    const connection = this.connection;
    if (!connection) return false;
    const sessionPrefix = `${this.prefix(connection)}${sessionId}:`;
    for (const key of this.pendingArtifactKeys) if (key.startsWith(sessionPrefix)) return true;
    return false;
  }
  issueSummary(): RemoteFileIssueSummary {
    return {
      issues: this.fileIssueSummary.issues.map(item => ({ ...item })),
      total: this.fileIssueSummary.total,
      truncated: this.fileIssueSummary.truncated,
    };
  }
  private readSessionTitle(sessionId: string): string | undefined {
    try {
      const row = this.deps.store.db.prepare('SELECT substr(title, 1, 256) AS title FROM cowork_sessions WHERE id=?').get(sessionId) as { title?: unknown } | undefined;
      return typeof row?.title === 'string' && row.title.trim() ? row.title : undefined;
    } catch {
      return undefined;
    }
  }
  private buildArtifactIssue(job: ArtifactJob, pending: number): RemoteSyncFileIssue {
    const now = Date.now();
    const retry = job.retry;
    const hasWork = pending > 0;
    const retrying = hasWork && (retry?.phase === RemoteFileRetryPhase.Backoff || retry?.phase === RemoteFileRetryPhase.Cooldown);
    const waiting = hasWork && retry?.phase === RemoteFileRetryPhase.Waiting;
    const status = retrying
      ? RemoteSyncFileIssueStatus.Retrying
      : waiting
        ? RemoteSyncFileIssueStatus.Waiting
        : RemoteSyncFileIssueStatus.Isolated;
    const nextRetryAt = (retrying || waiting) && retry && retry.nextRetryAt > 0 ? retry.nextRetryAt : null;
    const retryable = retrying && (retry?.serverRetryAt || 0) <= now;
    const sessionTitle = this.readSessionTitle(job.localSessionId);
    return {
      id: `artifact:${job.localSessionId}:${job.localArtifactId}`,
      kind: RemoteSyncFileIssueKind.Artifact,
      localSessionId: job.localSessionId,
      ...(sessionTitle ? { sessionTitle } : {}),
      fileName: safeDisplayFileName(job.queue[0]?.fileName || job.name),
      status,
      reason: normalizeFileIssueReason(job.reason, status),
      nextRetryAt,
      retryable,
    };
  }
  private buildInputIssue(key: string, job: InputJob): RemoteSyncFileIssue {
    const now = Date.now();
    const retry = job.retry;
    const retrying = retry?.phase === RemoteFileRetryPhase.Backoff || retry?.phase === RemoteFileRetryPhase.Cooldown;
    const waiting = retry?.phase === RemoteFileRetryPhase.Waiting;
    const status = retrying
      ? RemoteSyncFileIssueStatus.Retrying
      : waiting
        ? RemoteSyncFileIssueStatus.Waiting
        : RemoteSyncFileIssueStatus.Isolated;
    const nextRetryAt = (retrying || waiting) && retry && retry.nextRetryAt > 0 ? retry.nextRetryAt : null;
    const retryable = retrying && (retry?.serverRetryAt || 0) <= now;
    const sessionTitle = this.readSessionTitle(job.localSessionId);
    const suffix = key.startsWith('desktopAsset:') ? key.slice('desktopAsset:'.length) : job.messageId;
    return {
      id: `input:${job.localSessionId}:${suffix}`,
      kind: RemoteSyncFileIssueKind.Input,
      localSessionId: job.localSessionId,
      ...(sessionTitle ? { sessionTitle } : {}),
      fileName: safeDisplayFileName(job.fileName),
      status,
      reason: normalizeFileIssueReason(job.reason, status),
      nextRetryAt,
      retryable,
    };
  }
  private artifactJobHealth(job: ArtifactJob): JobHealthEntry {
    const pending = job.queue.length + (job.rename ? 1 : 0);
    // A queued fallback capture from an unrecorded run boundary is actively uploading, not failed,
    // until an upload attempt errors (recording job.retry) or another failure reason is present.
    const activeInitialFallback = job.reason === RemoteFileReason.Final && pending > 0 && !job.retry && job.dirtyAt === undefined;
    const degraded = !activeInitialFallback && hasRemoteArtifactSyncFailure(job, pending > 0);
    return {
      pending,
      degraded,
      ...(degraded ? { issue: this.buildArtifactIssue(job, pending) } : {}),
    };
  }
  private recordJobHealth(key: string, entry: JobHealthEntry): void {
    if (!entry.pending && !entry.degraded) {
      this.jobHealth.delete(key);
      return;
    }
    if (this.jobHealth.size >= 2048 && !this.jobHealth.has(key)) {
      this.jobHealth.delete(this.jobHealth.keys().next().value!);
    }
    this.jobHealth.set(key, entry);
  }
  private pruneJobHealth(prefix: string, seen: Set<string>): void {
    for (const key of this.jobHealth.keys()) {
      if (key.startsWith(prefix) && !seen.has(key)) this.jobHealth.delete(key);
    }
  }
  private commitHealth(connection: Connection, extraDegraded = false): void {
    if (!this.current(connection)) return;
    let pending = 0;
    let degraded = extraDegraded;
    const issues: RemoteSyncFileIssue[] = [];
    for (const entry of this.jobHealth.values()) {
      pending += entry.pending;
      if (entry.degraded) {
        degraded = true;
        if (entry.issue) issues.push(entry.issue);
      }
    }
    issues.sort((left, right) => fileIssueSortRank(left) - fileIssueSortRank(right) || left.id.localeCompare(right.id));
    this.fileHealth = { degraded, pending };
    this.fileIssueSummary = {
      issues: issues.slice(0, REMOTE_FILE_ISSUE_LIMIT),
      total: issues.length,
      truncated: issues.length > REMOTE_FILE_ISSUE_LIMIT,
    };
  }
  /** Retries eligible backoff/cooldown file jobs for the active scope without resetting the transport socket. */
  retryAll(): boolean {
    const connection = this.connection;
    if (!connection || !this.current(connection)) return false;
    const now = Date.now(), key = `fileManualRetryAll:${this.prefix(connection)}`;
    const lastRetryAt = this.deps.store.get<number>(key);
    if (lastRetryAt !== null && now - lastRetryAt < 60_000) return false;
    let accepted = false;
    const retriedKeys: string[] = [];
    if (this.policyRetryAt > now) {
      this.policyRetryAt = 0;
      accepted = true;
    }
    const artifactPrefix = this.prefix(connection);
    this.deps.store.transaction(() => {
      const entries = [...this.fileEntries<InputJob>('desktopAsset:'), ...this.fileEntries<ArtifactJob>(artifactPrefix)];
      for (const entry of entries) {
        const job = entry.value;
        const hasPendingWork = entry.key.startsWith(artifactPrefix)
          ? (job as ArtifactJob).queue.length > 0 || Boolean((job as ArtifactJob).rename)
          : (job as InputJob).availability !== 'ready';
        if (!hasPendingWork || !sameOwner(job.owner, connection.owner)
          || !this.current(connection, job.localSessionId)
          || job.environment && job.environment !== connection.environment || !job.retry
          || job.retry.phase !== RemoteFileRetryPhase.Backoff && job.retry.phase !== RemoteFileRetryPhase.Cooldown
          || (job.retry.serverRetryAt || 0) > now) continue;
        job.retry = { ...job.retry, nextRetryAt: now }; job.retryAt = now;
        this.deps.store.put(entry.key, durableJson(job));
        retriedKeys.push(entry.key);
        accepted = true;
      }
      if (accepted) this.deps.store.put(key, now);
    });
    if (retriedKeys.length > 0) {
      for (const retriedKey of retriedKeys) {
        const existing = this.jobHealth.get(retriedKey);
        if (existing?.issue) {
          this.jobHealth.set(retriedKey, {
            ...existing,
            issue: { ...existing.issue, nextRetryAt: now },
          });
        }
      }
      this.commitHealth(connection);
    }
    if (accepted) {
      captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, operation_kind: 'file_publication' })
        .emit(Telemetry.Stage, { stage: Telemetry.Retry, outcome: Telemetry.Started, reason: 'MANUAL_RETRY' });
    }
    return accepted;
  }
  /** A task retry changes only retry timing; immutable jobs and unsafe isolation remain intact. */
  retrySession(sessionId: string): boolean {
    const connection = this.connection;
    if (!connection || !this.current(connection, sessionId)) return false;
    const now = Date.now(), key = `fileManualRetry:${this.prefix(connection)}${sessionId}`;
    const lastRetryAt = this.deps.store.get<number>(key);
    if (lastRetryAt !== null && now - lastRetryAt < 60_000) return false;
    let accepted = false;
    this.deps.store.transaction(() => {
      const entries = [...this.fileEntries<InputJob>('desktopAsset:'), ...this.fileEntries<ArtifactJob>(`${this.prefix(connection)}${sessionId}:`)];
      for (const entry of entries) {
        const job = entry.value;
        if (job.localSessionId !== sessionId || !sameOwner(job.owner, connection.owner)
          || job.environment && job.environment !== connection.environment || !job.retry
          || job.retry.phase !== RemoteFileRetryPhase.Backoff && job.retry.phase !== RemoteFileRetryPhase.Cooldown
          || (job.retry.serverRetryAt || 0) > now) continue;
        job.retry = { ...job.retry, nextRetryAt: now }; job.retryAt = now;
        this.deps.store.put(entry.key, durableJson(job)); accepted = true;
      }
      if (accepted) this.deps.store.put(key, now);
    });
    if (accepted) captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, local_session_id: sessionId, operation_kind: 'file_publication' })
      .emit(Telemetry.Stage, { stage: Telemetry.Retry, outcome: Telemetry.Started, reason: 'MANUAL_RETRY' });
    return accepted;
  }
  private observationCursor = 0;
  private coldObservationAt = new Map<string, number>();
  private readonly history = new DesktopDeliveryHistory();
  private sendingSelection = false;
  private manualCursor = 0;
  private publishingManual = false;

  async desktopDelivery(input: DesktopDeliveryRequest, valid: () => boolean): Promise<DesktopDeliveryResult> {
    const connection = this.connection, store = this.deps.store;
    if (!connection || !valid() || !this.current(connection)) return manualDeliveryUnavailable;
    const result = (state: DesktopDeliveryState): DesktopDeliveryResult => ({ state });
    const policy = this.policy, sessionId = input.sessionId;
    if (!policy?.features.artifactPublish || !safeId(sessionId)) return manualDeliveryUnavailable;
    const sync = store.sync(sessionId);
    if (!sync || sync.device_id !== connection.deviceId) return manualDeliveryUnavailable;
    const target = activeRemoteSyncTargetContext(store, connection.owner);
    const scope = payloadHash([connection.owner, connection.deviceId, connection.environment, sync.session_id,
      sync.sync_environment, target, connection.generation, input.expectedAccountEpoch]);
    const assert = (): void => {
      this.assert(connection, sessionId);
      const active = store.sync(sessionId);
      const currentTarget = activeRemoteSyncTargetContext(store, connection.owner);
      if (!valid() || policy !== this.policy || currentTarget?.targetId !== target?.targetId || currentTarget?.epoch !== target?.epoch
        || active?.device_id !== connection.deviceId || active.session_id !== sync.session_id || active.migration_frozen
        || active.sync_environment !== sync.sync_environment
        || (active.sync_environment && active.sync_environment !== (target?.targetId ?? connection.environment)
          && !samePersistedRemoteEnvironment(store, connection, active.sync_environment, target?.targetId ?? connection.environment))
        || isCloudSyncExcludedSession(store.db, sessionId)) throw new Error(RemoteFileReason.Access);
    };
    const existing = (source: Source): DesktopDeliveryState | undefined => {
      const { job } = this.getJob(connection, source);
      if (job.sessionId !== sync.session_id || job.rename) return DesktopDeliveryState.Restricted;
      if (job.references[source.message_id]) return DesktopDeliveryState.Published;
      if (job.queue.length) {
        if (!job.queue.some(item => item.messageId === source.message_id)) return DesktopDeliveryState.Busy;
        if (job.retry?.phase === RemoteFileRetryPhase.Isolated) return DesktopDeliveryState.Failed;
        return job.retry ? DesktopDeliveryState.Retrying : DesktopDeliveryState.Queued;
      }
      return undefined;
    };
    try {
      assert();
      if (input.action === DesktopDeliveryAction.List) {
        if (input.after != null && !safeId(input.after)) return manualDeliveryUnavailable;
        const page = await this.history.list(store, sessionId, scope, policy, input.after || '', assert,
          file => this.deps.access(file).assertAllowed(), existing);
        return { ...result(DesktopDeliveryState.Available), ...page };
      }
      if (input.action !== DesktopDeliveryAction.Send || !safeId(input.ticket)) return manualDeliveryUnavailable;
      if (this.sendingSelection) return result(DesktopDeliveryState.Busy);
      this.sendingSelection = true;
      try {
        const chosen = await this.history.consume(store, sessionId, scope, input.ticket, assert);
        if (!chosen) return result(DesktopDeliveryState.Changed);
        const { source, check, identity, size } = chosen;
        const prior = existing(source);
        if (prior) return result(prior);
        if (remoteFileRule(policy, source.file_name, String(size), true)) return result(DesktopDeliveryState.Restricted);
        const lease = this.deps.access(source.file_path);
        const allowed = (): void => { check(); lease.assertAllowed(); };
        const snapshot = await captureRemoteFileSnapshot(source.file_path, this.deps.cacheRoot, connection.owner, size, allowed,
          previewRequiresUtf8(negotiatedArtifactRule(policy, source.file_name)?.previewKind, source.file_name), true);
        let queued = false;
        let manual: Publication | undefined;
        try {
          allowed();
          if (snapshot.identity !== identity) return result(DesktopDeliveryState.Changed);
          const state = existing(source);
          if (state) return result(state);
          const { key, job } = this.getJob(connection, source);
          // A confirmed resend is a current version. Never turn a history link into an automatic watcher.
          await this.enqueueCurrentSnapshot(connection, source, job, snapshot, allowed, true);
          manual = job.queue.at(-1)!;
          allowed();
          const conflict = existing(source);
          if (conflict) return result(conflict);
          manual.manual = true;
          job.signature = source.message_id + ':' + identity;
          job.reason = undefined;
          if (!job.terminalRuns.includes(source.run_id)) job.terminalRuns.push(source.run_id);
          this.save(connection, key, job);
          removeDeliveryOutcomeItem(this.deps.store.db, connection, sessionId, source.message_id, deliveryPathHash(source.file_path));
          queued = true;
          this.wake();
          return result(DesktopDeliveryState.Queued);
        } finally {
          if (!queued) await this.discardSelection(snapshot, manual);
        }
      } finally { this.sendingSelection = false; }
    } catch (error) {
      return result(error instanceof Error && error.message === RemoteFileReason.Source ? DesktopDeliveryState.Changed : DesktopDeliveryState.Restricted);
    }
  }

  private async discardSelection(snapshot: RemoteFileSnapshot, item?: Publication): Promise<void> {
    await Promise.all([snapshot, item?.compatiblePreview, item?.previewBundle].map(file =>
      file && fs.promises.rm(file.path, { force: true }).catch((): void => undefined)));
  }

  private readonly delivered: RemoteDeliveredFileSync;
  private restoreDeliveries = true;
  constructor(private readonly deps: RemoteFileSyncDependencies) {
    this.delivered = new RemoteDeliveredFileSync(deps, (sessionId, runId) => this.captureTerminal(sessionId, runId),
      () => !!this.connection && this.current(this.connection),
      () => this.wake());
    deps.store.setArtifactProjectionResolver((sessionId, messageId) => this.projection(sessionId, messageId));
    deps.store.setFileTerminalBoundary((sessionId, runId, userStopped) => this.captureTerminal(sessionId, runId, userStopped));
  }
  configure(enabled: boolean): void { this.enabled = enabled; if (!enabled) this.pause(); }
  // Capture sealed send-time bytes before the asynchronous file policy arrives. Upload still waits for policy admission.
  canCaptureInput(): boolean { return this.enabled && this.deps.enabled() && this.deps.owner() !== null; }
  private canUploadInput(): boolean { return this.canCaptureInput() && this.policy?.features.desktopInputSync === true; }
  async prepareRun(sessionId: string, roots: string[], validEpoch: () => boolean): Promise<void> {
    const connection = this.connection;
    if (!connection || !this.current(connection, sessionId)) {
      remoteFileDiagnostic('prepare_skipped', { sessionId, reason: !connection ? 'FILE_CONNECTION_NOT_READY' : 'FILE_CONTEXT_NOT_CURRENT' }); return;
    }
    if (this.publishingManual) this.rerunRequested = true;
    // Discovery belongs to the authorized run, not a particular transport generation.
    // HTTP/file operations still use current(connection) to invalidate in-flight work on reconnect.
    const deliveryCurrent = (): boolean => validEpoch() && this.connection !== null
      && this.sameDeliveryScope(connection, this.connection) && this.current(this.connection, sessionId);
    if (this.deps.store.isIndependentControlReady(sessionId) || this.deps.store.hasIndependentHistoryFence(sessionId)) {
      this.delivered.startPreparation(sessionId, roots, connection.owner, deliveryCurrent);
    } else await this.delivered.prepare(sessionId, roots, connection.owner, deliveryCurrent);
  }
  pause(preserveDeliveries = false): void {
    this.rerunRequested = false;
    this.history.clear();
    this.delivered.clear(preserveDeliveries);
    this.restoreDeliveries = true;
    this.jobHealth.clear();
    this.staleDirtyChecked.clear();
    this.pendingArtifactKeys.clear();
    this.awaitingPolicy.clear();
    this.contextWaitStartedAt.clear();
    this.scheduleCursors.clear();
    this.fileHealth = { degraded: false, pending: null };
    this.fileIssueSummary = { issues: [], total: 0, truncated: false };
    this.connection = null; this.policy = null; this.policyAt = 0; this.policyRetryAt = 0; this.observationCursor = 0; this.coldObservationAt.clear();
  }
  private trackPendingArtifact(key: string, job: ArtifactJob): void {
    if (job.queue.length > 0 || Boolean(job.rename)) {
      if (this.pendingArtifactKeys.size >= 2048 && !this.pendingArtifactKeys.has(key)) {
        this.pendingArtifactKeys.delete(this.pendingArtifactKeys.keys().next().value!);
      }
      this.pendingArtifactKeys.add(key);
    } else {
      this.pendingArtifactKeys.delete(key);
      this.contextWaitStartedAt.delete(key);
    }
  }
  private clearWriterStaleRetries(connection: Connection): void {
    const now = Date.now(), artifactPrefix = this.prefix(connection);
    const keys = [...this.pendingArtifactKeys].filter(key => key.startsWith(artifactPrefix));
    if (!keys.length) return;
    this.deps.store.transaction(() => {
      for (const key of keys) {
        const job = this.deps.store.get<ArtifactJob>(key);
        if (!job || !sameOwner(job.owner, connection.owner) || job.environment !== connection.environment
          || job.deviceId !== connection.deviceId || job.reason !== RemoteFileWriterStale
          || !job.retry || (job.retry.serverRetryAt || 0) > now) continue;
        job.retry = undefined;
        job.retryAt = undefined;
        this.deps.store.put(key, durableJson(job));
      }
    });
  }
  private sameDeliveryScope(previous: Connection, next: Connection): boolean {
    return sameOwner(previous.owner, next.owner) && previous.environment === next.environment
      && previous.deviceId === next.deviceId && previous.routeEpoch === next.routeEpoch;
  }
  private prefix(connection: Connection): string {
    return `fileOutput:${createHash('sha256').update(JSON.stringify([connection.environment, connection.owner, connection.deviceId])).digest('hex')}:`;
  }
  private current(connection: Connection, sessionId?: string): boolean {
    return this.connection === connection && this.enabled && this.deps.enabled() && sameOwner(connection.owner, this.deps.owner())
      && connection.environment === this.deps.environment() && this.connection?.generation === connection.generation
      && this.connection.deviceId === connection.deviceId && (!sessionId || this.deps.store.isTaskAdmitted(sessionId) && !this.deps.store.get(`${RemoteDeletion.Closed}${sessionId}`) && sameOwner(this.deps.store.owner(sessionId), connection.owner));
  }
  private assert(connection: Connection, sessionId?: string): void { if (!this.current(connection, sessionId)) throw new Error(RemoteFileReason.Access); }
  tick(next: Connection): void {
    if (!this.enabled) return;
    if (!this.connection || !sameOwner(this.connection.owner, next.owner) || this.connection.environment !== next.environment
      || this.connection.deviceId !== next.deviceId || this.connection.generation !== next.generation || this.connection.routeEpoch !== next.routeEpoch) {
      let rebound = false;
      if (!this.connection || !this.sameDeliveryScope(this.connection, next)) this.pause();
      else {
        rebound = true;
        this.awaitingPolicy.clear();
        // Keep the original pre-run baseline; rebuilding it now would lose provenance.
        // Reload policy and invalidate the old connection before resuming delivery.
        this.policy = null; this.policyAt = 0; this.policyRetryAt = 0;
        this.jobHealth.clear(); this.staleDirtyChecked.clear(); this.contextWaitStartedAt.clear();
        this.fileHealth = { degraded: false, pending: null };
        this.fileIssueSummary = { issues: [], total: 0, truncated: false }; this.observationCursor = 0; this.coldObservationAt.clear();
        remoteFileDiagnostic('connection_rebound', { reason: 'TRANSPORT_GENERATION_CHANGED' });
      }
      this.connection = Object.freeze({ ...next, owner: Object.freeze({ ...next.owner }) });
      if (rebound) this.clearWriterStaleRetries(this.connection);
    }
    const connection = this.connection;
    this.deps.store.setFileEnvironment(connection.environment);
    if (this.work || this.backgroundPaused()) return;
    const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, operation_kind: 'file_publication' });
    const work = this.cycle(connection).catch(error => {
      if (this.current(connection)) {
        this.fileHealth = { degraded: true, pending: this.fileHealth.pending };
        telemetry.emit(Telemetry.Stage, { stage: 'source_scan', outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) });
      }
    }).finally(() => {
      if (this.work === work) {
        this.work = null;
        if (this.rerunRequested && this.connection === connection && this.enabled) {
          this.rerunRequested = false;
          queueMicrotask(() => { if (this.connection === connection && this.enabled) this.tick(connection); });
        }
      }
    });
    this.work = work;
  }
  wake(): void {
    const connection = this.connection;
    if (!this.enabled || !connection) return;
    if (this.work) { this.rerunRequested = true; return; }
    this.tick(connection);
  }
  private backgroundPaused(): boolean { return Date.now() < (this.deps.backgroundRetryAt?.() ?? 0); }
  async settled(): Promise<void> { await this.work; }
  private async request(connection: Connection, pathname: string, init: RequestInit): Promise<Record<string, any>> {
    const tracker = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId }).request({
      request_family: 'remote_json', operation: remoteFileRequestOperation(pathname), method: init.method || 'GET', lane: 'files', request_bytes: remoteFileRequestBytes(init.body) });
    let observedResponse: Response | undefined;
    try {
      this.assert(connection);
      const response = await requestRemoteFilePart(pathname, init, () => withRemoteTelemetryRequest(tracker, () => this.deps.request(connection, pathname, {
        ...init, redirect: 'error', signal: AbortSignal.timeout(120_000),
        headers: { ...init.headers, ...(this.policy ? { 'X-Remote-File-Policy-Version': this.policy.policyVersion } : {}) },
      }))).catch((error: unknown) => { const result = remoteFileRequestFailure(error); tracker.finish(result, remoteFileRequestFailureFields(result, error)); throw new RemoteFileRequestError(error instanceof Error ? error.message : RemoteFileReason.Transfer); });
      observedResponse = response;
      this.assert(connection);
      const envelope = await response.json().catch((error: unknown) => {
        if (!response.ok) throw new RemoteFileRequestError(RemoteFileReason.Transfer, response.status, response.headers.get('Retry-After'));
        throw error;
      }) as { code: number; data: Record<string, any> };
      this.assert(connection);
      if (!response.ok || envelope.code !== 0) {
        tracker.finish('response_rejected', { http_status: response.status, business_code: envelope.code, failure_stage: 'api' });
        const reason = envelope.data?.reason || RemoteFileReason.Transfer;
        if (reason === RemoteFileReason.Policy) { this.policy = null; this.policyAt = 0; this.policyRetryAt = 0; }
        const retryAfter = response.headers.get('Retry-After');
        this.deps.onBusy?.(envelope.code, response.status, envelope.data, retryAfter);
        if (reason === fileCapabilityUnsupported && (response.status !== 409 || envelope.code !== 47017)) {
          throw fileRequestRejection(response.status, retryAfter, envelope.data, RemoteFileReason.Access);
        }
        throw fileRequestRejection(response.status, retryAfter, envelope.data);
      }
      tracker.finish('api_ok', { http_status: response.status });
      return envelope.data;
    } catch (error) {
      const result = remoteFileRequestFailure(error, observedResponse);
      tracker.finish(result, remoteFileRequestFailureFields(result, error, observedResponse)); throw error;
    }
  }
  private json(connection: Connection, pathname: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Record<string, any>> {
    return this.request(connection, pathname, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  private async cycle(connection: Connection): Promise<void> {
    const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, operation_kind: 'file_publication' });
    if (!this.policy || Date.now() - this.policyAt > 300_000) {
      if (Date.now() < this.policyRetryAt) return;
      this.policyRetryAt = Date.now() + 60_000;
      const policy = await this.json(connection, `/file-policy?deviceId=${escapeId(connection.deviceId)}`) as RemoteFilePolicy;
      this.assert(connection);
      if (!Array.isArray(policy.types) || !policy.features || !policy.limits || !/^\d+$/u.test(policy.policyVersion)) {
        telemetry.emit(Telemetry.Stage, { stage: Telemetry.Validate, outcome: Telemetry.Failed, operation_kind: 'file_policy', reason: Telemetry.ResponseInvalid }); return;
      }
      this.policy = policy; this.policyAt = Date.now(); this.policyRetryAt = 0;
      for (const [sessionId, { runId, boundary }] of this.awaitingPolicy) {
        this.awaitingPolicy.delete(sessionId);
        if (!policy.features.artifactPublish || !this.current(connection, sessionId)) continue;
        const run = this.deps.store.run(sessionId);
        if (run?.runId !== runId || run.finishedAt !== boundary.finishedAt
          || this.deps.store.get<string>(`fileRunOrdinal:${sessionId}`) !== boundary.ordinal) continue;
        // Observe still checks both timestamps and the file identity before accepting bytes.
        this.deps.store.put(`fileTerminalBoundary:${sessionId}:${runId}`, boundary);
      }
      remoteFileDiagnostic('policy_received', { artifactPublish: policy.features.artifactPublish, artifactDownload: policy.features.artifactDownload, typeCount: policy.types.length });
    }
    let cycleDegraded = false;
    const markDegraded = (): void => { cycleDegraded = true; };
    if (Date.now() - this.cleanupAt > 3_600_000) {
      // Unknown references prohibit garbage collection, not independent publication of verified resources.
      if (this.deps.store.db) new RemoteDeliveryLedger(this.deps.store.db).pruneExpired();
      await this.cleanupSnapshots(connection).catch(error => { telemetry.emit(Telemetry.Stage, { stage: Telemetry.Cleanup, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) }); });
      this.assert(connection); this.cleanupAt = Date.now();
    }
    if (this.canUploadInput()) await this.inputs(connection, markDegraded);
    if (!this.policy?.features.artifactPublish || !this.current(connection)) {
      this.commitHealth(connection, cycleDegraded);
      return;
    }
    if (this.restoreDeliveries) {
      this.delivered.restore(connection, id => !!this.connection && this.sameDeliveryScope(connection, this.connection)
        && this.current(this.connection, id));
      this.restoreDeliveries = false;
    }
    await this.delivered.collect(connection.owner, this.policy, sessionId => this.current(connection, sessionId),
      async (sessionId, messageId, runId, filePath, snapshot, assert) => {
        if (!this.current(connection, sessionId)) return false;
        const sync = this.deps.store.sync(sessionId);
        if (!sync || sync.device_id !== connection.deviceId) return false;
        const source = this.sources(sessionId, runId, { messageId, filePath })[0];
        if (!source) return false;
        const { key, job } = this.getJob(connection, source);
        // Recovery can follow a crash between committing this job and removing
        // the delivery checkpoint. The existing version owns its own snapshot.
        if (job.queue.some(item => item.messageId === messageId && item.runId === runId && (item.manual || item.snapshot.sha256 === snapshot.sha256))
          || job.references[messageId]?.runId === runId && job.references[messageId].latest.sha256 === snapshot.sha256) {
          await fs.promises.rm(snapshot.path, { force: true });
          removeDeliveryOutcomeItem(this.deps.store.db, connection, sessionId, messageId, deliveryPathHash(filePath));
          return true;
        }
        // Retire unstarted queued snapshots superseded by a newer revision for the same message.
        const superseded = job.queue.filter(item => item.messageId === messageId && !item.assetId
          && !item.expectedLatestVersion && item.snapshot.sha256 !== snapshot.sha256);
        if (superseded.length) {
          const supersededIds = new Set(superseded.map(item => item.publicationId));
          job.queue = job.queue.filter(item => !supersededIds.has(item.publicationId));
          job.completedPublications = [...(job.completedPublications || []), ...supersededIds];
          await Promise.all(superseded.map(item => fs.promises.rm(item.snapshot.path, { force: true }).catch((): void => undefined)));
        }
        // The immutable bytes were sealed after completion: publish current/latest, never fabricate a terminal version.
        await this.enqueueCurrentSnapshot(connection, source, job, snapshot, assert, true);
        // The user may have confirmed this exact card while the preview worker was running.
        const raced = this.deps.store.get<ArtifactJob>(key);
        if (raced?.queue.some(item => item.manual && item.messageId === messageId && item.runId === runId)) {
          await this.discardSelection(snapshot, job.queue.at(-1));
          return true;
        }
        job.signature = `${source.message_id}:${snapshot.identity}`;
        job.reason = undefined;
        if (!job.terminalRuns.includes(runId)) job.terminalRuns.push(runId);
        this.save(connection, key, job);
        removeDeliveryOutcomeItem(this.deps.store.db, connection, sessionId, messageId, deliveryPathHash(filePath));
        return true;
      }, (sessionId, messageId, runId, filePath, reason) => {
        // A rejection can annotate an existing card only. It never creates a
        // library relation, authorizes a new file or replaces a published version.
        const source = this.sources(sessionId, runId, { messageId, filePath })[0];
        if (!source) return false;
        if (this.deps.store.sync(sessionId)?.device_id !== connection.deviceId) return;
        const { key, job } = this.getJob(connection, source);
        if (job.references[messageId] || job.queue.some(item => item.messageId === messageId)) {
          removeDeliveryOutcomeItem(this.deps.store.db, connection, sessionId, messageId, deliveryPathHash(filePath));
          return;
        }
        const file = this.deps.store.db.prepare('SELECT size_bytes FROM library_local_artifacts WHERE id=?')
          .get(source.id) as { size_bytes: number };
        if (!Number.isSafeInteger(file.size_bytes) || file.size_bytes < 0 || !remoteArtifactReasons.has(reason)) return;
        job.rejectedMessages = { ...job.rejectedMessages, [messageId]: { name: source.file_name, sizeBytes: String(file.size_bytes), reason } };
        this.save(connection, key, job);
        removeDeliveryOutcomeItem(this.deps.store.db, connection, sessionId, messageId, deliveryPathHash(filePath));
        removeDeliveryOutcomeByArtifactId(this.deps.store.db, connection, sessionId, messageId, source.id);
      }, outcome => {
        if (!this.current(connection, outcome.sessionId)) return;
        if (this.deps.store.sync(outcome.sessionId)?.device_id !== connection.deviceId) return;
        const changed = upsertDeliveryOutcomeItem(this.deps.store.db, connection, {
          sessionId: outcome.sessionId,
          messageId: outcome.messageId,
          runId: outcome.runId,
          pathHash: deliveryPathHash(outcome.filePath),
          item: {
            name: path.basename(outcome.filePath),
            sizeBytes: outcome.sizeBytes,
            state: outcome.state,
            reason: outcome.reason,
            updatedAt: Date.now(),
            ...(outcome.explicitDelivery ? { explicitDelivery: true as const } : {}),
          },
        });
        if (changed) {
          this.deps.store.markFilesDirty(outcome.sessionId);
          touchAvailabilityMessage(this.deps.store.db, outcome.sessionId, outcome.messageId);
        }
      }).catch(error => { if (!this.current(connection)) return; cycleDegraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); });
    this.assert(connection);
    await this.observe(connection, markDegraded).catch(error => { if (!this.current(connection)) return; cycleDegraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); });
    this.reconcileDeliveryOutcomes(connection);
    this.assert(connection);
    const artifactPrefix = this.prefix(connection);
    const artifactPage = this.fileEntriesPage<ArtifactJob>(artifactPrefix, true, false, markDegraded);
    if (artifactPage.complete) this.pruneJobHealth(artifactPrefix, artifactPage.keys);
    const orderedArtifacts: Array<{ key: string; value: ArtifactJob }> = [];
    const seenArtifactKeys = new Set<string>();
    for (const key of [...this.pendingArtifactKeys]) {
      if (!key.startsWith(artifactPrefix)) continue;
      const job = this.readArtifactEntry(key, markDegraded);
      if (!job) { this.pendingArtifactKeys.delete(key); this.contextWaitStartedAt.delete(key); continue; }
      this.trackPendingArtifact(key, job);
      if (!this.pendingArtifactKeys.has(key)) continue;
      seenArtifactKeys.add(key);
      orderedArtifacts.push({ key, value: job });
    }
    for (const entry of artifactPage.entries) {
      this.trackPendingArtifact(entry.key, entry.value);
      if (seenArtifactKeys.has(entry.key)) continue;
      seenArtifactKeys.add(entry.key);
      orderedArtifacts.push(entry);
    }
    // The page and hot set above are deduplicated by job key. Each iterator
    // item owns a distinct artifact and advances only its oldest version.
    const publishOne = async ({ key, value: job }: typeof orderedArtifacts[number]): Promise<void> => {
      const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, direction: Telemetry.Artifact,
        local_session_id: job.localSessionId, session_id: job.sessionId, operation_id: job.queue?.[0]?.publicationId ?? job.rename?.operationId, operation_kind: 'file_publication' });
      try {
        if (this.deps.store.get(`${RemoteDeletion.Closed}${job.localSessionId}`)) { this.jobHealth.delete(key); return; }
        if (!this.current(connection)) return;
        if (!this.current(connection, job.localSessionId)) { this.jobHealth.delete(key); return; }
        if (this.canRecoverRegistration(connection, job)) {
          job.queue[0].capabilityRecoveryAttempted = true;
          job.retry = undefined;
          job.retryAt = undefined;
          job.reason = undefined;
          this.save(connection, key, job);
        }
        // Older clients permanently isolated registration before its message reached the server.
        // Restore only that exact failure; publish still verifies ownership, binding and sealed bytes.
        if (job.queue.length && !job.artifactId && job.reason === RemoteFileContextRequired
          && job.retry?.phase === RemoteFileRetryPhase.Isolated) {
          job.retry = nextFileRetry(job.retry, new RemoteFileRequestError(RemoteFileContextRequired, 403, null, RemoteFileContextRequired),
            Date.now(), this.policy.policyVersion);
          job.retryAt = job.retry.nextRetryAt;
          this.save(connection, key, job);
          console.info('[RemoteFileSync] Restored artifact registration retry.', {
            localSessionId: job.localSessionId, messageId: job.messageId, localArtifactId: job.localArtifactId, retryAt: job.retryAt,
          });
          telemetry.emit(Telemetry.File, { phase: Telemetry.Retry, outcome: Telemetry.Deferred,
            reason: RemoteFileContextRequired, from_state: RemoteFileRetryPhase.Isolated, to_state: job.retry.phase,
            retry_phase: job.retry.phase, failure_count: job.retry.failures, retry_after_ms: Math.max(0, job.retryAt - Date.now()) });
        }
        // Older clients let document/SVG preview-only render exceptions escape into permanent
        // isolation (and could later overwrite job.reason with FINAL_SNAPSHOT_UNAVAILABLE).
        // Restore once per queued publication so publish() re-checks the upload receipt and runs
        // the hardened preview-only converter or cleanly retires the rejected file.
        if (shouldRestoreLegacyPreviewIsolation(job, this.policy)) {
          const head = job.queue[0];
          const previousReason = job.reason;
          const previousFailures = job.retry?.failures || 0;
          head.previewRecoveryAttempted = true;
          job.retry = undefined;
          job.retryAt = undefined;
          job.reason = undefined;
          this.save(connection, key, job);
          console.info('[RemoteFileSync] Restored legacy preview-fallback publication retry.', {
            localSessionId: job.localSessionId, messageId: head.messageId, localArtifactId: job.localArtifactId,
            artifactId: job.artifactId, assetId: head.assetId,
          });
          telemetry.emit(Telemetry.File, {
            phase: Telemetry.Retry, outcome: Telemetry.Started,
            reason: remoteFileTelemetryReason(new Error(previousReason || '')),
            from_state: RemoteFileRetryPhase.Isolated, to_state: 'queued',
            retry_phase: 'ready', failure_count: previousFailures,
          });
        }
        this.recordJobHealth(key, this.artifactJobHealth(job));
        this.commitHealth(connection, cycleDegraded);
        if ((!job.queue.length && !job.rename) || !this.retryAllowed(job)) return;
        try {
          if (job.rename && job.artifactId) {
            const rename = job.rename;
            if (!rename.expectedRevision) {
              const value = await this.json(connection, `/sessions/${escapeId(job.sessionId)}/artifacts/${escapeId(job.artifactId)}`);
              rename.expectedRevision = value.revision; this.save(connection, key, job);
            }
            const renamed = await this.json(connection, `/artifacts/${escapeId(job.artifactId)}`, rename, 'PATCH');
            job.name = renamed.name; job.revision = renamed.revision; job.rename = undefined; this.save(connection, key, job);
          }
          await this.publish(connection, key, job);
          if (this.current(connection)) {
            this.recordJobHealth(key, this.artifactJobHealth(job));
            this.commitHealth(connection, cycleDegraded);
          }
        }
        catch (error) {
          if (this.deps.store.get(`${RemoteDeletion.Closed}${job.localSessionId}`)) { this.jobHealth.delete(key); return; }
          if (!this.current(connection)) return;
          if (!this.current(connection, job.localSessionId)) { this.jobHealth.delete(key); return; }
          job.reason = error instanceof Error ? error.message : RemoteFileReason.Transfer;
          if (job.reason === fileCapabilityUnsupported && !job.artifactId && job.queue[0]) {
            job.queue[0].capabilityRejectedAt = Date.now();
          }
          job.retry = nextFileRetry(job.retry, error, Date.now(), this.policy?.policyVersion || ''); job.retryAt = job.retry.nextRetryAt;
          this.save(connection, key, job);
          const pending = job.queue.length + (job.rename ? 1 : 0);
          this.recordJobHealth(key, { pending, degraded: true, issue: this.buildArtifactIssue(job, pending) });
          this.commitHealth(connection, cycleDegraded);
          remoteFileDiagnostic('publication_retry', { sessionId: job.localSessionId, remoteSessionId: job.sessionId, localArtifactId: job.localArtifactId,
            artifactId: job.artifactId, messageId: job.messageId, reason: remoteFileTelemetryReason(error), retryAt: job.retryAt, queueCount: job.queue.length });
          if (error instanceof RemoteFileRequestError && error.httpStatus === 403
            && error.serverReason === RemoteFileContextRequired && job.retry.failures === 1) {
            console.warn('[RemoteFileSync] Artifact registration is waiting for server context.', {
              localSessionId: job.localSessionId, messageId: job.messageId, localArtifactId: job.localArtifactId, retryAt: job.retryAt,
            });
          }
          telemetry.emit(Telemetry.File, { phase: Telemetry.Retry, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error),
            retry_phase: job.retry.phase, failure_count: job.retry.failures });
          if (job.artifactId && !this.backgroundPaused() && !(error instanceof RemoteFileRequestError && error.outcomeUnknown)) await this.json(connection, `/artifacts/${escapeId(job.artifactId)}/sync-state`, {
            operationId: randomUUID(), expectedRevision: job.revision, syncState: 'blocked',
            reason: remoteArtifactReasons.has(job.reason) ? job.reason : RemoteFileReason.Transfer,
          }, 'PUT').catch((): void => undefined);
        }
      } catch (error) { if (!this.current(connection)) return; cycleDegraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.LocalCommit, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); /* Preserve the resource and continue even if its failure record is malformed. */ }
    };
    // Use at most one of the two upload slots for user-approved history. Never reorder versions of one artifact.
    const manual = orderedArtifacts.filter(item => item.value.queue[0]?.manual);
    const pendingJobs = orderedArtifacts.filter(item => !item.value.queue[0]?.manual).values();
    const publishNext = async (): Promise<void> => {
      for (const item of pendingJobs) {
        if (!this.current(connection) || this.backgroundPaused()) return;
        await publishOne(item);
      }
    };
    await Promise.all([publishNext(), publishNext()]);
    if (manual.length && this.current(connection) && !this.rerunRequested && !this.backgroundPaused()) {
      const ready = manual.filter(candidate => this.retryAllowed(candidate.value) || this.canRecoverRegistration(connection, candidate.value));
      if (ready.length) {
        this.publishingManual = true;
        try { await publishOne(ready[this.manualCursor++ % ready.length]); }
        finally { this.publishingManual = false; }
      }
    }
    this.commitHealth(connection, cycleDegraded);
  }
  // A desktop may have registered before file_sync_v1 was available. After a fresh
  // policy, retry this exact pre-registration publication once, including old queues.
  private canRecoverRegistration(connection: Connection, job: ArtifactJob): boolean {
    const head = job.queue[0];
    return !!head && !job.artifactId && !head.assetId && !head.capabilityRecoveryAttempted
      && job.reason === fileCapabilityUnsupported && job.retry?.phase === RemoteFileRetryPhase.Isolated
      && this.policyAt > (head.capabilityRejectedAt ?? 0) && (job.retry.serverRetryAt ?? 0) <= Date.now()
      && job.deviceId === connection.deviceId && job.environment === connection.environment && sameOwner(job.owner, connection.owner)
      && this.policy?.features.artifactPublish === true && typeof head.fileName === 'string' && !!head.snapshot
      && !remoteFileRule(this.policy, head.fileName, head.snapshot.sizeBytes, true);
  }
  private retryAllowed(job: { retry?: RemoteFileRetryState; retryAt?: number }): boolean {
    return job.retry ? fileRetryAllowed(job.retry, Date.now(), this.policy?.policyVersion || '') : (job.retryAt || 0) <= Date.now();
  }
  private readArtifactEntry(key: string, onDegraded?: () => void): ArtifactJob | null {
    const row = this.deps.store.db.prepare('SELECT value FROM remote_state WHERE key=?').get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      const value = JSON.parse(row.value) as ArtifactJob;
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || !safeId(value.localSessionId) || !value.owner || typeof value.owner.userId !== 'string' || typeof value.owner.scopeKey !== 'string'
        || typeof value.sessionId !== 'string' || !Array.isArray(value.queue) || !Array.isArray(value.terminalRuns)
        || !value.references || Array.isArray(value.references) || typeof value.references !== 'object'
        || !/^\d+$/u.test(value.captureSequence)) throw new Error('Invalid artifact job');
      return value;
    } catch {
      this.deps.store.db.prepare('INSERT OR IGNORE INTO remote_corrupt_state VALUES (?,?,?)').run(key, row.value, Date.now());
      captureRemoteTelemetry({ lane: 'files', operation_kind: 'file_asset' }).emit(Telemetry.Stage, { stage: 'source_scan', outcome: Telemetry.Failed, reason: 'RECORD_INVALID' });
      if (onDegraded) onDegraded(); else this.fileHealth.degraded = true;
      return null;
    }
  }
  private fileEntries<T>(prefix: string, page = false, strict = false, onDegraded?: () => void): Array<{ key: string; value: T }> {
    return this.fileEntriesPage<T>(prefix, page, strict, onDegraded).entries;
  }
  private fileEntriesPage<T>(prefix: string, page = false, strict = false, onDegraded?: () => void): { entries: Array<{ key: string; value: T }>; keys: Set<string>; complete: boolean } {
    const cursorKey = `fileScheduleCursor:${prefix}`;
    const storedCursor = page ? this.scheduleCursors.get(cursorKey) : undefined;
    const cursor = storedCursor && storedCursor.startsWith(prefix) ? storedCursor : '';
    const db = this.deps.store.db;
    if (this.fileEntryStatements?.db !== db) {
      this.fileEntryStatements = {
        db,
        paged: db.prepare('SELECT key,value FROM remote_state WHERE key>=? AND key<? AND key>? ORDER BY key LIMIT 50'),
        full: db.prepare('SELECT key,value FROM remote_state WHERE key>=? AND key<? AND key>? ORDER BY key'),
      };
    }
    const stmt = page ? this.fileEntryStatements.paged : this.fileEntryStatements.full;
    const read = (after: string): Array<{ key: string; value: string }> => stmt.all(prefix, `${prefix}\uffff`, after) as Array<{ key: string; value: string }>;
    let rows = read(cursor);
    let wrapped = !cursor;
    if (page && !rows.length && cursor) { rows = read(''); wrapped = true; }
    if (page) {
      if (rows.length) this.scheduleCursors.set(cursorKey, rows[rows.length - 1].key);
      else this.scheduleCursors.delete(cursorKey);
    }
    const parsed: Array<{ key: string; value: T }> = [];
    const keys = new Set<string>();
    for (const row of rows) {
      keys.add(row.key);
      try {
        const value = JSON.parse(row.value) as T;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid file job');
        const job = value as unknown as InputJob | ArtifactJob;
        if (!safeId(job.localSessionId) || !job.owner || typeof job.owner.userId !== 'string' || typeof job.owner.scopeKey !== 'string'
          || typeof job.sessionId !== 'string') throw new Error('Invalid file job identity');
        if (prefix.startsWith('fileOutput:')) {
          const output = job as ArtifactJob;
          if (!Array.isArray(output.queue) || !Array.isArray(output.terminalRuns) || !output.references || Array.isArray(output.references)
            || typeof output.references !== 'object' || !/^\d+$/u.test(output.captureSequence)) throw new Error('Invalid artifact job');
        } else if (!safeId((job as InputJob).messageId) || typeof (job as InputJob).fileName !== 'string') throw new Error('Invalid input job');
        parsed.push({ key: row.key, value });
      } catch {
        // This is operation evidence: retain both the live row and its original bytes, never reconstruct a new upload ID.
        this.deps.store.db.prepare('INSERT OR IGNORE INTO remote_corrupt_state VALUES (?,?,?)').run(row.key, row.value, Date.now());
        captureRemoteTelemetry({ lane: 'files', operation_kind: 'file_asset' }).emit(Telemetry.Stage, { stage: 'source_scan', outcome: Telemetry.Failed, reason: 'RECORD_INVALID' });
        if (onDegraded) onDegraded(); else this.fileHealth.degraded = true;
        if (strict) throw new Error(RemoteFileReason.Source);
      }
    }
    return { entries: parsed, keys, complete: !page || (wrapped && rows.length < 50) };
  }
  private async cleanupSnapshots(connection: Connection): Promise<void> {
    this.assert(connection);
    // A partial reference set cannot authorize deletion. Bound SQL materialization and JSON work
    // before opening cache directories; large/unknown evidence leaves cleanup paused.
    let referenceRows = 0, referenceBytes = 0;
    const budget = (rows: Array<{ bytes: number }>): void => {
      for (const row of rows) {
        referenceRows++; referenceBytes += row.bytes;
        if (referenceRows > 1024 || row.bytes > 256 * 1024 || referenceBytes > 4 * 1024 * 1024)
          throw new Error('REMOTE_FILE_REFERENCE_BUDGET');
      }
    };
    for (const prefix of ['desktopInputRun:', 'desktopAsset:', 'fileOutput:']) budget(this.deps.store.db.prepare(
      'SELECT length(CAST(value AS BLOB)) AS bytes FROM remote_state WHERE key>=? AND key<? LIMIT 1025',
    ).all(prefix, `${prefix}\uffff`) as Array<{ bytes: number }>);
    for (const table of ['remote_sync_target_archives', 'remote_sync_admission_evidence']) {
      if (this.deps.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) budget(this.deps.store.db.prepare(
        `SELECT length(CAST(row_json AS BLOB)) AS bytes FROM ${table} WHERE table_name IN ('remote_state','remote_projection_publications') LIMIT 1025`,
      ).all() as Array<{ bytes: number }>);
    }
    const references = archivedRemoteSyncReferences(this.deps.store).paths;
    for (const { value } of this.deps.store.entries<{ owner: RemoteOwner; attachments: Array<{ snapshot?: RemoteFileSnapshot }> }>('desktopInputRun:'))
      if (value.owner.userId === connection.owner.userId) for (const item of value.attachments) if (item.snapshot) references.add(item.snapshot.path);
    for (const { value } of this.deps.store.entries<InputJob>('desktopAsset:')) if (value.owner.userId === connection.owner.userId && value.snapshot) references.add(value.snapshot.path);
    for (const { value } of this.deps.store.entries<ArtifactJob>('fileOutput:')) if (value.owner.userId === connection.owner.userId)
      for (const pending of value.queue) {
        references.add(pending.snapshot.path);
        const preview = pending.previewBundle ?? pending.compatiblePreview ?? pending.preview;
        if (preview) references.add(preview.path);
      }
    const accountRoot = path.dirname(remoteFileCacheDirectory(this.deps.cacheRoot, connection.owner));
    const scopes = await fs.promises.opendir(accountRoot, { bufferSize: 64 }).catch((): null => null);
    if (!scopes) return;
    let scanned = 0, scopeCount = 0;
    for await (const scope of scopes) {
      if (++scopeCount > 128) return;
      if (!scope.isDirectory() || !/^[a-f0-9]{64}$/u.test(scope.name)) continue;
      const files = await fs.promises.opendir(path.join(accountRoot, scope.name), { bufferSize: 64 });
      for await (const file of files) {
        if (++scanned > 4096) return;
        if (!file.isFile() || !/^[a-f0-9-]{36}$/u.test(file.name)) continue;
        const target = path.join(accountRoot, scope.name, file.name);
        if (!references.has(target) && (await fs.promises.stat(target)).mtimeMs < Date.now() - 86_400_000) { this.assert(connection); await fs.promises.rm(target, { force: true }); }
      }
    }
  }
  private save(connection: Connection, key: string, job: ArtifactJob): void {
    this.assert(connection, job.localSessionId);
    this.deps.store.transaction(() => {
      // A terminal boundary can enqueue while an HTTP await is outstanding. Merge durable additions before saving the receipt.
      const persisted = this.deps.store.get<ArtifactJob>(key);
      if (persisted) {
        if (persisted.rename && !job.rename && persisted.rename.name !== job.name) job.rename = persisted.rename;
        if (BigInt(persisted.captureSequence) > BigInt(job.captureSequence)) {
          job.htmlWatch = persisted.htmlWatch; job.messageId = persisted.messageId; job.sizeBytes = persisted.sizeBytes; job.signature = persisted.signature;
          job.dirtyAt = persisted.dirtyAt; job.changedAt = persisted.changedAt;
        }
        if (persisted.reason === RemoteFileReason.Final && persisted.terminalRuns.some(runId => !job.terminalRuns.includes(runId))) job.reason = persisted.reason;
        job.completedPublications = [...new Set([...(persisted.completedPublications || []), ...(job.completedPublications || [])])].slice(-128);
        const finished = new Set(job.completedPublications);
        const queued = new Map([...persisted.queue, ...job.queue].filter(item => !finished.has(item.publicationId)).map(item => [item.publicationId, item]));
        job.queue = [...queued.values()].sort((left, right) => BigInt(left.captureSequence) < BigInt(right.captureSequence) ? -1 : 1);
        job.terminalRuns = [...new Set([...persisted.terminalRuns, ...job.terminalRuns])];
        if (BigInt(persisted.captureSequence) > BigInt(job.captureSequence)) job.captureSequence = persisted.captureSequence;
        job.references = { ...persisted.references, ...job.references };
        if (persisted.rejectedMessages || job.rejectedMessages) job.rejectedMessages = { ...persisted.rejectedMessages, ...job.rejectedMessages };
      }
      if (job.rejectedMessages) {
        for (const messageId of Object.keys(job.rejectedMessages)) {
          if (job.references[messageId] || job.queue.some(item => item.manual && item.messageId === messageId)) delete job.rejectedMessages[messageId];
        }
      }
      for (const messageId of new Set([...Object.keys(job.references), ...job.queue.filter(item => item.manual).map(item => item.messageId)])) {
        removeDeliveryOutcomeByArtifactId(this.deps.store.db, connection, job.localSessionId, messageId, job.localArtifactId);
      }
      const durable = durableJson(job);
      this.trackPendingArtifact(key, durable);
      // Observation of an unchanged file is not a new publication or a conversation change.
      if (persisted && stableJson(persisted) === stableJson(durable)) return;
      this.deps.store.put(key, durable); this.deps.store.markFilesDirty(job.localSessionId);
      const messageIds = new Set([...Object.keys(persisted?.references || {}), ...Object.keys(durable.references), ...Object.keys(durable.rejectedMessages || {}), ...(durable.messageId ? [durable.messageId] : [])]);
      for (const messageId of messageIds) if (stableJson(projectRemoteArtifacts(persisted ? [persisted] : [], messageId)) !== stableJson(projectRemoteArtifacts([durable], messageId)))
        touchAvailabilityMessage(this.deps.store.db, job.localSessionId, messageId);
    });
  }
  private sources(sessionId: string, runId?: string, delivered?: { messageId: string; filePath: string }): Source[] {
    if (!this.deps.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='library_local_artifacts'").get()) return [];
    // Only bounded identity metadata is needed for file provenance; never hydrate message bodies.
    const run = "CASE WHEN length(CAST(m.metadata AS BLOB))<=32768 THEN CASE WHEN json_valid(m.metadata) THEN json_extract(m.metadata,'$.remoteRunId') END END";
    const limit = Math.max(1, Math.min(64, this.policy?.limits.maxTaskArtifactCount || 20));
    // Only the validated explicit-delivery callback may admit an existing reference.
    // Filter the exact receipt before LIMIT; unrelated references never enter discovery.
    const relation = delivered ? "r.last_message_id=? AND a.file_path=? AND r.relation_kind IN ('created','modified','referenced')"
      : "r.relation_kind IN ('created','modified')";
    const identity: string[] = delivered ? [sessionId, delivered.messageId, delivered.filePath] : [sessionId];
    const rows = this.deps.store.db.prepare(`SELECT candidates.id,candidates.file_path,candidates.file_name,candidates.file_identity,candidates.updated_at,
      m.id AS message_id,${run} AS run_id,candidates.session_id FROM (
        SELECT a.id,a.file_path,a.file_name,a.file_identity,a.updated_at,r.last_message_id,r.session_id FROM library_local_artifacts a
        JOIN library_artifact_sessions r ON r.artifact_id=a.id
        WHERE r.session_id=? AND ${relation} AND a.availability='available'
        ORDER BY a.id LIMIT 64
      ) candidates JOIN cowork_messages m ON m.id=candidates.last_message_id AND m.session_id=candidates.session_id
      WHERE m.type IN ('assistant','tool_result') AND ${runId ? `${run}=?` : `${run} IS NOT NULL`}
      ORDER BY candidates.id LIMIT ?`).all(...identity, ...(runId ? [runId] : []), limit) as Source[];
    return rows.filter(row => safeId(row.run_id) && safeId(row.id) && safeId(row.message_id));
  }
  private getJob(connection: Connection, source: Source): { key: string; job: ArtifactJob } {
    const key = `${this.prefix(connection)}${source.session_id}:${source.id}`;
    const job = this.deps.store.get<ArtifactJob>(key) || {
      owner: connection.owner, environment: connection.environment, deviceId: connection.deviceId, localSessionId: source.session_id,
      sessionId: this.deps.store.sync(source.session_id)!.session_id, localArtifactId: source.id, name: source.file_name,
      revision: '0', latest: null, captureSequence: '0', queue: [], terminalRuns: [], references: {},
    };
    job.messageId = source.message_id;
    if (job.name !== source.file_name) {
      if (!job.artifactId) job.name = source.file_name;
      else if (job.rename?.name !== source.file_name) job.rename = { operationId: randomUUID(), name: source.file_name };
    }
    return { key, job };
  }
  private enqueueSnapshot(source: Source, job: ArtifactJob, snapshot: RemoteFileSnapshot, final: boolean, previews: PublicationPreviews = {}, explicitDelivery = false): void {
    job.captureSequence = String(BigInt(job.captureSequence) + 1n);
    job.queue.push({ publicationId: randomUUID(), captureSequence: job.captureSequence, messageId: source.message_id, runId: source.run_id,
      ...(this.policy?.artifactPreview?.version === '1' ? { artifactPreviewVersion: '1' as const, ...(explicitDelivery ? { explicitDelivery: true as const } : {}) } : {}),
      fileName: path.basename(source.file_name), mimeType: mime(source.file_name), snapshot, ...previews, terminal: final });
    job.lastCaptureAt = Date.now(); job.dirtyAt = undefined;
    if (job.reason !== RemoteFileReason.Final) job.reason = undefined;
  }
  private async enqueueCurrentSnapshot(connection: Connection, source: Source, job: ArtifactJob,
    snapshot: RemoteFileSnapshot, assert: () => void, explicitDelivery = false): Promise<void> {
    const policy = this.policy;
    if (!policy || !htmlBundleMode(source.file_name, policy)) {
      const compatiblePreview = policy ? await captureCompatibleImagePreview(source.file_name, snapshot, policy, {
        cacheRoot: this.deps.cacheRoot, owner: connection.owner, assert,
      }) : undefined;
      try {
        assert();
        this.enqueueSnapshot(source, job, snapshot, false, { compatiblePreview }, explicitDelivery);
      } catch (error) {
        if (compatiblePreview) await fs.promises.rm(compatiblePreview.path, { force: true });
        throw error;
      }
      return;
    }
    const captured = await captureHtmlPreview(source.file_path, path.basename(source.file_name), snapshot, policy, {
      cacheRoot: this.deps.cacheRoot, owner: connection.owner, assert, access: file => this.deps.access(file),
    });
    try {
      assert();
      this.enqueueSnapshot(source, job, snapshot, false, { previewBundle: captured.bundle }, explicitDelivery);
      job.htmlWatch = { ...captured.watch, messageId: source.message_id, runId: source.run_id };
    } catch (error) {
      if (captured.bundle) await fs.promises.rm(captured.bundle.path, { force: true });
      throw error;
    }
  }
  private captureProducerVersion(connection: Connection, source: Source, job: ArtifactJob): boolean {
    this.assert(connection, source.session_id);
    const sealed = this.deps.terminalSnapshot?.(source);
    if (!sealed) return false;
    if (!this.policy || sealed.runId !== source.run_id || sealed.artifactId !== source.id || !sealed.producerRevision
      || sealed.producerRevision.length > 128 || !sealed.snapshot.sha256 || job.queue.filter(item => item.terminal).length >= 3) throw new Error(RemoteFileReason.Final);
    const reason = remoteFileRule(this.policy, source.file_name, sealed.snapshot.sizeBytes, true);
    if (reason) throw new Error(reason);
    this.enqueueSnapshot(source, job, sealed.snapshot, true);
    return true;
  }
  private async capture(connection: Connection, source: Source, job: ArtifactJob, expectedIdentity?: string): Promise<void> {
    if (!this.policy) throw new Error(RemoteFileReason.Final);
    if (job.queue.length) return;
    const lease = this.deps.access(source.file_path);
    const ordinal = this.deps.store.get<string>(`fileRunOrdinal:${source.session_id}`);
    const assert = (): void => {
      this.assert(connection, source.session_id); lease.assertAllowed();
      const relation = this.deps.store.db.prepare('SELECT last_message_id FROM library_artifact_sessions WHERE artifact_id=? AND session_id=?').get(source.id, source.session_id) as { last_message_id: string } | undefined;
      if (relation?.last_message_id !== source.message_id || this.deps.store.run(source.session_id)?.runId !== source.run_id
        || this.deps.store.get<string>(`fileRunOrdinal:${source.session_id}`) !== ordinal) throw new Error(RemoteFileReason.Source);
    };
    assert();
    const before = await fs.promises.stat(source.file_path);
    if (expectedIdentity && expectedIdentity !== `${before.dev}:${before.ino}:${before.size}:${before.mtimeMs}:${before.ctimeMs}`) throw new Error(RemoteFileReason.Source);
    if (!source.file_identity || `${before.dev}:${before.ino}:${Math.trunc(before.birthtimeMs)}` !== source.file_identity) throw new Error(RemoteFileReason.Source);
    const reason = remoteFileRule(this.policy, source.file_name, String(before.size), true);
    if (reason) throw new Error(reason);
    const negotiated = negotiatedArtifactRule(this.policy, source.file_name);
    const snapshot = await captureRemoteFileSnapshot(source.file_path, this.deps.cacheRoot, connection.owner, before.size, assert,
      previewRequiresUtf8(negotiated?.previewKind, source.file_name));
    try {
      assert();
      if (snapshot.identity !== `${before.dev}:${before.ino}:${before.size}:${before.mtimeMs}:${before.ctimeMs}`) throw new Error(RemoteFileReason.Source);
      await this.enqueueCurrentSnapshot(connection, source, job, snapshot, assert);
    } catch (error) { await fs.promises.rm(snapshot.path, { force: true }); throw error; }
  }
  private async reconcileStaleDirty(
    connection: Connection,
    key: string,
    source: Source,
    job: ArtifactJob,
    stat: fs.Stats,
    statIdentity: string,
    signature: string,
  ): Promise<boolean> {
    const reference = job.artifactId ? job.references[source.message_id] : undefined;
    if (!reference || reference.runId !== source.run_id) return false;
    const publishedSha256 = reference.latest.previewOnly?.originalSha256 ?? reference.latest.sha256;
    if (!publishedSha256) return false;
    if (!source.file_identity || `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}` !== source.file_identity) return false;
    if (!reference.latest.previewOnly && String(stat.size) !== reference.latest.sizeBytes) return false;
    if (this.staleDirtyChecked.get(key) === signature) return false;
    if (this.staleDirtyChecked.size >= 2048 && !this.staleDirtyChecked.has(key)) {
      this.staleDirtyChecked.delete(this.staleDirtyChecked.keys().next().value!);
    }
    this.staleDirtyChecked.set(key, signature);
    try {
      const lease = this.deps.access(source.file_path);
      await verifyRemoteFileSnapshot(
        {
          path: source.file_path,
          sizeBytes: String(stat.size),
          sha256: publishedSha256,
          identity: statIdentity,
          cacheIdentity: statIdentity,
        },
        () => {
          this.assert(connection, source.session_id);
          lease.assertAllowed();
          return true;
        },
      );
      if (!this.current(connection, source.session_id)) return false;
      job.dirtyAt = undefined;
      job.changedAt = undefined;
      job.signature = signature;
      return true;
    } catch {
      return false;
    }
  }
  private async observe(connection: Connection, onDegraded?: () => void): Promise<void> {
    const rows = this.deps.store.sessions(connection.owner);
    const offset = rows.length ? this.observationCursor % rows.length : 0;
    const selected = [...rows.slice(offset), ...rows.slice(0, offset)].slice(0, 20);
    this.observationCursor = rows.length ? (offset + selected.length) % rows.length : 0;
    for (const row of selected) {
      const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, direction: Telemetry.Artifact,
        local_session_id: row.local_id, operation_kind: 'file_publication' });
      try {
        const activeRun = this.deps.store.run(row.local_id);
        if (!activeRun || terminal.has(activeRun.status)) {
          if ((this.coldObservationAt.get(row.local_id) ?? 0) > Date.now()) continue;
          this.coldObservationAt.set(row.local_id, Date.now() + 60000);
          if (this.coldObservationAt.size > 2000) this.coldObservationAt.delete(this.coldObservationAt.keys().next().value!);
        }
        if (!this.current(connection)) return;
        if (!this.current(connection, row.local_id)) continue;
        let count = 0;
        for (const source of this.sources(row.local_id)) {
          if (++count > (this.policy?.limits.maxTaskArtifactCount || 20)) break;
          try {
            const { key, job } = this.getJob(connection, source);
            const previousReason = job.reason, previousQueue = job.queue.length;
            const run = this.deps.store.run(row.local_id);
            const alreadyObservedTerminal = job.terminalRuns.includes(source.run_id)
              && (!run || run.runId !== source.run_id || terminal.has(run.status));
            let healedStaleDirty = false;
            try {
              const stat = await fs.promises.stat(source.file_path);
              this.assert(connection, row.local_id);
              job.sizeBytes = String(stat.size);
              const bundleMode = htmlBundleMode(source.file_name, this.policy!);
              const watch = job.htmlWatch?.messageId === source.message_id && job.htmlWatch.runId === source.run_id ? job.htmlWatch : undefined;
              const dependencyChange = !!bundleMode && !job.queue.length && (
                !!job.references[source.message_id] && watch?.mode !== bundleMode
                || !!watch?.names.length && await htmlWatchSignature(source.file_path, watch.names) !== watch.signature);
              const statIdentity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
              const signature = `${source.message_id}:${statIdentity}`;
              const signatureMatched = sameObservedSignature(job.signature, signature);
              if (!signatureMatched) {
                if (alreadyObservedTerminal && job.captureSequence === '0' && !dependencyChange) job.dirtyAt = undefined;
                job.signature = signature;
                if (!alreadyObservedTerminal || dependencyChange) {
                  job.changedAt = Date.now();
                  job.dirtyAt ||= Date.now();
                }
              } else if (job.signature !== signature) {
                // Migrate legacy updated_at-prefixed signature in place without marking the file dirty.
                job.signature = signature;
              }
              if (dependencyChange && !job.dirtyAt) {
                job.changedAt = Date.now();
                job.dirtyAt = Date.now();
              }
              if (alreadyObservedTerminal && !dependencyChange && job.dirtyAt !== undefined && !job.queue.length) {
                healedStaleDirty = await this.reconcileStaleDirty(connection, key, source, job, stat, statIdentity, signature);
              }
              const latestRun = this.deps.store.run(row.local_id);
              // A failed first read used to consume the terminal marker forever. Only retry
              // untouched, never captured originals on the existing cold observation cadence.
              const retryCapture = alreadyObservedTerminal && signatureMatched && job.reason === RemoteFileReason.Final
                && job.dirtyAt !== undefined && job.captureSequence === '0' && !job.queue.length && !job.artifactId
                && !job.retry && !job.rejectedMessages?.[source.message_id] && (job.terminalCaptureRetries ?? 0) < MAX_TERMINAL_CAPTURE_RETRIES;
              if (latestRun?.runId === source.run_id && terminal.has(latestRun.status) && (!alreadyObservedTerminal || retryCapture)) {
                const boundary = this.deps.store.get<TerminalBoundary>(`fileTerminalBoundary:${row.local_id}:${latestRun.runId}`);
                const ordinal = this.deps.store.get<string>(`fileRunOrdinal:${row.local_id}`);
                // Renderer indexing can follow complete. Admission must have been durably recorded at the real live boundary.
                const admitted = boundary && sameOwner(boundary.owner, connection.owner) && boundary.environment === connection.environment
                  && boundary.deviceId === connection.deviceId && boundary.finishedAt === latestRun.finishedAt && boundary.ordinal === ordinal
                  && ordinal === this.deps.store.get<string>(`fileRunOrdinal:${row.local_id}:${latestRun.runId}`)
                  && stat.mtimeMs <= Date.parse(boundary.finishedAt) + 1 && stat.birthtimeMs <= Date.parse(boundary.finishedAt) + 1
                  && (!retryCapture || stat.ctimeMs <= Date.parse(boundary.finishedAt) + 1);
                // A library relation can point to unfinished bytes. For a manual stop
                // only the verified delivery collector may seal a new file.
                if (admitted && !boundary.userStopped) {
                  if (retryCapture) job.terminalCaptureRetries = (job.terminalCaptureRetries ?? 0) + 1;
                  try {
                    if (!this.captureProducerVersion(connection, source, job)) {
                      if (!job.queue.length) {
                        job.reason = RemoteFileReason.Final;
                        await this.capture(connection, source, job, statIdentity);
                      } else if (!job.reason) {
                        job.reason = RemoteFileReason.Final;
                      }
                    }
                  } catch (error) { if (!job.queue.length || !job.reason) job.reason = terminalCaptureReason(error); }
                }
                else if (!job.queue.length || !job.reason) job.reason = RemoteFileReason.Final;
                if (!alreadyObservedTerminal) job.terminalRuns.push(latestRun.runId);
              } else if (latestRun?.runId !== source.run_id && !job.terminalRuns.includes(source.run_id)) {
                if (!job.queue.length || !job.reason) job.reason = RemoteFileReason.Final;
                job.terminalRuns.push(source.run_id);
              } else if (job.dirtyAt && !job.queue.length && latestRun?.runId === source.run_id && (!terminal.has(latestRun.status) || dependencyChange)
                && (Date.now() - (job.changedAt || 0) >= 2_000 || Date.now() - job.dirtyAt >= 10_000)) await this.capture(connection, source, job);
            } catch (error) {
              if (!this.current(connection)) return;
              const errCode = (error as NodeJS.ErrnoException | null)?.code;
              const publishedCurrent = Boolean(job.artifactId && job.references[source.message_id]?.runId === source.run_id);
              if (alreadyObservedTerminal && publishedCurrent && !job.queue.length && job.dirtyAt === undefined && errCode === 'ENOENT') {
                // Local file was moved/deleted after this run's artifact was already published.
              } else {
                job.reason = error instanceof Error ? error.message : RemoteFileReason.Source;
                // Do not re-read identical invalid bytes on every tick. A new signature marks the file dirty again.
                if (job.reason === RemoteSyncFileIssueReason.ContentInvalid) job.dirtyAt = undefined;
              }
            }
            this.save(connection, key, job);
            if (healedStaleDirty) {
              this.recordJobHealth(key, this.artifactJobHealth(job));
              this.commitHealth(connection);
            }
            if (job.reason !== previousReason || job.queue.length > previousQueue) remoteFileDiagnostic('source_observed', {
              sessionId: row.local_id, runId: source.run_id, messageId: source.message_id, localArtifactId: source.id, reason: job.reason ? remoteFileTelemetryReason(new Error(job.reason)) : null, queueCount: job.queue.length });
            if (job.reason && job.reason !== previousReason) telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Deferred,
              reason: remoteFileTelemetryReason(new Error(job.reason)), run_id: source.run_id });
            if (job.queue.length > previousQueue) telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Succeeded, run_id: source.run_id });
          } catch (error) { if (!this.current(connection)) return; if (onDegraded) onDegraded(); else this.fileHealth.degraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); }
        }
      } catch (error) { if (!this.current(connection)) return; if (onDegraded) onDegraded(); else this.fileHealth.degraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); }
    }
  }
  private captureTerminal(sessionId: string, runId: string, userStopped?: boolean): void {
    const connection = this.connection;
    this.coldObservationAt.delete(sessionId);
    if (!connection || !this.current(connection, sessionId) || (this.policy && !this.policy.features.artifactPublish)) return;
    const run = this.deps.store.run(sessionId), ordinal = this.deps.store.get<string>(`fileRunOrdinal:${sessionId}:${runId}`);
    if (!ordinal || run?.runId !== runId || !run.finishedAt || !terminal.has(run.status)) return;
    const key = `fileTerminalBoundary:${sessionId}:${runId}`;
    // Asynchronous baseline preparation can call this again after the stop intent has been cleared.
    const waiting = this.awaitingPolicy.get(sessionId);
    const stopped = run.status === RemoteRunStatus.Cancelled && (userStopped
      ?? (waiting?.runId === runId ? waiting.boundary.userStopped : undefined)
      ?? this.deps.store.get<TerminalBoundary>(key)?.userStopped) === true;
    const boundary: TerminalBoundary = { owner: connection.owner, environment: connection.environment,
      deviceId: connection.deviceId, ordinal, finishedAt: run.finishedAt, ...(stopped ? { userStopped: true } : {}) };
    if (!this.policy) {
      // A fast run can finish before the first policy response. Retain only its original
      // completion metadata in this connection. Never capture or publish without a policy.
      this.awaitingPolicy.delete(sessionId);
      if (this.awaitingPolicy.size >= 64) this.awaitingPolicy.delete(this.awaitingPolicy.keys().next().value!);
      this.awaitingPolicy.set(sessionId, { runId, boundary });
      return;
    }
    this.deps.store.put(key, boundary);
    if (this.delivered.checkpoint(sessionId, runId, connection, stopped) || stopped) {
      queueMicrotask(() => { if (this.connection === connection) this.wake(); });
    }
    // In the independent protocol, the control commit records only the trustworthy boundary.
    // Optional producer snapshots are observed later; old clients retain their original final-capture behavior.
    if (stopped || this.deps.store.isIndependentControlReady(sessionId) || this.deps.store.hasIndependentHistoryFence(sessionId)) return;
    for (const source of this.sources(sessionId, runId).slice(0, this.policy.limits.maxTaskArtifactCount)) {
      const { key, job } = this.getJob(connection, source);
      if (job.terminalRuns.includes(runId)) continue;
      try {
        if (this.captureProducerVersion(connection, source, job)) job.terminalRuns.push(runId);
        else if (!job.queue.length || !job.reason) job.reason = RemoteFileReason.Final;
      } catch (error) { if (!job.queue.length || !job.reason) job.reason = terminalCaptureReason(error); job.terminalRuns.push(runId); }
      this.save(connection, key, job);
    }
  }

  private async inputs(connection: Connection, onDegraded?: () => void): Promise<void> {
    if (!this.policy || !this.canUploadInput()) return;
    const page = this.fileEntriesPage<InputJob>('desktopAsset:', true, false, onDegraded);
    if (page.complete) this.pruneJobHealth('desktopAsset:', page.keys);
    for (const { key, value: job } of page.entries) {
      if (this.backgroundPaused()) return;
      const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, direction: Telemetry.DesktopInput,
        local_session_id: job.localSessionId, session_id: job.sessionId, operation_id: job.uploadRequestId, operation_kind: 'file_asset' });
      try {
        if (!sameOwner(job.owner, connection.owner) || !this.current(connection, job.localSessionId)) { this.jobHealth.delete(key); continue; }
        if (job.environment && job.environment !== connection.environment) { this.jobHealth.delete(key); continue; }
        if (job.availability === 'ready') { this.jobHealth.delete(key); continue; }
        const degraded = Boolean(job.reason);
        this.recordJobHealth(key, { pending: 1, degraded, ...(degraded ? { issue: this.buildInputIssue(key, job) } : {}) });
        this.commitHealth(connection);
        if (!this.retryAllowed(job)) continue;
        const session = this.deps.store.sync(job.localSessionId);
        if (!session || session.device_id !== connection.deviceId || session.session_id !== job.sessionId) continue;
        if (!this.deps.store.isIndependentControlReady(job.localSessionId) && (session.needs_snapshot || session.source_seq !== session.ack_seq)) continue;
        try {
          const reason = job.mimeType === REMOTE_DIRECTORY_MIME_TYPE
            ? RemoteFileReason.Type
            : remoteFileRule(this.policy, job.fileName, job.sizeBytes || '0', false);
          if (reason) throw new Error(reason);
          // The quota boundary must include every sibling, even outside this scheduler page. Corrupt siblings block only this message.
          const siblings = this.deps.store.entries<InputJob>(`desktopAsset:${job.messageId}:`).map(row => row.value);
          if (siblings.some(item => item.messageId !== job.messageId || !sameOwner(item.owner, job.owner))) throw new Error(RemoteFileReason.Access);
          if (siblings.length > this.policy.limits.maxInputCount || siblings.reduce((sum, item) => sum + BigInt(item.sizeBytes || '0'), 0n) > BigInt(this.policy.limits.maxInputBytes)
            || siblings.filter(item => item.intent === 'image').reduce((sum, item) => sum + BigInt(item.sizeBytes || '0'), 0n) > BigInt(this.policy.limits.maxImageBytes)) throw new Error('INPUT_TOTAL_TOO_LARGE');
          // An executed phone input retains a sealed preparation; each target gets an independent upload copy.
          if (!job.snapshot && job.preparedSource) {
            job.snapshot = await capturePreparedInputSnapshot(this.deps.store, job as InputJob & DesktopInputSource & { preparedSource: RemotePreparedInputSource },
              this.deps.cacheRoot, connection.deviceId, () => this.assert(connection, job.localSessionId));
            this.assert(connection, job.localSessionId);
            this.deps.store.put(key, durableJson(job));
            telemetry.emit(Telemetry.File, { phase: Telemetry.Snapshot, outcome: Telemetry.Succeeded });
          }
          // Mutable historical file paths never become retrospective snapshots.
          if (!job.snapshot) throw new Error(typeof job.captureReason === 'string' && remoteArtifactReasons.has(job.captureReason)
            ? job.captureReason : RemoteFileReason.Source);
          job.deviceId = connection.deviceId; job.sessionId = session.session_id; job.environment = connection.environment;
          const uploadedAsset = await uploadDesktopMessageAsset({ ...job, path: job.snapshot.path, sha256: job.snapshot.sha256, fileIdentity: undefined }, {
            onBusy: this.deps.onBusy,
            current: () => this.current(connection, job.localSessionId) && !!this.deps.store.db.prepare("SELECT id FROM cowork_messages WHERE id=? AND session_id=? AND type='user'").get(job.messageId, job.localSessionId),
            request: (pathname, init) => {
              this.assert(connection, job.localSessionId);
              return this.deps.request(connection, pathname.replace(/^\/api\/remote\/v1/u, ''), { ...init,
                headers: { ...init.headers, 'X-Remote-File-Policy-Version': this.policy!.policyVersion } });
            },
            persist: patch => {
              this.assert(connection, job.localSessionId);
              const changed = patch.availability !== undefined && (job.availability !== patch.availability || job.reason !== undefined);
              Object.assign(job, patch);
              if (patch.availability !== undefined) job.reason = undefined;
              this.deps.store.transaction(() => {
                this.deps.store.put(key, durableJson(job));
                if (changed) this.deps.store.markFilesDirty(job.localSessionId);
              });
            },
            progress: () => {
              this.assert(connection, job.localSessionId); job.retry = undefined; job.retryAt = undefined;
              this.deps.store.put(key, durableJson(job));
            },
          }, { partBudget: 1 });
          this.assert(connection, job.localSessionId);
          if (!uploadedAsset) { job.retry = undefined; job.retryAt = undefined; this.deps.store.put(key, durableJson(job)); continue; }
          this.deps.store.transaction(() => { this.deps.store.put(key, durableJson({ ...job, retry: undefined, retryAt: undefined, availability: 'ready', uploadedAsset, reason: undefined })); this.deps.store.markFilesDirty(job.localSessionId); touchAvailabilityMessage(this.deps.store.db, job.localSessionId, job.messageId); });
          this.jobHealth.delete(key);
          this.commitHealth(connection);
          telemetry.emit(Telemetry.File, { phase: Telemetry.LocalCommit, outcome: Telemetry.Succeeded, asset_id: uploadedAsset.assetId });
          // Remote publication is already committed. A private-cache cleanup failure must not erase its ready receipt.
          await fs.promises.rm(job.snapshot.path, { force: true }).catch(error => { telemetry.emit(Telemetry.Stage, { stage: Telemetry.Cleanup, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) }); });
        } catch (error) {
          if (!this.current(connection)) return;
          if (!this.current(connection, job.localSessionId)) { this.jobHealth.delete(key); continue; }
          const reason = error instanceof Error ? error.message : RemoteFileReason.Transfer;
          const changed = job.reason !== reason;
          job.reason = reason; job.retry = nextFileRetry(job.retry, error, Date.now(), this.policy?.policyVersion || ''); job.retryAt = job.retry.nextRetryAt;
          this.deps.store.transaction(() => {
            this.deps.store.put(key, durableJson(job));
            if (changed) this.deps.store.markFilesDirty(job.localSessionId);
          });
          this.recordJobHealth(key, { pending: 1, degraded: true, issue: this.buildInputIssue(key, job) });
          this.commitHealth(connection);
          telemetry.emit(Telemetry.File, { phase: Telemetry.Retry, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error),
            retry_phase: job.retry.phase, failure_count: job.retry.failures });
        }
      } catch (error) { if (!this.current(connection)) return; if (onDegraded) onDegraded(); else this.fileHealth.degraded = true; telemetry.emit(Telemetry.Stage, { stage: Telemetry.LocalCommit, outcome: Telemetry.Failed, reason: remoteFileTelemetryReason(error) }); /* A resource read/recovery failure cannot starve the next job. */ }
    }
  }
  private async publish(connection: Connection, key: string, job: ArtifactJob): Promise<void> {
    const pending = job.queue[0];
    const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, direction: Telemetry.Artifact, session_id: job.sessionId,
      operation_kind: 'file_publication', operation_id: pending?.publicationId }); if (!pending) return;
    if (pending.preview) {
      pending.previewBundle ??= pending.preview;
      delete pending.preview;
    }
    const ready = this.deps.store.isIndependentControlReady(job.localSessionId);
    if (!ready) {
      const sync = this.deps.store.sync(job.localSessionId);
      if (!sync || sync.needs_snapshot || sync.source_seq !== sync.ack_seq) return;
    } else if (!job.artifactId && this.deps.isMessageContextSynced) {
      if (!this.deps.isMessageContextSynced(job.localSessionId, pending.messageId, pending.runId)) {
        const now = Date.now();
        let startedAt = this.contextWaitStartedAt.get(key);
        if (startedAt === undefined) {
          if (this.contextWaitStartedAt.size >= 2048) this.contextWaitStartedAt.delete(this.contextWaitStartedAt.keys().next().value!);
          startedAt = now;
          this.contextWaitStartedAt.set(key, startedAt);
        }
        if (now - startedAt < REMOTE_FILE_CONTEXT_WAIT_FALLBACK_MS) {
          this.deps.wakeAvailability?.();
          return;
        }
      } else {
        this.contextWaitStartedAt.delete(key);
      }
    }
    const current = (): boolean => {
      const session = this.deps.store.sync(job.localSessionId);
      const message = this.deps.store.db.prepare('SELECT metadata FROM cowork_messages WHERE id=? AND session_id=?').get(pending.messageId, job.localSessionId) as { metadata: string } | undefined;
      const run = this.deps.store.get<{ runId: string; status: string }>(`runHistory:${job.localSessionId}:${pending.runId}`);
      let messageRun: unknown; try { messageRun = JSON.parse(message?.metadata || '{}').remoteRunId; } catch { return false; }
      return this.current(connection, job.localSessionId) && sameOwner(job.owner, connection.owner) && job.environment === connection.environment
        && job.deviceId === connection.deviceId && session?.device_id === connection.deviceId && session.session_id === job.sessionId
        && messageRun === pending.runId && run?.runId === pending.runId && (!pending.terminal || terminal.has(run.status));
    };
    if (!current()) throw new Error(RemoteFileReason.Access);
    const verifyText = pending.artifactPreviewVersion === '1' && !pending.snapshot.validatedUtf8 && this.policy !== null
      && previewRequiresUtf8(negotiatedArtifactRule(this.policy, pending.fileName)?.previewKind, pending.fileName);
    const sha256 = await verifyRemoteFileSnapshot(pending.snapshot, current, undefined, verifyText);
    // Prepare a companion once, after permission checks and before committing upload metadata.
    // This also covers terminal snapshots, which bypass enqueueCurrentSnapshot.
    if (pending.mimeType === mimeTypes.docx && this.policy?.artifactPreview?.compatiblePreview && pending.artifactPreviewVersion === '1'
      && !pending.expectedLatestVersion && !pending.assetId && !pending.previewBundle && !pending.compatiblePreview
      && !pending.previewOnly && !pending.wordPreviewAttempted) {
      const copy = await captureCompatibleWordPreview(pending.fileName, pending.snapshot, this.policy, {
        cacheRoot: this.deps.cacheRoot, owner: connection.owner,
        assert: () => { if (!current()) throw new Error(RemoteFileReason.Access); },
      });
      pending.wordPreviewAttempted = true;
      if (copy) pending.compatiblePreview = copy;
      this.save(connection, key, job);
    }
    if (pending.previewBundle && pending.compatiblePreview) throw new Error(RemoteFileReason.Source);
    const hasWordPDF = pending.mimeType === mimeTypes.docx && !!pending.compatiblePreview;
    const previewRole = pending.previewBundle ? 'previewBundle' : 'compatiblePreview';
    const preview = pending[previewRole];
    if (preview && (!preview.sha256 || !preview.cacheIdentity || path.dirname(preview.path) !== remoteFileCacheDirectory(this.deps.cacheRoot, connection.owner)
      || await verifyRemoteFileSnapshot(preview, current) !== preview.sha256)) throw new Error(RemoteFileReason.Source);
    if (!job.artifactId) {
      const registered = await this.json(connection, `/devices/${escapeId(connection.deviceId)}/artifacts`, {
        localArtifactId: job.localArtifactId, sessionId: job.sessionId, messageId: pending.messageId, runId: pending.runId, name: job.name,
      });
      if (!safeId(registered.artifactId)) throw new Error(RemoteFileReason.Transfer);
      this.contextWaitStartedAt.delete(key);
      job.artifactId = registered.artifactId; job.revision = registered.revision; this.save(connection, key, job);
    }
    const artifactPath = `/artifacts/${escapeId(job.artifactId)}`;
    // Query authoritative state before retrying an unknown publish result or advancing the queue.
    const manifest = await this.json(connection, `/sessions/${escapeId(job.sessionId)}/artifacts/${escapeId(job.artifactId)}`) as RemoteArtifactManifest;
    job.latest = manifest.latest; job.revision = manifest.revision;
    const samePreview = (latest: RemoteArtifactManifest['latest'], reuseOriginal = false): boolean => {
      // An older desktop may already have attached a playback copy to the same original video.
      const keepVideoCopy = reuseOriginal && !pending.compatiblePreview && pending.mimeType.startsWith('video/')
        && latest?.mimeType === pending.mimeType && latest.originalAvailable !== false;
      // A failed local conversion must not strip a valid companion from the same Word revision.
      const sameWordCopy = reuseOriginal && pending.mimeType === mimeTypes.docx && latest?.compatiblePreview?.mimeType === mimeTypes.pdf
        && latest.mimeType === pending.mimeType && latest.originalAvailable !== false;
      return latest?.previewOnly?.originalName === pending.previewOnly?.originalName && latest?.previewOnly?.originalSha256 === pending.previewOnly?.originalSha256
        && latest?.previewBundle?.sha256 === pending.previewBundle?.sha256 && (keepVideoCopy || sameWordCopy || latest?.compatiblePreview?.sha256 === pending.compatiblePreview?.sha256);
    };
    if (samePreview(manifest.latest) && pending.artifactVersion && manifest.latest?.artifactVersion === pending.artifactVersion && manifest.latest.sha256 === sha256) {
      await this.finish(connection, key, job, pending); return;
    }
    if (!pending.assetId && manifest.latest?.sha256 === sha256 && samePreview(manifest.latest, true)) {
      // Reuse verified bytes while still giving the new message a current/latest reference.
      pending.artifactVersion = manifest.latest.artifactVersion;
      await this.finish(connection, key, job, pending); return;
    }
    // A newer message must not leave an older message pointing at a stale "latest" version.
    for (const [messageId, reference] of Object.entries(job.references)) {
      if (messageId === pending.messageId || reference.pinned) continue;
      await this.json(connection, `${artifactPath}/references`, { requestId: `history-${createHash('sha256').update(`${job.artifactId}:${messageId}:${reference.latest.artifactVersion}`).digest('hex').slice(0, 32)}`,
        artifactVersion: reference.latest.artifactVersion, messageId, runId: reference.runId, sha256: reference.latest.sha256, kind: 'history' });
      reference.pinned = true; this.save(connection, key, job);
      telemetry.emit(Telemetry.File, { phase: Telemetry.Reference, outcome: Telemetry.Succeeded }); return;
    }
    let upload: Record<string, any>;
    for (let attempt = 0; ; attempt++) {
      if (!current()) throw new Error(RemoteFileReason.Access);
      if (pending.assetId) {
        upload = await this.json(connection, `/artifact-uploads/${escapeId(pending.assetId)}`);
      } else {
        pending.expectedLatestVersion ??= manifest.latest?.artifactVersion || '0'; this.save(connection, key, job);
        try {
          upload = await this.json(connection, `${artifactPath}/versions`, {
            ...(pending.artifactPreviewVersion ? { artifactPreviewVersion: pending.artifactPreviewVersion } : {}),
            ...(pending.previewOnly ? { previewOnly: pending.previewOnly } : {}),
            publicationId: pending.publicationId, expectedLatestVersion: pending.expectedLatestVersion, captureSequence: pending.captureSequence,
            messageId: pending.messageId, runId: pending.runId, fileName: pending.fileName, mimeType: pending.mimeType, sizeBytes: pending.snapshot.sizeBytes, sha256,
            ...(preview ? { [previewRole]: { sizeBytes: preview.sizeBytes, sha256: preview.sha256, ...(hasWordPDF ? { mimeType: mimeTypes.pdf } : {}) } } : {}),
          });
        } catch (error) {
          if (!preview || !(error instanceof RemoteFileRequestError)) throw error;
          // Deployed servers may only accept image/video companions. Confirm no reservation before retrying the original.
          const unsupportedCopy = hasWordPDF && [400, 415, 422].includes(error.httpStatus ?? 0);
          if (!unsupportedCopy && error.serverReason !== 'TASK_FILE_QUOTA_EXCEEDED') throw error;
          const checked = await this.json(connection, `/sessions/${escapeId(job.sessionId)}/artifacts/${escapeId(job.artifactId!)}`) as RemoteArtifactManifest;
          if (!current() || checked.artifactId !== job.artifactId || checked.sessionId !== job.sessionId || checked.pendingArtifactVersion !== null
            || checked.latestVersion !== pending.expectedLatestVersion || (checked.latest?.artifactVersion || '0') !== pending.expectedLatestVersion
            || !/^\d+$/u.test(checked.lastCaptureSequence) || BigInt(checked.lastCaptureSequence) >= BigInt(pending.captureSequence)) throw error;
          this.replaceUnpublishedHead(connection, key, job, pending, pending);
          await fs.promises.rm(preview.path, { force: true }).catch((): void => undefined);
          return;
        }
        if (!safeId(upload.assetId) || !/^[1-9]\d*$/u.test(upload.artifactVersion)) throw new Error(RemoteFileReason.Transfer);
        pending.assetId = upload.assetId; pending.artifactVersion = upload.artifactVersion;
      }
      if (!expiredUploadStates.has(upload.status) && !expiredUploadStates.has(upload.publicationStatus)) break;
      if (attempt !== 0) throw new Error(RemoteFileReason.Transfer);
      await this.replaceExpiredPublication(connection, key, job, pending, upload, current, sha256);
      if (upload.rejection) return;
    }
    // An idempotent CREATE can return an old-generation upload after its first receipt was lost.
    if (upload.writerGeneration !== connection.generation) upload = await this.json(connection, `/artifact-uploads/${escapeId(pending.assetId!)}/resume`, { publicationId: pending.publicationId, sha256 });
    pending.generation = connection.generation; this.save(connection, key, job);
    const uploadPath = `/artifact-uploads/${escapeId(pending.assetId!)}`;
    try {
      if (!await this.uploadArtifactBytes(connection, key, job, pending.snapshot, sha256, uploadPath, upload, current, telemetry)) return;
      if (preview) {
        if (!current()) throw new Error(RemoteFileReason.Access);
        const previewPath = uploadPath + (pending.previewBundle ? '/preview-bundle' : '/compatible-preview');
        const state = await this.json(connection, previewPath);
        // Legacy HTML bundle endpoints can return only the multipart progress.
        const legacyProgress = pending.previewBundle && !pending.artifactPreviewVersion
          && state.sha256 === undefined && state.sizeBytes === undefined;
        if (!legacyProgress && (state.sha256 !== preview.sha256 || state.sizeBytes !== preview.sizeBytes)) throw new Error(RemoteFileReason.Source);
        if (!await this.uploadArtifactBytes(connection, key, job, preview, preview.sha256!, previewPath, state, current, telemetry)) return;
      }
    } catch (error) {
      if (!(error instanceof RemoteFileRequestError) || !['FILE_CONTENT_INVALID', 'FILE_TOO_LARGE'].includes(error.serverReason || '')) throw error;
      const receipt = await this.json(connection, uploadPath);
      if (!receipt.rejection || receipt.rejection.reason !== error.serverReason) throw error;
      await this.replaceExpiredPublication(connection, key, job, pending, receipt, current, sha256); return;
    }
    if (!current()) throw new Error(RemoteFileReason.Access);
    const published = await this.json(connection, `${artifactPath}/versions/${escapeId(pending.artifactVersion!)}/publish`, { publicationId: pending.publicationId }) as RemoteArtifactManifest;
    if (!published.latest || !samePreview(published.latest) || published.latest.sha256 !== sha256 || published.latest.artifactVersion !== pending.artifactVersion) throw new Error(RemoteFileReason.Source);
    telemetry.emit(Telemetry.File, { phase: Telemetry.Publish, outcome: Telemetry.Succeeded });
    job.latest = published.latest; job.revision = published.revision;
    await this.finish(connection, key, job, pending);
  }
  private async uploadArtifactBytes(connection: Connection, key: string, job: ArtifactJob, snapshot: RemoteFileSnapshot,
    sha256: string, uploadPath: string, upload: Record<string, any>, current: () => boolean,
    telemetry: ReturnType<typeof captureRemoteFileTelemetry>): Promise<boolean> {
    if (upload.status === 'ready' || upload.status === 'published') return true;
    const partBytes = Number(upload.partBytes), partCount = Number(upload.partCount), size = Number(snapshot.sizeBytes);
    if (!Number.isInteger(partBytes) || partBytes < 1 || partBytes > 4 * 1024 * 1024 || partCount !== Math.ceil(size / partBytes) || !Array.isArray(upload.completedParts)
      || upload.completedParts.some((value: unknown) => !Number.isInteger(value) || Number(value) < 1 || Number(value) > partCount)) throw new Error(RemoteFileReason.Transfer);
    const completed = new Set<number>(upload.completedParts);
    const handle = await fs.promises.open(snapshot.path, 'r');
    try {
      for (let partNo = 1; partNo <= partCount; partNo++) {
        if (!current()) throw new Error(RemoteFileReason.Access);
        if (completed.has(partNo)) continue;
        // A live turn arrived while sending a historical file. Resume on the same server upload ID.
        if (this.publishingManual && this.rerunRequested) return false;
        const offset = (partNo - 1) * partBytes, length = Math.min(partBytes, size - offset), buffer = new Uint8Array(length);
        let read = 0;
        while (read < length) { const chunk = await handle.read(buffer, read, length - read, offset + read); if (!chunk.bytesRead) throw new Error(RemoteFileReason.Source); read += chunk.bytesRead; }
        const digest = createHash('sha256').update(buffer).digest('hex');
        // Electron computes Content-Length from these fixed bytes; setting it manually rejects net.fetch.
        await this.request(connection, `${uploadPath}/parts/${partNo}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'X-Content-SHA256': digest }, body: buffer.buffer });
        telemetry.emit(Telemetry.File, { phase: Telemetry.Upload, outcome: Telemetry.Succeeded, part_count: 1, bytes: buffer.byteLength });
        completed.add(partNo);
        job.retry = undefined; job.retryAt = undefined; this.save(connection, key, job);
      }
    } finally { await handle.close(); }
    await this.json(connection, `${uploadPath}/complete`, { sha256 });
    telemetry.emit(Telemetry.File, { phase: Telemetry.Complete, outcome: Telemetry.Succeeded });
    return true;
  }
  private async replaceExpiredPublication(connection: Connection, key: string, job: ArtifactJob, pending: Publication,
    upload: Record<string, any>, current: () => boolean, sha256: string): Promise<void> {
    // Only an explicit, matching unpublished tombstone permits a new operation ID. Timeouts/404s are not proof of expiry.
    if (upload.published !== false || !expiredUploadStates.has(upload.publicationStatus)
      || upload.artifactId !== job.artifactId || upload.assetId !== pending.assetId || upload.artifactVersion !== pending.artifactVersion
      || upload.publicationId !== pending.publicationId || upload.captureSequence !== pending.captureSequence
      || upload.expectedLatestVersion !== pending.expectedLatestVersion || upload.sha256 !== sha256 || upload.sizeBytes !== pending.snapshot.sizeBytes) throw new Error(RemoteFileReason.Transfer);
    for (const role of ['previewBundle', 'compatiblePreview'] as const) {
      const receipt = upload[role];
      if ((!receipt && pending[role] && pending.artifactPreviewVersion === '1')
        || receipt && (receipt.sha256 !== pending[role]?.sha256 || receipt.sizeBytes !== pending[role]?.sizeBytes)) throw new Error(RemoteFileReason.Transfer);
    }
    const latest = await this.json(connection, `/sessions/${escapeId(job.sessionId)}/artifacts/${escapeId(job.artifactId!)}`) as RemoteArtifactManifest;
    if (latest.artifactId !== job.artifactId || latest.sessionId !== job.sessionId || latest.pendingArtifactVersion !== null
      || latest.latestVersion !== pending.expectedLatestVersion || (latest.latest?.artifactVersion || '0') !== pending.expectedLatestVersion
      || !/^\d+$/u.test(latest.lastCaptureSequence) || BigInt(latest.lastCaptureSequence) >= BigInt(pending.captureSequence)) throw new Error(RemoteFileReason.Transfer);
    if (!pending.snapshot.cacheIdentity || !pending.snapshot.sha256
      || path.dirname(pending.snapshot.path) !== remoteFileCacheDirectory(this.deps.cacheRoot, connection.owner)
      || await verifyRemoteFileSnapshot(pending.snapshot, current) !== sha256) throw new Error(RemoteFileReason.Source);
    if (!current()) throw new Error(RemoteFileReason.Access);
    if (upload.rejection) {
      const { representation, reason } = upload.rejection;
      if (!['FILE_CONTENT_INVALID', 'FILE_TOO_LARGE'].includes(reason)) throw new Error(RemoteFileReason.Transfer);
      const context = { owner: connection.owner, cacheRoot: this.deps.cacheRoot, assert: () => {
        if (!current()) throw new Error(RemoteFileReason.Access);
      } };
      let substitute: RemoteFileSnapshot | undefined;
      let name = pending.fileName;
      let committed = false, retired = false;
      try {
        if (representation === 'original') {
          if (!this.policy?.artifactPreview?.previewOnly || pending.artifactPreviewVersion !== '1' || pending.previewOnly || isWorkspaceEnvFileName(pending.fileName) || reason !== 'FILE_CONTENT_INVALID')
            throw new RemoteFileRequestError(reason, 415, null, reason);
          const extension = path.extname(name).toLowerCase();
          const base = path.basename(name, path.extname(name));
          if (extension === '.xlsx' || extension === '.xls') {
            name = base + '.preview.xlsx';
            substitute = await captureWorkbookPreviewOnly(pending.snapshot, context, extension === '.xls');
          } else if (extension === '.svg') {
            name = base + '.preview.png';
            substitute = await captureSvgPreviewOnly(pending.fileName, pending.snapshot, context);
          } else if (DOCUMENT_PREVIEW_EXTENSIONS.has(extension)) {
            name = base + '.preview.pdf';
            substitute = await captureDocumentPreviewOnly(pending.fileName, pending.snapshot, context);
          }
          if (!substitute) throw new RemoteFileRequestError(reason, 415, null, reason);
          const denied = remoteFileRule(this.policy, name, substitute.sizeBytes, true);
          if (denied) throw new RemoteFileRequestError(denied, 415, null, denied);
        } else if (!(representation === 'preview-bundle' && pending.previewBundle || representation === 'compatible-preview' && pending.compatiblePreview)) {
          throw new Error(RemoteFileReason.Transfer);
        }
        context.assert();
        this.replaceUnpublishedHead(connection, key, job, pending, { ...pending,
          fileName: name, mimeType: substitute ? mime(name) : pending.mimeType, snapshot: substitute ?? pending.snapshot,
          ...(substitute ? { previewOnly: { originalName: pending.fileName, originalSha256: sha256 } } : {}), terminal: !substitute && pending.terminal });
        committed = true;
      } catch (error) {
        if (!(error instanceof RemoteFileRequestError) || !['FILE_CONTENT_INVALID', 'FILE_TOO_LARGE', 'FILE_TYPE_NOT_ALLOWED'].includes(error.serverReason || '')) throw error;
        context.assert();
        this.replaceUnpublishedHead(connection, key, job, pending, null, reason);
        retired = true;
      } finally {
        const unused = retired ? [pending.snapshot, pending.previewBundle, pending.compatiblePreview, substitute] : committed ? [pending.previewBundle, pending.compatiblePreview, ...(substitute ? [pending.snapshot] : [])] : [substitute];
        for (const snapshot of unused) if (snapshot) await fs.promises.rm(snapshot.path, { force: true }).catch((): void => undefined);
      }
      return;
    }
    // Retire the old ID atomically so the durable queue merge cannot resurrect it. Preserve bytes, order and the original CAS.
    job.completedPublications = [...(job.completedPublications || []), pending.publicationId];
    pending.publicationId = randomUUID(); pending.assetId = undefined; pending.artifactVersion = undefined; pending.generation = undefined;
    job.latest = latest.latest; job.revision = latest.revision; this.save(connection, key, job);
  }
  private replaceUnpublishedHead(connection: Connection, key: string, job: ArtifactJob, pending: Publication,
    replacement: Publication | null, rejectionReason?: string): void {
    this.deps.store.transaction(() => {
      // Merge captures made during conversion. Only the head may have been submitted.
      this.save(connection, key, job);
      if (job.queue[0]?.publicationId !== pending.publicationId
        || job.queue.slice(1).some(item => item.assetId || item.expectedLatestVersion)) throw new Error(RemoteFileReason.Transfer);
      const later = job.queue.slice(1);
      if (replacement) {
        job.queue = [{ ...replacement, publicationId: randomUUID(), captureSequence: String(BigInt(pending.captureSequence) + 1n),
          assetId: undefined, artifactVersion: undefined, generation: undefined, previewBundle: undefined, compatiblePreview: undefined },
          ...later.map(item => ({ ...item, captureSequence: String(BigInt(item.captureSequence) + 1n) }))];
        job.captureSequence = String(BigInt(job.captureSequence) + 1n);
      } else {
        job.queue = later;
        job.rejectedMessages = { ...job.rejectedMessages, [pending.messageId]: { name: pending.fileName,
          sizeBytes: pending.snapshot.sizeBytes, reason: rejectionReason!, explicitDelivery: pending.explicitDelivery } };
      }
      job.completedPublications = [...(job.completedPublications || []), pending.publicationId];
      job.retry = undefined; job.retryAt = undefined; job.reason = pending.messageId === job.messageId ? rejectionReason : undefined;
      this.save(connection, key, job);
    });
  }

  private async finish(connection: Connection, key: string, job: ArtifactJob, pending: Publication): Promise<void> {
    const telemetry = captureRemoteFileTelemetry(connection.owner, { device_id: connection.deviceId, direction: Telemetry.Artifact,
      local_session_id: job.localSessionId, session_id: job.sessionId, operation_kind: 'file_publication', operation_id: pending.publicationId });
    if (!job.latest) throw new Error(RemoteFileReason.Transfer);
    if (pending.terminal) await this.json(connection, `/artifacts/${escapeId(job.artifactId!)}/references`, {
      requestId: pending.publicationId, artifactVersion: job.latest.artifactVersion, messageId: pending.messageId,
      runId: pending.runId, sha256: pending.snapshot.sha256, kind: 'terminal',
    });
    if (pending.terminal) telemetry.emit(Telemetry.File, { phase: Telemetry.Reference, outcome: Telemetry.Succeeded });
    this.assert(connection, job.localSessionId);
    const previous = job.references[pending.messageId];
    // Reusing bytes for a new running message cannot pin it early: that message may still publish a later final version.
    if (!previous?.pinned && (pending.terminal || pending.artifactVersion || previous)) job.references[pending.messageId] = { runId: pending.runId, latest: job.latest, pinned: pending.terminal,
      ...(pending.explicitDelivery || previous?.explicitDelivery ? { explicitDelivery: true } : {}) };
    job.queue = job.queue.filter(item => item.publicationId !== pending.publicationId);
    job.completedPublications = [...(job.completedPublications || []), pending.publicationId];
    if (job.reason !== RemoteFileReason.Final) job.reason = undefined;
    job.retry = undefined; job.retryAt = undefined; this.save(connection, key, job);
    removeDeliveryOutcomeByArtifactId(this.deps.store.db, connection, job.localSessionId, pending.messageId, job.localArtifactId);
    remoteFileDiagnostic('publication_finished', { sessionId: job.localSessionId, remoteSessionId: job.sessionId, runId: pending.runId, messageId: pending.messageId,
      localArtifactId: job.localArtifactId, artifactId: job.artifactId, version: job.latest.artifactVersion, referenced: Boolean(job.references[pending.messageId]), pinned: pending.terminal });
    telemetry.emit(Telemetry.File, { phase: Telemetry.LocalCommit, outcome: Telemetry.Succeeded });
    const preview = pending.previewBundle ?? pending.compatiblePreview;
    await Promise.all([pending.snapshot, ...(preview ? [preview] : [])].map(file => fs.promises.rm(file.path, { force: true }))).catch(error => { telemetry.emit(Telemetry.Stage, { stage: Telemetry.Cleanup, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) }); });
  }
  private reconcileDeliveryOutcomes(connection: Connection): void {
    const db = this.deps.store.db;
    if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_local_artifacts'").get()) return;
    const outcomes = listScopeDeliveryOutcomes(db, connection);
    if (!outcomes.length) return;
    const lookup = db.prepare(`
      SELECT a.id, a.file_path, a.file_name, a.size_bytes
      FROM library_local_artifacts a
      JOIN library_artifact_sessions r ON r.artifact_id = a.id
      WHERE r.session_id = ? AND r.last_message_id = ? AND a.file_path IS NOT NULL
      ORDER BY a.id LIMIT 64
    `);
    for (const { record } of outcomes) {
      if (!this.current(connection, record.localSessionId)) continue;
      if (this.deps.store.sync(record.localSessionId)?.device_id !== connection.deviceId) continue;
      const rows = lookup.all(record.localSessionId, record.messageId) as Array<{
        id: string; file_path: string; file_name: string; size_bytes: number;
      }>;
      if (!rows.length) continue;
      const byHash = new Map(rows.map(row => [deliveryPathHash(row.file_path), row]));
      let touched = false;
      for (const [pathHash, item] of Object.entries(record.items)) {
        const matched = byHash.get(pathHash);
        if (!matched || !safeId(matched.id) || !safeId(record.messageId) || !safeId(record.runId)) continue;
        if (item.state === DeliveryOutcomeState.Blocked && remoteArtifactReasons.has(item.reason)
          && Number.isSafeInteger(matched.size_bytes) && matched.size_bytes >= 0) {
          const { key, job } = this.getJob(connection, {
            id: matched.id, file_path: matched.file_path, file_name: matched.file_name,
            file_identity: '', updated_at: 0, message_id: record.messageId,
            run_id: record.runId, session_id: record.localSessionId,
          });
          if (!job.references[record.messageId] && !job.queue.some(queued => queued.messageId === record.messageId)) {
            // A late catalog row can carry a stale label or size. Keep the explicit rejection's sanitized metadata.
            const supplied = item.explicitDelivery && item.reason === RemoteFileReason.Type;
            job.rejectedMessages = {
              ...job.rejectedMessages,
              [record.messageId]: {
                name: supplied ? item.name : matched.file_name,
                sizeBytes: supplied && item.sizeBytes ? item.sizeBytes : String(matched.size_bytes),
                reason: item.reason,
                ...(item.explicitDelivery ? { explicitDelivery: true as const } : {}),
              },
            };
            this.save(connection, key, job);
          }
          if (removeDeliveryOutcomeItem(db, connection, record.localSessionId, record.messageId, pathHash)) touched = true;
        } else if (item.state === DeliveryOutcomeState.NeedsConfirmation || !remoteArtifactReasons.has(item.reason)) {
          // Once catalogued, the raw catalog row projects desktop_only with its real artifact ID and no failure reason.
          if (removeDeliveryOutcomeItem(db, connection, record.localSessionId, record.messageId, pathHash)) touched = true;
        }
      }
      if (touched) {
        this.deps.store.markFilesDirty(record.localSessionId);
        touchAvailabilityMessage(db, record.localSessionId, record.messageId);
      }
    }
  }
  private projection(sessionId: string, messageId: string): RemoteArtifactProjection[] {
    const connection = this.connection;
    if (!connection || !this.current(connection, sessionId)) return [];
    const projected = projectRemoteArtifacts(this.fileEntries<ArtifactJob>(`${this.prefix(connection)}${sessionId}:`, false, true)
      .map(row => row.value).filter(job => job.localSessionId === sessionId), messageId);
    const outcome = readDeliveryOutcome(this.deps.store.db, connection, sessionId, messageId);
    return outcome ? [...projected, ...projectDeliveryOutcomes(projected, [outcome], messageId)] : projected;
  }
}
