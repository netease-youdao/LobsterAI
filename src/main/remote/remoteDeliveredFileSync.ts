import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { hasSuccessfulFileProducer } from '../../shared/artifactPreview/declaredFiles';
import { isConversationArtifactFileName } from '../../shared/artifactPreview/displayPolicy';
import { getLibraryArtifactTypeForExtension, LibraryOrigin, LibraryRelationKind } from '../../shared/library/constants';
import type { LibraryArtifactCandidate } from '../../shared/library/types';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import { negotiatedArtifactRule, previewRequiresUtf8, type RemoteFilePolicy, RemoteFileReason, remoteFileRule } from '../../shared/remote/files';
import type { LibraryIndexedFile } from '../library/libraryLocalStore';
import { payloadHash, sameOwner } from './canonical';
import { bindDesktopToolObserver, DesktopDeliveryEvidence, DesktopDeliveryRollout, type DesktopReceipt, desktopRunOrigin, isExplicitDeliveryEnabled, type LiveDeliveryOrigin, MOBILE_DELIVERY_EVIDENCE_ENV, receiptCurrent } from './desktopDeliveryEvidence';
import { captureDeliveryBaseline, changedDeliveredFile, deliveredFileDeclarations, type DeliveryBaseline, FILE_DELIVERY_PREFIX, localDeliveryPath, newWebsiteDirectory, PartialDeliveryProof, RemoteFileDeliveryKind } from './remoteDeliveredFiles';
import { deliveredToolOutputs, type DeliveryMessage } from './remoteDeliveredToolOutputs';
import { cleanupEmptyRunArtifactsDir, DeliveryReceiptSource, DeliverySyncEligibility, normalizeDeliveryPathKey, RemoteDeliveryLedger } from './remoteDeliveryLedger';
import { DeliveryOutcomeState } from './remoteDeliveryOutcome';
import { remoteFileDiagnostic, remoteFileDiagnosticKey } from './remoteFileDiagnostics';
import { captureRemoteFileSnapshot, type RemoteFileSnapshot, verifyRemoteFileSnapshot } from './remoteFileSnapshots';
import { captureRemoteFileTelemetry, RemoteFileTelemetry as Telemetry, remoteFileTelemetryReason } from './remoteFileTelemetry';
import { replyToolState } from './remoteReplyProjection';
import { LocalDispatchOrigin, type RemoteRun, type RemoteStore } from './remoteStore';

export interface DeliveredFileDependencies {
  store: RemoteStore;
  cacheRoot: string;
  access(filePath: string): { assertAllowed(): void };
  recordArtifact?(candidate: LibraryArtifactCandidate, owner: RemoteOwner, assertCurrent: () => void,
    validateIndexed: (file: LibraryIndexedFile) => void): Promise<boolean>;
  baselineBudgetMs?: number;
}

interface DeliveryVersion {
  identity: string;
  sha256: string;
  origin?: LiveDeliveryOrigin;
}

interface PreparedDelivery {
  runId: string;
  ordinal: string;
  cwd?: string;
  owner: RemoteOwner;
  baseline: DeliveryBaseline;
  versions: ReadonlyMap<string, DeliveryVersion | null>;
}

interface PendingRun {
  sessionId: string;
  ordinal: string;
  previous: PreparedDelivery[];
  owner: RemoteOwner;
  runId: string;
  cwd?: string;
  baseline?: DeliveryBaseline;
  current(): boolean;
  retryAt: number;
  captured: Map<string, DeliveryVersion | null>;
  evidence?: DesktopDeliveryEvidence;
  restored?: DesktopReceipt[];
  userStopped?: boolean;
  waiting?: Map<string, string>;
  checkpoint?: { key: string; digest: string; finishedAt: string };
}
interface DeliveryScope { owner: RemoteOwner; environment: string; deviceId: string }
interface DeliveryCheckpoint extends DeliveryScope {
  sessionId: string; runId: string; ordinal: string; finishedAt: string; cwd?: string;
  digest: string; roots: DeliveryBaseline['roots']; receipts?: DesktopReceipt[];
  directories: Array<Omit<DeliveryBaseline['directories'][number], 'existingNames'> & { existingNames: string[] }>;
}
const terminal = new Set<string>([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted]);
const DeliveryTool = { Write: 'write', Edit: 'edit', Result: 'tool_result', Call: 'tool_use' } as const;

// chmod changes ctime after an explicit delivery. Only accept the same dev, inode,
// size and mtime here. The snapshot must still match the receipt's SHA-256 below.
function matchesDeliveryIdentity(current: string, recorded: string, explicit: boolean): boolean {
  if (current === recorded) return true;
  if (!explicit) return false;
  const fields = recorded.split(':');
  const candidate = current.split(':');
  return fields.length === 5 && fields[4] !== '' && Number.isFinite(Number(fields[4]))
    && fields.slice(0, 4).every((field, index) => field === candidate[index]);
}

function canCollect(run: RemoteRun, entry: PendingRun): boolean {
  return run.status === RemoteRunStatus.Succeeded || (run.status === RemoteRunStatus.Cancelled && entry.userStopped === true);
}

// A cancelled approval or interrupted tool can leave a final result without a completed write.
function completedToolEvidence(row: DeliveryMessage): boolean {
  return row.type !== DeliveryTool.Result || (row.metadata.isFinal === true
    && !row.metadata.toolFailureCode
    && (!row.metadata.status || row.metadata.status === RemoteRunStatus.Succeeded)
    && replyToolState(row.type, row.metadata) === RemoteRunStatus.Succeeded);
}

const MAX_DELIVERY_HISTORY = 8;
const MAX_PENDING_RUNS = 32;
const MAX_FINAL_AGE_MS = 10 * 60_000;
const MAX_RECOVERY_AGE_MS = 24 * 60 * 60_000;
const deliveryKey = (sessionId: string, runId: string): string => `${FILE_DELIVERY_PREFIX}${sessionId}:${runId}`;

/** Metadata observation never uploads a directory: explicit live deliveries retain owner, run and immutable-file evidence. */
export class RemoteDeliveredFileSync {
  private readonly pending = new Map<string, PendingRun>();
  private readonly latest = new Map<string, PreparedDelivery[]>();
  private readonly ledger: RemoteDeliveryLedger;
  constructor(private readonly deps: DeliveredFileDependencies, private readonly prepared?: (sessionId: string, runId: string) => void,
    private readonly desktopEnabled?: () => boolean, private readonly evidenceReady?: () => void) {
    this.ledger = new RemoteDeliveryLedger(deps.store.db);
    if (desktopEnabled) bindDesktopToolObserver(deps.store, (sessionId, runId, id, type, metadata) =>
      this.pending.get(deliveryKey(sessionId, runId))?.evidence?.observe(id, type, metadata));
  }

  private desktopOrigin(entry: PendingRun): LiveDeliveryOrigin | null {
    try { return this.desktopEnabled?.() ? desktopRunOrigin(this.deps.store, entry.owner, entry.sessionId, entry.runId) : null; }
    catch { return null; }
  }

  private desktopAllowed(entry: PendingRun): boolean {
    return this.desktopOrigin(entry) !== null;
  }

  private explicitPublishAllowed(entry: PendingRun): boolean {
    if (!isExplicitDeliveryEnabled()) return false;
    const origin = this.desktopOrigin(entry);
    if (!origin) return false;
    if (process.env.LOBSTERAI_DESKTOP_DELIVERY === DesktopDeliveryRollout.Observe) return false;
    if (origin === LocalDispatchOrigin.Mobile && process.env[MOBILE_DELIVERY_EVIDENCE_ENV] === DesktopDeliveryRollout.Observe) return false;
    return true;
  }

  private presentDeclarations(messages: DeliveryMessage[], cwd?: string): string[] {
    const succeeded = new Set(messages
      .filter(row => row.type === 'tool_result' && row.metadata.isFinal === true
        && row.metadata.isError !== true && row.metadata.isStreaming !== true
        && typeof row.metadata.toolUseId === 'string')
      .map(row => row.metadata.toolUseId as string));
    const files: string[] = [];
    for (const row of messages) {
      if (row.type !== 'tool_use' || row.metadata.toolName !== 'present'
        || typeof row.metadata.toolUseId !== 'string' || !succeeded.has(row.metadata.toolUseId)) continue;
      const input = row.metadata.toolInput as { files?: unknown } | undefined;
      if (!Array.isArray(input?.files)) continue;
      for (const item of input.files.slice(0, 8)) {
        const rawPath = item && typeof item === 'object' ? (item as { path?: unknown }).path : undefined;
        if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
        const resolved = localDeliveryPath(rawPath.trim(), false, cwd)
          ?? (cwd && !path.isAbsolute(rawPath.trim()) ? localDeliveryPath(path.resolve(cwd, rawPath.trim()), false) : null);
        if (resolved) files.push(resolved);
      }
    }
    return files;
  }

  private persistEvidence(entry: PendingRun): void {
    if (!entry.checkpoint || !entry.current() || !entry.evidence) return;
    const saved = this.deps.store.get<DeliveryCheckpoint>(entry.checkpoint.key);
    if (!saved || saved.digest !== entry.checkpoint.digest) return;
    this.deps.store.put(entry.checkpoint.key, { ...saved, receipts: entry.evidence.receipts() });
    this.evidenceReady?.();
  }
  private runFor(entry: PendingRun): RemoteRun | null {
    const { sessionId, runId, ordinal } = entry;
    const store = this.deps.store;
    const run = store.run(sessionId);
    if (!run) return null;
    if (run.runId === runId) return store.get<string>(`fileRunOrdinal:${sessionId}`) === ordinal ? run : null;
    // A completed turn may still be sealing its files when the user replies.
    // Never substitute the next turn's boundary, messages or execution evidence.
    if (!entry.checkpoint || store.get<string>(`fileRunOrdinal:${sessionId}:${runId}`) !== ordinal) return null;
    const history = store.get<RemoteRun>(`runHistory:${sessionId}:${runId}`);
    return history?.runId === runId && canCollect(history, entry) && history.finishedAt === entry.checkpoint.finishedAt ? history : null;
  }
  private finish(entry: PendingRun): void {
    const key = deliveryKey(entry.sessionId, entry.runId);
    if (this.pending.get(key) !== entry) return;
    if (entry.checkpoint) this.deps.store.remove(entry.checkpoint.key);
    this.pending.delete(key);
    const active = this.deps.store.run(entry.sessionId);
    if (!active || active.runId !== entry.runId || terminal.has(active.status)) {
      // A stop can land between a successful write and the final reply. Retain
      // only verified identities in the bounded live history before cleanup.
      if (entry.baseline?.roots && this.explicitPublishAllowed(entry)) {
        for (const receipt of this.ledger.listForRun(entry.sessionId, entry.runId, payloadHash(entry.owner))) {
          if (receipt.syncEligibility !== DeliverySyncEligibility.Eligible) {
            // A later link cannot replace the confirmation required by the original delivery.
            entry.captured.set(receipt.filePath, null);
            continue;
          }
          if (entry.captured.has(receipt.filePath)) continue;
          entry.captured.set(receipt.filePath, { identity: receipt.fileIdentity, sha256: receipt.sha256, origin: receipt.origin });
        }
      }
      this.ledger.deleteForRun(entry.sessionId, entry.runId);
      void cleanupEmptyRunArtifactsDir(entry.cwd, entry.runId);
    }
  }
  private deliveryMessages(entry: PendingRun): DeliveryMessage[] {
    const messages = this.messages(entry.sessionId, entry.runId);
    return entry.userStopped ? messages.filter(completedToolEvidence) : messages;
  }

  private finalReply(messages: DeliveryMessage[], userStopped?: boolean): DeliveryMessage | undefined {
    const reply = messages.find(message => message.type === 'assistant' && message.metadata.isThinking !== true
      && message.metadata.isStreaming !== true);
    // Tool result content is omitted in messages(), so stdout cannot declare a delivery.
    return reply ?? (userStopped ? messages.find(row => row.type === DeliveryTool.Result) : undefined);
  }

  private stoppedWrites(messages: DeliveryMessage[], cwd?: string, after?: DeliveryMessage): string[] {
    const files: string[] = [];
    for (const row of messages) {
      // Messages are newest first. An earlier reply cannot select files written after it.
      if (row === after) break;
      if (row.type !== DeliveryTool.Call || row.metadata.toolName !== DeliveryTool.Write) continue;
      const input = row.metadata.toolInput as { file_path?: unknown } | undefined;
      if (typeof input?.file_path !== 'string') continue;
      const file = localDeliveryPath(input.file_path, false)
        ?? (cwd && !path.isAbsolute(input.file_path) ? localDeliveryPath(path.resolve(cwd, input.file_path), false) : null);
      // Match the desktop card exclusions even for writes in a fully inventoried root.
      if (!file || !isConversationArtifactFileName(file)
        || file.split(path.sep).some(part => part.startsWith('.') || part.toLowerCase() === 'node_modules')) continue;
      if (this.writtenEntry(messages, file, cwd)) files.push(file);
    }
    return files;
  }
  clear(preserve = false): void {
    for (const entry of this.pending.values()) {
      if (!preserve) this.finish(entry);
      remoteFileDiagnostic('delivery_discarded', { sessionId: entry.sessionId, runId: entry.runId, reason: 'CONNECTION_RESET' });
    }
    this.pending.clear();
    this.latest.clear();
  }

  // Only the live completion path can create a checkpoint. It contains metadata
  // and a digest of the declaration and tool evidence, never file or reply bytes.
  checkpoint(sessionId: string, runId: string, scope: DeliveryScope, userStopped = false): boolean {
    const key = deliveryKey(sessionId, runId);
    const entry = this.pending.get(key);
    if (!entry?.baseline || entry.runId !== runId || !entry.current() || !sameOwner(scope.owner, entry.owner)) return false;
    if (entry.checkpoint) return false;
    const run = this.deps.store.run(sessionId);
    const ordinal = this.deps.store.get<string>(`fileRunOrdinal:${sessionId}`);
    if (!run || run.runId !== runId || !run.finishedAt || !ordinal) return false;
    entry.userStopped = userStopped && run.status === RemoteRunStatus.Cancelled;
    if (!canCollect(run, entry)) return false;
    const messages = this.deliveryMessages(entry);
    const final = this.finalReply(messages, entry.userStopped);
    // Leave no durable directory metadata for ordinary text-only turns.
    if (!final || final.content === null || (!deliveredFileDeclarations(final.content, entry.cwd, true).length
      && !(entry.userStopped && this.stoppedWrites(messages, entry.cwd).length)
      && !this.presentDeclarations(messages, entry.cwd).length
      && !(isExplicitDeliveryEnabled() && this.ledger.hasExplicitDeliveries(sessionId, runId, payloadHash(entry.owner)))
      && ![...deliveredToolOutputs(messages, () => undefined).values()].some(output => output.generatedMedia))) return false;
    const digest = payloadHash(messages);
    const saved: DeliveryCheckpoint = {
      sessionId, runId, ordinal, finishedAt: run.finishedAt, ...(entry.cwd ? { cwd: entry.cwd } : {}), digest,
      owner: entry.owner, deviceId: scope.deviceId, environment: scope.environment,
      roots: entry.baseline.roots || [], ...(entry.evidence ? { receipts: entry.evidence.receipts() } : {}),
      directories: entry.baseline.directories.map(dir => ({ ...dir, existingNames: [...dir.existingNames || []] })),
    };
    this.deps.store.put(key, saved);
    entry.checkpoint = { key, digest, finishedAt: run.finishedAt };
    return true;
  }

  restore(scope: DeliveryScope, admitted: (id: string) => boolean): void {
    const store = this.deps.store;
    for (const row of store.scanEntries<DeliveryCheckpoint>(FILE_DELIVERY_PREFIX, { limit: MAX_PENDING_RUNS }).rows) {
      if (row.state !== 'valid') continue;
      const saved = row.value;
      if (!saved?.owner || !sameOwner(saved.owner, scope.owner) || saved.deviceId !== scope.deviceId || saved.environment !== scope.environment) continue;
      const { sessionId, runId, ordinal, finishedAt, owner, cwd, digest } = saved;
      if (row.key !== deliveryKey(sessionId, runId) || this.pending.has(row.key)) continue;
      const boundary = store.get<DeliveryScope & { ordinal: string; finishedAt: string; userStopped?: boolean }>(`fileTerminalBoundary:${sessionId}:${runId}`);
      const entry: PendingRun = {
        userStopped: boundary?.userStopped === true,
        restored: Array.isArray(saved.receipts) ? saved.receipts.slice(0, 20) : [],
        sessionId, ordinal, previous: [], owner, runId, cwd, retryAt: 0, captured: new Map(), checkpoint: { key: row.key, digest, finishedAt },
        current: () => this.pending.get(row.key) === entry && admitted(sessionId) && sameOwner(owner, store.owner(sessionId))
          && this.runFor(entry)?.finishedAt === finishedAt,
      };
      if (!boundary?.owner || !sameOwner(boundary.owner, owner) || boundary.deviceId !== scope.deviceId || boundary.environment !== scope.environment
        || boundary.ordinal !== ordinal || boundary.finishedAt !== finishedAt || !Array.isArray(saved.roots)
        || !Array.isArray(saved.directories) || saved.directories.length > 2 || saved.roots.length > 2
        || saved.directories.some(dir => !Array.isArray(dir?.existingNames) || !dir.files)
        || digest !== payloadHash(this.deliveryMessages(entry))) {
        store.remove(row.key); continue;
      }
      entry.baseline = { roots: saved.roots, directories: saved.directories.map(dir => ({ ...dir, existingNames: new Set(dir.existingNames) })), current: entry.current };
      this.pending.set(row.key, entry);
      if (!entry.current()) this.finish(entry);
    }
  }

  /** Optional discovery never delays engine dispatch; only metadata predating this boundary can authorize discovery. */
  startPreparation(sessionId: string, roots: string[], owner: RemoteOwner, validEpoch: () => boolean): void {
    const observedBefore = Date.now();
    void this.prepare(sessionId,roots,owner,validEpoch,observedBefore).catch(() => { /* Discovery is optional. */ });
  }
  async prepare(sessionId: string, roots: string[], owner: RemoteOwner, validEpoch: () => boolean, observedBefore?: number): Promise<void> {
    if (!this.deps.recordArtifact || !validEpoch() || !sameOwner(owner, this.deps.store.owner(sessionId))) {
      remoteFileDiagnostic('prepare_skipped', { sessionId, reason: !this.deps.recordArtifact ? 'INDEXER_UNAVAILABLE' : 'CONTEXT_INVALID' }); return;
    }
    const telemetry = captureRemoteFileTelemetry(owner, { local_session_id: sessionId, direction: Telemetry.Artifact, operation_kind: 'file_publication' });
    const run = this.deps.store.run(sessionId);
    const ordinal = this.deps.store.get<string>(`fileRunOrdinal:${sessionId}`);
    if (!run || terminal.has(run.status) || !ordinal) {
      remoteFileDiagnostic('prepare_skipped', { sessionId, runId: run?.runId, reason: !run ? 'RUN_MISSING' : !ordinal ? 'ORDINAL_MISSING' : 'RUN_ALREADY_TERMINAL' }); return;
    }
    // A continuation of the same run must retain its pre-execution baseline.
    const key = deliveryKey(sessionId, run.runId);
    if (this.pending.has(key)) return;
    if (this.pending.size >= MAX_PENDING_RUNS) {
      const evicted = [...this.pending.values()].find(pending => pending.waiting) ?? this.pending.values().next().value!;
      remoteFileDiagnostic('delivery_discarded', { sessionId: evicted.sessionId, runId: evicted.runId, reason: 'PENDING_RUN_LIMIT' });
      this.finish(evicted);
    }
    const history = this.latest.get(sessionId) ?? [];
    const latest = history[0];
    this.latest.delete(sessionId);
    const entry: PendingRun = {
      previous: latest && sameOwner(owner, latest.owner) && latest.baseline.current()
        && /^\d{1,30}$/u.test(latest.ordinal) && String(BigInt(latest.ordinal) + 1n) === ordinal ? history : [],
      sessionId, ordinal, owner, runId: run.runId, retryAt: 0, captured: new Map(),
      // The first requested root is the session cwd, even if only the Desktop scan succeeds.
      cwd: roots[0] && path.isAbsolute(roots[0]) ? path.resolve(roots[0]) : undefined,
      current: () => this.pending.get(key) === entry && validEpoch() && sameOwner(owner, this.deps.store.owner(sessionId))
        && !!this.runFor(entry),
    };
    this.pending.set(key, entry);
    const runOrigin = this.desktopOrigin(entry);
    if (runOrigin) {
      entry.evidence = new DesktopDeliveryEvidence(roots.slice(0, 2), () => entry.current() && this.desktopAllowed(entry),
        file => this.deps.access(file), () => this.persistEvidence(entry), runOrigin);
    }
    remoteFileDiagnostic('prepare_started', { sessionId, runId: run.runId, rootCount: Math.min(roots.length, 2), asynchronous: observedBefore !== undefined });
    try {
      const baseline = await captureDeliveryBaseline(roots.slice(0, 2), entry.current, observedBefore,
        reason => remoteFileDiagnostic('baseline_rejected', { sessionId, runId: run.runId, reason }),
        this.deps.baselineBudgetMs);
      remoteFileDiagnostic('baseline_finished', { sessionId, runId: run.runId, directoryCount: baseline.directories.length, current: entry.current() });
      if (!entry.current() || !baseline.roots?.length) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: run.runId, reason: !entry.current() ? 'CONTEXT_CHANGED' : 'BASELINE_EMPTY' });
        this.finish(entry);
        return;
      }
      entry.baseline = baseline;
      if (this.deps.store.run(sessionId)?.finishedAt) this.prepared?.(sessionId, run.runId);
      // Keep metadata only. The next reply selects the path before any file bytes are read.
      if (this.latest.size >= MAX_PENDING_RUNS) this.latest.delete(this.latest.keys().next().value!);
      this.latest.set(sessionId, [{
        runId: run.runId, ordinal, cwd: entry.cwd, owner, baseline: { ...baseline, current: validEpoch }, versions: entry.captured,
      }, ...entry.previous.slice(0, MAX_DELIVERY_HISTORY - 1)]);
      telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Succeeded, run_id: run.runId });
    } catch (error) { this.finish(entry);
      remoteFileDiagnostic('prepare_failed', { sessionId, runId: run.runId, reason: remoteFileTelemetryReason(error) });
      telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Failed, run_id: run.runId, reason: remoteFileTelemetryReason(error) }); }
  }

  private messages(sessionId: string, runId: string, includeToolResults = false): DeliveryMessage[] {
    const rows = this.deps.store.db.prepare(`SELECT id,type,CASE WHEN type='assistant' OR (? AND type='tool_result') THEN CASE WHEN length(content)<=65536 THEN content ELSE NULL END ELSE '' END AS content,metadata FROM cowork_messages
      WHERE session_id=? AND length(metadata)<=65536
      ${includeToolResults ? "AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.remoteRunId') END=?" : ''}
      AND type IN ('assistant','tool_use','tool_result') ORDER BY sequence DESC LIMIT 160`).all(Number(includeToolResults), sessionId, ...(includeToolResults ? [runId] : [])) as Array<{
        id: string; type: string; content: string | null; metadata: string;
      }>;
    return rows.flatMap(row => {
      try {
        const metadata = JSON.parse(row.metadata || '{}') as Record<string, unknown>;
        return metadata.remoteRunId === runId ? [{ ...row, rawMetadata: row.metadata, metadata }] : [];
      } catch { return []; }
    });
  }

  private deliveryHistory(sessionId: string, entry: PendingRun): Array<{ delivery: PreparedDelivery; finishedAt: number }> {
    const history: Array<{ delivery: PreparedDelivery; finishedAt: number }> = [];
    for (const delivery of entry.previous) {
      if (!delivery.baseline.current() || delivery.cwd !== entry.cwd) break;
      try {
        const run = this.deps.store.get<{ runId: string; status: string; finishedAt: string }>(`runHistory:${sessionId}:${delivery.runId}`);
        if (run?.runId !== delivery.runId || !terminal.has(run.status)
          || this.deps.store.get<string>(`fileRunOrdinal:${sessionId}:${delivery.runId}`) !== delivery.ordinal) break;
        const finishedAt = Date.parse(run.finishedAt);
        if (!Number.isFinite(finishedAt)) break;
        // Only interrupted chains can extend the handoff beyond the adjacent turn.
        if (run.status === RemoteRunStatus.Succeeded && history.length) break;
        history.push({ delivery, finishedAt });
        if (run.status === RemoteRunStatus.Succeeded) break;
      } catch { break; }
    }
    return history;
  }

  private producerNamedDeck(messages: DeliveryMessage[], filePath: string, cwd?: string): boolean {
    const calls = new Map(messages.filter(row => row.type === 'tool_use').map(row => [row.metadata.toolUseId, row]));
    return messages.some(result => {
      if (result.type !== 'tool_result') return false;
      const call = calls.get(result.metadata.toolUseId);
      if (!call || !hasSuccessfulFileProducer([call, result])) return false;
      const input = call.metadata.toolInput as Record<string, unknown> | undefined;
      const workingDir = typeof input?.cwd === 'string' ? input.cwd : typeof input?.workdir === 'string' ? input.workdir : cwd;
      const relative = workingDir && path.isAbsolute(workingDir) ? path.relative(workingDir, filePath) : undefined;
      const names = [filePath, relative, relative && '.' + path.sep + relative].filter((name): name is string => Boolean(name));
      if (names.includes(String(input?.file_path ?? input?.path ?? ''))) return true;
      // Match a whole path or quoted argument, never a suffix of another filename.
      const tokens = (value: string): string[] => Array.from(value.matchAll(/"([^"\n]+)"|'([^'\n]+)'|[^\s"'()\[\],]+/gu), m => m[1] ?? m[2] ?? m[0]);
      return [input?.command, result.content].some(value => typeof value === 'string' && tokens(value).some(token => names.includes(token)));
    });
  }

  private declarationCurrent(sessionId: string, runId: string, final: DeliveryMessage): boolean {
    if (final.type === DeliveryTool.Result) {
      return !!this.deps.store.db.prepare('SELECT 1 FROM cowork_messages WHERE id=? AND session_id=? AND type=? AND metadata=?')
        .get(final.id, sessionId, final.type, final.rawMetadata);
    }
    const row = this.deps.store.db.prepare(`SELECT content,metadata FROM cowork_messages
      WHERE id=? AND session_id=? AND type='assistant' AND length(content)<=65536 AND length(metadata)<=65536`)
      .get(final.id, sessionId) as { content: string; metadata: string } | undefined;
    if (!row || row.content !== final.content) return false;
    try {
      const metadata = JSON.parse(row.metadata) as Record<string, unknown>;
      return metadata.remoteRunId === runId && metadata.isThinking !== true && metadata.isStreaming !== true;
    } catch { return false; }
  }

  private toolOutputCurrent(sessionId: string, call: DeliveryMessage, result: DeliveryMessage, renderContent?: string): boolean {
    const row = this.deps.store.db.prepare(`SELECT count(*) AS matches FROM cowork_messages WHERE session_id=? AND
      ((id=? AND type='tool_use' AND metadata=?) OR (id=? AND type='tool_result' AND metadata=? AND (? IS NULL OR content=?)))`)
      .get(sessionId, call.id, call.rawMetadata, result.id, result.rawMetadata, renderContent ?? null, renderContent ?? null) as { matches: number };
    return row.matches === 2;
  }

  private completedMutation(messages: DeliveryMessage[], filePath: string, cwd: string | undefined,
    tool: typeof DeliveryTool.Write | typeof DeliveryTool.Edit) {
    const call = messages.find(message => {
      if (message.type !== DeliveryTool.Call || message.metadata.toolName !== tool) return false;
      const input = message.metadata.toolInput as { file_path?: unknown; content?: unknown } | undefined;
      if (typeof input?.file_path !== 'string' || (tool === DeliveryTool.Write && typeof input.content !== 'string')) return false;
      return input.file_path === filePath || !!cwd && !path.isAbsolute(input.file_path) && path.resolve(cwd, input.file_path) === filePath;
    });
    if (!call || typeof call.metadata.toolUseId !== 'string' || !call.metadata.toolUseId) return;
    const result = messages.find(message =>
      message.type === DeliveryTool.Result && message.metadata.toolUseId === call.metadata.toolUseId);
    if (result && completedToolEvidence(result)) return { call, result };
  }

  private writtenEntry(messages: DeliveryMessage[], filePath: string, cwd?: string) {
    const mutation = this.completedMutation(messages, filePath, cwd, DeliveryTool.Write);
    if (!mutation) return;
    const { call, result } = mutation;
    const content = (call.metadata.toolInput as { content: string }).content;
    return { call, result, content, digest: createHash('sha256').update(content).digest('hex') };
  }

  private claimedByAnotherTask(sessionId: string, filePath: string): boolean {
    const db = this.deps.store.db;
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='library_local_artifacts'").get()) return false;
    const key = process.platform === 'win32' ? filePath.replace(/\\/g, '/').toLowerCase() : filePath;
    return !!db.prepare(`SELECT 1 FROM library_local_artifacts a JOIN library_artifact_sessions r ON r.artifact_id=a.id
      WHERE r.session_id<>? AND a.path_key=? LIMIT 1`).get(sessionId, key);
  }

  async collect(owner: RemoteOwner, policy: RemoteFilePolicy, current: (sessionId: string) => boolean,
    accept: (sessionId: string, messageId: string, runId: string, filePath: string, snapshot: RemoteFileSnapshot, assert: () => void) => boolean | Promise<boolean>,
    reject?: (sessionId: string, messageId: string, runId: string, filePath: string, reason: string) => void | boolean,
    recordOutcome?: (outcome: { sessionId: string; messageId: string; runId: string; filePath: string; sizeBytes: string | null; state: DeliveryOutcomeState; reason: string; explicitDelivery?: true }) => void): Promise<void> {
    if (!policy.features.artifactPublish || !this.deps.recordArtifact) return;
    for (const [key, entry] of [...this.pending].slice(0, MAX_PENDING_RUNS)) {
      const { sessionId } = entry;
      const telemetry = captureRemoteFileTelemetry(owner, { local_session_id: sessionId, run_id: entry.runId, direction: Telemetry.Artifact, operation_kind: 'file_publication' });
      if (!entry.current() || !sameOwner(owner, entry.owner)) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: 'CONTEXT_CHANGED' }); this.finish(entry); continue;
      }
      // A stale collector must leave authorized run discovery for the new connection.
      if (!current(sessionId)) continue;
      const run = this.runFor(entry)!;
      if (!terminal.has(run.status) || !entry.baseline || Date.now() < entry.retryAt) continue;
      const finishedAt = Date.parse(run.finishedAt || '');
      const eligible = canCollect(run, entry);
      if (!eligible || !Number.isFinite(finishedAt) || Date.now() - finishedAt > (entry.checkpoint ? MAX_RECOVERY_AGE_MS : MAX_FINAL_AGE_MS)) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: !eligible ? 'RUN_NOT_SUCCEEDED' : 'FINISH_TIME_INVALID_OR_EXPIRED' });
        this.finish(entry); continue;
      }
      const messages = this.deliveryMessages(entry);
      if (entry.checkpoint && payloadHash(messages) !== entry.checkpoint.digest) { this.finish(entry); continue; }
      const final = this.finalReply(messages, entry.userStopped);
      // An oversized latest reply is not a truncated declaration or permission to replay an earlier reply.
      if (!final || final.content === null) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: !final ? 'FINAL_REPLY_MISSING' : 'FINAL_REPLY_TOO_LARGE', messageCount: messages.length });
        this.finish(entry); continue;
      }
      if (entry.waiting) {
        // Late indexing only needs a metadata lookup. Do not reopen files or rescan completed siblings.
        if (this.desktopAllowed(entry) && Date.now() - finishedAt <= MAX_FINAL_AGE_MS) {
          for (const [file, reason] of entry.waiting) {
            if (reject?.(sessionId, final.id, run.runId, file, reason) !== false) entry.waiting.delete(file);
          }
          if (entry.waiting.size) continue;
        }
        this.finish(entry);
        continue;
      }
      if (entry.evidence?.pending) continue;
      const observed = entry.evidence?.receipts() ?? entry.restored ?? [];
      const witnessed = new Map(observed.filter(item => item && typeof item.file === 'string').map(item => [item.file, item]));
      const produced = hasSuccessfulFileProducer(messages);
      let retry = false;
      const waiting = new Map<string, string>();
      const outputs = deliveredToolOutputs(messages, id => {
        const row = this.deps.store.db.prepare("SELECT content FROM cowork_messages WHERE id=? AND session_id=? AND length(content)<=65536")
          .get(id, sessionId) as { content: string } | undefined;
        return row?.content;
      });
      const explicitEnabled = isExplicitDeliveryEnabled();
      const ledgerReceipts = explicitEnabled && this.desktopAllowed(entry)
        ? this.ledger.listForRun(sessionId, run.runId, payloadHash(owner))
        : [];
      const ledgerByPath = new Map(ledgerReceipts.map(item => [normalizeDeliveryPathKey(item.filePath), item]));
      const declarations: ReturnType<typeof deliveredFileDeclarations> = [];
      const seenDeclarations = new Set<string>();
      const addDeclaration = (filePath: string, kind: typeof RemoteFileDeliveryKind[keyof typeof RemoteFileDeliveryKind]): void => {
        const pathKey = normalizeDeliveryPathKey(filePath);
        if (seenDeclarations.has(pathKey)) return;
        seenDeclarations.add(pathKey);
        declarations.push({ filePath, kind });
      };
      for (const receipt of ledgerReceipts) {
        if (receipt.sourceKind === DeliveryReceiptSource.DeliverTool) {
          addDeclaration(receipt.filePath, RemoteFileDeliveryKind.Link);
        }
      }
      const hasExplicitDelivery = declarations.length > 0;
      for (const item of deliveredFileDeclarations(final.content, entry.cwd, true)) {
        addDeclaration(item.filePath, entry.userStopped ? RemoteFileDeliveryKind.Link : item.kind);
      }
      const presented = this.presentDeclarations(messages, entry.cwd);
      for (const presentedPath of presented) {
        addDeclaration(presentedPath, RemoteFileDeliveryKind.Link);
      }
      // Explicit deliveries and present calls still select the files to publish.
      if (entry.userStopped && !presented.length && !hasExplicitDelivery) {
        const selection = declarations.length ? final : undefined;
        for (const file of this.stoppedWrites(messages, entry.cwd, selection)) addDeclaration(file, RemoteFileDeliveryKind.Link);
      }
      // A text-only final reply can accompany a native media card. When the reply selects files, honor that selection.
      if (!declarations.length) {
        for (const [filePath, output] of outputs) {
          if (output.generatedMedia) addDeclaration(filePath, RemoteFileDeliveryKind.Link);
        }
      }
      remoteFileDiagnostic('delivery_scan', { sessionId, runId: run.runId, messageId: final.id, messageCount: messages.length,
        declarationCount: declarations.length, produced: produced || outputs.size > 0 || ledgerReceipts.length > 0, toolOutputCount: outputs.size, ledgerCount: ledgerReceipts.length });
      let history: ReturnType<RemoteDeliveredFileSync['deliveryHistory']> | undefined;
      const messagesByRun = new Map<string, DeliveryMessage[]>();
      // Verify the written report first, irrespective of link order. Only its
      // explicitly declared, same-directory descendants are eligible as attachments.
      const selectionLimit = Math.min(20, policy.limits.maxTaskArtifactCount);
      const selected = declarations.slice(0, selectionLimit);
      for (const overflow of declarations.slice(selectionLimit)) {
        recordOutcome?.({
          sessionId, messageId: final.id, runId: run.runId, filePath: overflow.filePath, sizeBytes: null,
          state: DeliveryOutcomeState.Blocked, reason: 'ARTIFACT_COUNT_LIMIT',
        });
      }
      const writes = new Map(selected.map(({ filePath }) => [filePath, this.writtenEntry(messages, filePath, entry.cwd)]));
      const attachments = new Map<string, () => boolean>();
      const hasScript = hasSuccessfulFileProducer(messages.filter(row => row.type !== 'tool_use'
        || ['exec', 'bash', 'pwsh'].includes(String(row.metadata.toolName))));
      const selectionRank = (filePath: string): number => {
        if (ledgerByPath.get(normalizeDeliveryPathKey(filePath))?.sourceKind === DeliveryReceiptSource.DeliverTool) return 2;
        if (writes.get(filePath)) return 1;
        return 0;
      };
      selected.sort((a, b) => selectionRank(b.filePath) - selectionRank(a.filePath));
      for (const delivery of selected) {
        const explicitMedia = delivery.kind === RemoteFileDeliveryKind.Media;
        let filePath = delivery.filePath;
        const directoryLink = !explicitMedia && produced && policy.features.htmlPreviewBundle && newWebsiteDirectory(entry.baseline, filePath)
          && (await fs.promises.lstat(filePath).catch((): null => null))?.isDirectory();
        if (directoryLink) filePath = path.join(filePath, 'index.html');
        const context = { sessionId, runId: run.runId, messageId: final.id, fileKey: remoteFileDiagnosticKey(filePath), explicitMedia };
        const output = explicitMedia ? undefined : outputs.get(filePath);
        const ledgerReceipt = ledgerByPath.get(normalizeDeliveryPathKey(filePath));
        const isDeliverTool = ledgerReceipt?.sourceKind === DeliveryReceiptSource.DeliverTool;
        const ledgerEligible = Boolean(
          ledgerReceipt && ledgerReceipt.syncEligibility === DeliverySyncEligibility.Eligible
          && this.explicitPublishAllowed(entry),
        );
        const ledgerNeedsConfirm = Boolean(
          isDeliverTool && ledgerReceipt?.syncEligibility === DeliverySyncEligibility.NeedsConfirmation,
        );
        const unavailable = (reason: string, sizeBytes: string | null = null, explicitDelivery?: true): void => {
          if (!entry.current() || !current(sessionId) || !this.declarationCurrent(sessionId, run.runId, final)) return;
          if (reject?.(sessionId, final.id, run.runId, filePath, reason) === false) {
            recordOutcome?.({
              sessionId, messageId: final.id, runId: run.runId, filePath, sizeBytes,
              state: DeliveryOutcomeState.Blocked, reason,
              ...(explicitDelivery ? { explicitDelivery: true as const } : {}),
            });
            if (this.desktopAllowed(entry)) waiting.set(filePath, reason);
          }
        };
        if (ledgerNeedsConfirm && ledgerReceipt) {
          recordOutcome?.({
            sessionId, messageId: final.id, runId: run.runId, filePath,
            sizeBytes: String(ledgerReceipt.sizeBytes),
            state: DeliveryOutcomeState.NeedsConfirmation, reason: RemoteFileReason.Final,
            explicitDelivery: true,
          });
          remoteFileDiagnostic('delivery_skipped', { ...context, reason: 'DELIVER_NEEDS_CONFIRMATION' });
          continue;
        }
        const canResume = entry.previous.length > 0 && !explicitMedia && !isDeliverTool;
        const witness = witnessed.get(filePath);
        const validWitness = (): boolean => {
          const origin = this.desktopOrigin(entry);
          return !!witness && !!origin
            && receiptCurrent(this.deps.store, sessionId, run.runId, witness, origin)
            && !this.claimedByAnotherTask(sessionId, filePath);
        };
        // A stop can leave a partially written file even when an unrelated command succeeded.
        const verifiedWrite = writes.get(filePath);
        const producedFile = entry.userStopped ? !!verifiedWrite : produced;
        if (!explicitMedia && !producedFile && !output && !canResume && !witness && !ledgerEligible) {
          if (this.desktopAllowed(entry)) unavailable(RemoteFileReason.Final);
          remoteFileDiagnostic('delivery_skipped', { ...context, reason: 'SUCCESSFUL_PRODUCER_MISSING' });
          continue;
        }
        const continuedWebsite = !explicitMedia && policy.features.htmlPreviewBundle && /^index\.html?$/i.test(path.basename(filePath))
          && !newWebsiteDirectory(entry.baseline, path.dirname(filePath))
          && !path.basename(path.dirname(filePath)).startsWith('.') && entry.baseline.directories.some(dir => dir.path === path.dirname(path.dirname(filePath)));
        const parentCurrent = attachments.get(filePath);
        const proof = verifiedWrite ? PartialDeliveryProof.Written : output ? PartialDeliveryProof.Produced
          : parentCurrent ? PartialDeliveryProof.Attachment : undefined;
        const partial = proof && !entry.baseline.directories.some(dir => filePath.startsWith(dir.path + path.sep));
        // A nested file has no per-file baseline. Only an exact successful edit can
        // use its modification time instead of creation time in an inventoried root.
        const edit = !entry.userStopped && !explicitMedia && !verifiedWrite && !output && !ledgerReceipt
          && entry.baseline.directories.some(dir => filePath.startsWith(dir.path + path.sep) && path.dirname(filePath) !== dir.path)
          ? this.completedMutation(messages, filePath, entry.cwd, DeliveryTool.Edit) : undefined;
        let usedWitness = false;
        let usedLedger = false;
        let resumed: { digest: string; current: () => boolean } | undefined;
        const valid = (): boolean => entry.current() && current(sessionId)
          && (!resumed || resumed.current())
          && (!usedWitness || validWitness())
          && (!usedLedger || (this.explicitPublishAllowed(entry)
            && (ledgerReceipt?.sourceKind === DeliveryReceiptSource.HookEdit || !this.claimedByAnotherTask(sessionId, filePath))))
          && this.runFor(entry)?.finishedAt === run.finishedAt
          && this.declarationCurrent(sessionId, run.runId, final)
          && (!partial || !this.claimedByAnotherTask(sessionId, filePath))
          && (!parentCurrent || parentCurrent())
          && (!edit || (!this.claimedByAnotherTask(sessionId, filePath) && this.toolOutputCurrent(sessionId, edit.call, edit.result)))
          && (!verifiedWrite || this.toolOutputCurrent(sessionId, verifiedWrite.call, verifiedWrite.result))
          && (!output || this.toolOutputCurrent(sessionId, output.call, output.result, output.renderContent));
        const linkAttachments = (): void => {
          if (!verifiedWrite || !hasScript || !/\.md$/iu.test(filePath)) return;
          const folder = path.dirname(filePath);
          for (const link of deliveredFileDeclarations(verifiedWrite.content, folder, true)) {
            if (link.filePath.startsWith(folder + path.sep) && !writes.get(link.filePath)) attachments.set(link.filePath, valid);
          }
        };
        if (entry.captured.has(filePath)) { linkAttachments(); continue; }
        let snapshot: RemoteFileSnapshot | undefined;
        let retained = false;
        try {
          if (directoryLink) {
            const index = await fs.promises.lstat(filePath).catch((error: NodeJS.ErrnoException): null => {
              if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
              throw error;
            });
            if (!index?.isFile()) continue;
          }
          // This lease is captured before registering a new relation, so registration cannot grant access to another owner's file.
          const lease = this.deps.access(filePath);
          const assert = (): void => { if (!valid()) throw new Error(RemoteFileReason.Access); lease.assertAllowed(); };
          assert();
          let receipt: Awaited<ReturnType<typeof changedDeliveredFile>> = null;
          if (ledgerEligible && ledgerReceipt && isDeliverTool && /\.(zip|doc|ppt)$/iu.test(filePath)) {
            // For a verified delivery show only the policy rejection. Never enqueue or index the excluded bytes.
            const name = path.basename(filePath);
            if (name.startsWith('.') || name !== name.trim() || name.length > 128 || /[\\\p{Cc}\p{Cf}]/u.test(name)
              || ledgerReceipt.filePath !== filePath || ledgerReceipt.origin !== this.desktopOrigin(entry)) continue;
            usedLedger = true;
            let matched = false;
            await changedDeliveredFile(entry.baseline, filePath, finishedAt + 1, valid, false, undefined, 'written',
              PartialDeliveryProof.Written, (identity, size) => {
                matched = identity === ledgerReceipt.fileIdentity && size === ledgerReceipt.sizeBytes;
              });
            if (!matched) continue;
            const { fileIdentity, sizeBytes, sha256 } = ledgerReceipt;
            const digest = await verifyRemoteFileSnapshot({ path: filePath, identity: fileIdentity, cacheIdentity: fileIdentity,
              sizeBytes: String(sizeBytes), sha256 }, () => { assert(); return true; }).catch((): null => null);
            if (digest !== sha256 || ledgerReceipt.origin !== this.desktopOrigin(entry)
              || payloadHash(this.ledger.getByPath(sessionId, run.runId, payloadHash(owner), filePath)) !== payloadHash(ledgerReceipt)) continue;
            assert();
            recordOutcome?.({ sessionId, messageId: final.id, runId: run.runId, filePath, sizeBytes: String(sizeBytes),
              state: DeliveryOutcomeState.Blocked, reason: RemoteFileReason.Type, explicitDelivery: true });
            continue;
          }
          if (ledgerEligible && ledgerReceipt) {
            const ledgerProof = ledgerReceipt.sourceKind === DeliveryReceiptSource.HookCreate
              ? PartialDeliveryProof.Produced
              : PartialDeliveryProof.Written;
            const candidate = await changedDeliveredFile(
              entry.baseline, filePath, finishedAt + 1, valid, false, undefined, 'written', ledgerProof,
            );
            if (candidate) {
              const crossTaskBlocked = ledgerReceipt.sourceKind !== DeliveryReceiptSource.HookEdit
                && this.claimedByAnotherTask(sessionId, filePath);
              if (crossTaskBlocked) {
                if (isDeliverTool) { unavailable(RemoteFileReason.Final, candidate.sizeBytes, true); continue; }
              } else if (!matchesDeliveryIdentity(candidate.identity, ledgerReceipt.fileIdentity, isDeliverTool)) {
                if (isDeliverTool) { unavailable(RemoteFileReason.Source, candidate.sizeBytes, true); continue; }
              } else {
                usedLedger = true;
                receipt = candidate;
              }
            }
          }
          if (!receipt && (explicitMedia || producedFile || output)) {
            receipt = await changedDeliveredFile(entry.baseline, filePath, finishedAt + 1, valid, explicitMedia || continuedWebsite && !!verifiedWrite,
              reason => remoteFileDiagnostic('delivery_skipped', { ...context, reason }), output?.wroteFile || edit ? 'written' : 'created', proof);
          }
          if (!receipt && canResume) {
            history ??= this.deliveryHistory(sessionId, entry);
            for (const { delivery: previous, finishedAt: previousFinish } of history) {
              const version = previous.versions.get(filePath);
              if (version === null) break;
              // An interrupted reply cannot select an unpublished file from an older turn.
              if (entry.userStopped && (!version || version.origin)) continue;
              let previousMessages = messagesByRun.get(previous.runId);
              if (!version && !previousMessages) {
                previousMessages = this.messages(sessionId, previous.runId, true).filter(completedToolEvidence);
                messagesByRun.set(previous.runId, previousMessages);
              }
              const write = !version && previousMessages ? this.writtenEntry(previousMessages, filePath, previous.cwd) : undefined;
              if (version || write) {
                const authorized = (): boolean => previous.baseline.current() && !this.claimedByAnotherTask(sessionId, filePath)
                  && (!version?.origin || this.explicitPublishAllowed(entry)
                    && desktopRunOrigin(this.deps.store, owner, sessionId, previous.runId) === version.origin)
                  && (!write || this.toolOutputCurrent(sessionId, write.call, write.result));
                if (!authorized()) break;
                const candidate = await changedDeliveredFile(previous.baseline, filePath, previousFinish + 1, valid,
                  !!version, undefined, 'written', version ?? PartialDeliveryProof.Written);
                if (!candidate) break;
                const [root] = candidate.directories;
                if (!entry.baseline.roots?.some(dir => dir.path === root.path && dir.identity === root.identity)) break;
                resumed = { digest: version ? version.sha256 : write.digest, current: authorized };
                assert();
                receipt = candidate;
                break;
              }
              if (!/\.pptx?$/iu.test(filePath) || !previousMessages || !this.producerNamedDeck(previousMessages, filePath, previous.cwd)) continue;
              receipt = await changedDeliveredFile(previous.baseline, filePath, previousFinish + 1, valid, false, undefined, 'created');
              if (receipt) {
                const stat = await fs.promises.lstat(filePath);
                const [ancestor] = receipt.directories;
                const root = previous.baseline.directories.find(dir => dir.path === ancestor.path);
                if (stat.nlink !== 1 || !root?.scannedAt || stat.birthtimeMs < root.scannedAt
                  || path.dirname(filePath) === root.path && root.existingNames?.has(path.basename(filePath).normalize('NFC').toLowerCase())
                  || !entry.baseline.directories.some(dir => dir.path === root.path && dir.identity === root.identity)) receipt = null;
              }
              if (receipt) break;
            }
          }
          // Only a live desktop write can fill an incomplete directory inventory. Keep all
          // original root, ancestry, creation-time, access, policy and index checks.
          if (!receipt && witness && !proof && !explicitMedia && validWitness()
            && (entry.userStopped || !entry.baseline.directories.some(dir => filePath.startsWith(dir.path + path.sep)))) {
            usedWitness = true;
            receipt = await changedDeliveredFile(entry.baseline, filePath, finishedAt + 1, valid, false, undefined, 'created', PartialDeliveryProof.Produced);
            if (receipt && receipt.identity !== witness.identity) { unavailable(RemoteFileReason.Source); continue; }
          }
          if (!receipt) { unavailable(RemoteFileReason.Final); continue; }
          const name = path.basename(filePath);
          const negotiated = negotiatedArtifactRule(policy, name);
          const detectedType = negotiated?.previewKind ?? getLibraryArtifactTypeForExtension(path.extname(filePath));
          const policyReason = remoteFileRule(policy, name, receipt.sizeBytes, true);
          if (!detectedType || policyReason) {
            unavailable(policyReason || RemoteFileReason.Type, receipt.sizeBytes, isDeliverTool || undefined);
            remoteFileDiagnostic('delivery_skipped', { ...context, reason: policyReason || 'ARTIFACT_TYPE_UNKNOWN' }); continue;
          }
          snapshot = await captureRemoteFileSnapshot(filePath, this.deps.cacheRoot, owner, Number(receipt.sizeBytes), assert, previewRequiresUtf8(negotiated?.previewKind, name));
          assert();
          if (snapshot.identity !== receipt.identity) throw new Error(RemoteFileReason.Source);
          if (resumed && snapshot.sha256 !== resumed.digest) { unavailable(RemoteFileReason.Source); continue; }
          if (usedLedger && (!ledgerReceipt || snapshot.sha256 !== ledgerReceipt.sha256)) {
            unavailable(RemoteFileReason.Source, snapshot.sizeBytes, isDeliverTool || undefined); continue;
          }
          if (usedWitness && (!witness?.sha256 || snapshot.sha256 !== witness.sha256)) {
            unavailable(RemoteFileReason.Source); continue;
          }
          // A verified edit receipt covers the final bytes even if write produced an earlier draft.
          const sealedEdit = usedLedger && ledgerReceipt?.sourceKind === DeliveryReceiptSource.HookEdit;
          if (!sealedEdit && verifiedWrite && (entry.userStopped || partial || continuedWebsite) && snapshot.sha256 !== verifiedWrite.digest) {
            unavailable(RemoteFileReason.Source);
            remoteFileDiagnostic('delivery_skipped', { ...context, reason: 'WRITE_CONTENT_CHANGED' }); continue;
          }
          const validateIndexed = (file: LibraryIndexedFile): void => {
            assert();
            const stat = fs.lstatSync(filePath);
            for (const directory of receipt.directories) {
              const rootStat = fs.lstatSync(directory.path);
              if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || `${rootStat.dev}:${rootStat.ino}` !== directory.identity)
                throw new Error(RemoteFileReason.Source);
            }
            if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(filePath) !== filePath
              || `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` !== receipt.identity
              || file.filePath !== filePath || file.fileIdentity !== `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`
              || file.sizeBytes !== stat.size || file.fileMtimeMs !== Math.trunc(stat.mtimeMs)) throw new Error(RemoteFileReason.Source);
          };
          const recorded = await this.deps.recordArtifact({ sessionId, messageId: final.id, filePath, detectedType,
            relationKind: explicitMedia || usedWitness ? LibraryRelationKind.Referenced : LibraryRelationKind.Modified, relatedAt: finishedAt, origin: LibraryOrigin.Conversation }, owner, assert, validateIndexed);
          assert();
          if (!recorded || !await accept(sessionId, final.id, run.runId, filePath, snapshot, assert)) throw new Error(RemoteFileReason.Source);
          retained = true;
          entry.captured.set(filePath, { identity: snapshot.identity, sha256: snapshot.sha256 });
          if (verifiedWrite?.digest === snapshot.sha256) linkAttachments();
          remoteFileDiagnostic('delivery_enqueued', { ...context, sizeBytes: snapshot.sizeBytes });
          telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Succeeded });
        } catch (error) {
          if (error instanceof Error && error.message === 'FILE_CONTENT_INVALID') {
            unavailable(error.message);
            remoteFileDiagnostic('delivery_skipped', { ...context, reason: error.message }); continue;
          }
          retry = true; remoteFileDiagnostic('delivery_retry', { ...context, reason: remoteFileTelemetryReason(error) }); telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) }); /* Retry privately; never reject the local task or alter ordinary file references. */ }
        finally { if (snapshot && !retained) await fs.promises.rm(snapshot.path, { force: true }).catch((): void => undefined); }
      }
      if (this.pending.get(key) !== entry) continue;
      if (!current(sessionId)) continue;
      remoteFileDiagnostic('delivery_scan_finished', { sessionId, runId: run.runId, capturedCount: entry.captured.size, retry });
      if (retry && entry.current()) entry.retryAt = Date.now() + 60_000;
      else if (waiting.size && entry.checkpoint) entry.waiting = waiting;
      else this.finish(entry);
    }
  }
}
