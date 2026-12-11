import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { hasSuccessfulFileProducer } from '../../shared/artifactPreview/declaredFiles';
import { getLibraryArtifactTypeForExtension, LibraryOrigin, LibraryRelationKind } from '../../shared/library/constants';
import type { LibraryArtifactCandidate } from '../../shared/library/types';
import type { RemoteOwner } from '../../shared/remote/constants';
import { negotiatedArtifactRule, previewRequiresUtf8, type RemoteFilePolicy, RemoteFileReason, remoteFileRule } from '../../shared/remote/files';
import type { LibraryIndexedFile } from '../library/libraryLocalStore';
import { sameOwner } from './canonical';
import { captureDeliveryBaseline, changedDeliveredFile, deliveredFileDeclarations, type DeliveryBaseline, newWebsiteDirectory, RemoteFileDeliveryKind } from './remoteDeliveredFiles';
import { deliveredToolOutputs, type DeliveryMessage } from './remoteDeliveredToolOutputs';
import { remoteFileDiagnostic, remoteFileDiagnosticKey } from './remoteFileDiagnostics';
import { captureRemoteFileSnapshot, type RemoteFileSnapshot } from './remoteFileSnapshots';
import type { RemoteStore } from './remoteStore';

export interface DeliveredFileDependencies {
  store: RemoteStore;
  cacheRoot: string;
  access(filePath: string): { assertAllowed(): void };
  recordArtifact?(candidate: LibraryArtifactCandidate, owner: RemoteOwner, assertCurrent: () => void,
    validateIndexed: (file: LibraryIndexedFile) => void): Promise<boolean>;
}
import { captureRemoteFileTelemetry, RemoteFileTelemetry as Telemetry,remoteFileTelemetryReason } from './remoteFileTelemetry';

interface PreparedDelivery {
  runId: string;
  ordinal: string;
  cwd?: string;
  owner: RemoteOwner;
  baseline: DeliveryBaseline;
}

interface PendingRun {
  previous: PreparedDelivery[];
  owner: RemoteOwner;
  runId: string;
  cwd?: string;
  baseline?: DeliveryBaseline;
  current(): boolean;
  retryAt: number;
  captured: Set<string>;
}
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const MAX_DECK_HISTORY = 8;
const MAX_PENDING_RUNS = 32;
const MAX_FINAL_AGE_MS = 10 * 60_000;

/** Metadata observation never uploads a directory: explicit live deliveries retain owner, run and immutable-file evidence. */
export class RemoteDeliveredFileSync {
  private readonly pending = new Map<string, PendingRun>();
  private readonly latest = new Map<string, PreparedDelivery[]>();
  constructor(private readonly deps: DeliveredFileDependencies) {}
  clear(): void {
    for (const [sessionId, entry] of this.pending) remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: 'CONNECTION_RESET' });
    this.pending.clear();
    this.latest.clear();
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
    if (this.pending.get(sessionId)?.runId === run.runId) return;
    if (this.pending.size >= MAX_PENDING_RUNS) {
      const evicted = this.pending.keys().next().value!;
      remoteFileDiagnostic('delivery_discarded', { sessionId: evicted, runId: this.pending.get(evicted)?.runId, reason: 'PENDING_RUN_LIMIT' });
      this.pending.delete(evicted);
    }
    const history = this.latest.get(sessionId) ?? [];
    const latest = history[0];
    this.latest.delete(sessionId);
    const entry: PendingRun = {
      previous: latest && sameOwner(owner, latest.owner) && latest.baseline.current()
        && /^\d{1,30}$/u.test(latest.ordinal) && String(BigInt(latest.ordinal) + 1n) === ordinal ? history : [],
      owner, runId: run.runId, retryAt: 0, captured: new Set(),
      // The first requested root is the session cwd, even if only the Desktop scan succeeds.
      cwd: roots[0] && path.isAbsolute(roots[0]) ? path.resolve(roots[0]) : undefined,
      current: () => this.pending.get(sessionId) === entry && validEpoch() && sameOwner(owner, this.deps.store.owner(sessionId))
        && this.deps.store.run(sessionId)?.runId === run.runId
        && this.deps.store.get<string>(`fileRunOrdinal:${sessionId}`) === ordinal,
    };
    this.pending.set(sessionId, entry);
    remoteFileDiagnostic('prepare_started', { sessionId, runId: run.runId, rootCount: Math.min(roots.length, 2), asynchronous: observedBefore !== undefined });
    try {
      const baseline = await captureDeliveryBaseline(roots.slice(0, 2), entry.current, observedBefore,
        reason => remoteFileDiagnostic('baseline_rejected', { sessionId, runId: run.runId, reason }));
      remoteFileDiagnostic('baseline_finished', { sessionId, runId: run.runId, directoryCount: baseline.directories.length, current: entry.current() });
      if (!entry.current() || terminal.has(this.deps.store.run(sessionId)!.status) || !baseline.directories.length) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: run.runId, reason: !entry.current() ? 'CONTEXT_CHANGED' : !baseline.directories.length ? 'BASELINE_EMPTY' : 'RUN_FINISHED_DURING_PREPARATION' });
        if (this.pending.get(sessionId) === entry) this.pending.delete(sessionId);
        return;
      }
      entry.baseline = baseline;
      // Keep metadata only. The next reply selects the path before any file bytes are read.
      if (this.latest.size >= MAX_PENDING_RUNS) this.latest.delete(this.latest.keys().next().value!);
      this.latest.set(sessionId, [{ runId: run.runId, ordinal, cwd: entry.cwd, owner, baseline: { directories: baseline.directories, current: validEpoch } }, ...entry.previous.slice(0, MAX_DECK_HISTORY - 1)]);
      telemetry.emit(Telemetry.Stage, { stage: Telemetry.Discovery, outcome: Telemetry.Succeeded, run_id: run.runId });
    } catch (error) { if (this.pending.get(sessionId) === entry) this.pending.delete(sessionId);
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

  private deckHistory(sessionId: string, entry: PendingRun): Array<{ delivery: PreparedDelivery; finishedAt: number }> {
    const history: Array<{ delivery: PreparedDelivery; finishedAt: number }> = [];
    for (const delivery of entry.previous) {
      if (!delivery.baseline.current() || delivery.cwd !== entry.cwd) break;
      try {
        const run = this.deps.store.get<{ runId: string; status: string; finishedAt: string }>(`runHistory:${sessionId}:${delivery.runId}`);
        if (run?.runId !== delivery.runId || !terminal.has(run.status)) break;
        const finishedAt = Date.parse(run.finishedAt);
        if (!Number.isFinite(finishedAt)) break;
        // The adjacent turn can hand off a deck. Only interrupted chains extend this window.
        if (run.status === 'succeeded' && history.length) break;
        history.push({ delivery, finishedAt });
        if (run.status === 'succeeded') break;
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

  private writtenEntryDigest(messages: DeliveryMessage[], filePath: string): string | undefined {
    const call = messages.find(message => {
      if (message.type !== 'tool_use' || message.metadata.toolName !== 'write') return false;
      const input = message.metadata.toolInput as { file_path?: unknown; content?: unknown } | undefined;
      return input?.file_path === filePath && typeof input.content === 'string';
    });
    if (!call || typeof call.metadata.toolUseId !== 'string' || !messages.some(message =>
      message.type === 'tool_result' && message.metadata.toolUseId === call.metadata.toolUseId &&
      message.metadata.isFinal === true && message.metadata.isError !== true && message.metadata.isStreaming !== true)) return;
    return createHash('sha256').update((call.metadata.toolInput as { content: string }).content).digest('hex');
  }

  async collect(owner: RemoteOwner, policy: RemoteFilePolicy, current: (sessionId: string) => boolean,
    accept: (sessionId: string, messageId: string, runId: string, filePath: string, snapshot: RemoteFileSnapshot, assert: () => void) => boolean | Promise<boolean>): Promise<void> {
    if (!policy.features.artifactPublish || !this.deps.recordArtifact) return;
    for (const [sessionId, entry] of [...this.pending].slice(0, MAX_PENDING_RUNS)) {
      const telemetry = captureRemoteFileTelemetry(owner, { local_session_id: sessionId, run_id: entry.runId, direction: Telemetry.Artifact, operation_kind: 'file_publication' });
      if (!entry.current() || !sameOwner(owner, entry.owner)) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: 'CONTEXT_CHANGED' }); this.pending.delete(sessionId); continue;
      }
      // A stale collector must leave authorized run discovery for the new connection.
      if (!current(sessionId)) continue;
      const run = this.deps.store.run(sessionId)!;
      if (!terminal.has(run.status) || !entry.baseline || Date.now() < entry.retryAt) continue;
      const finishedAt = Date.parse(run.finishedAt || '');
      if (run.status !== 'succeeded' || !Number.isFinite(finishedAt) || Date.now() - finishedAt > MAX_FINAL_AGE_MS) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: run.status !== 'succeeded' ? 'RUN_NOT_SUCCEEDED' : 'FINISH_TIME_INVALID_OR_EXPIRED' });
        this.pending.delete(sessionId); continue;
      }
      const messages = this.messages(sessionId, run.runId);
      const final = messages.find(message => message.type === 'assistant' && message.metadata.isThinking !== true
        && message.metadata.isStreaming !== true);
      // An oversized latest reply is not a truncated declaration or permission to replay an earlier reply.
      if (!final || final.content === null) {
        remoteFileDiagnostic('delivery_discarded', { sessionId, runId: entry.runId, reason: !final ? 'FINAL_REPLY_MISSING' : 'FINAL_REPLY_TOO_LARGE', messageCount: messages.length });
        this.pending.delete(sessionId); continue;
      }
      const produced = hasSuccessfulFileProducer(messages);
      let retry = false;
      const outputs = deliveredToolOutputs(messages, id => {
        const row = this.deps.store.db.prepare("SELECT content FROM cowork_messages WHERE id=? AND session_id=? AND length(content)<=65536")
          .get(id, sessionId) as { content: string } | undefined;
        return row?.content;
      });
      const declarations = deliveredFileDeclarations(final.content, entry.cwd, true);
      // A text-only final reply can accompany a native media card. When the reply selects files, honor that selection.
      if (!declarations.length) {
        for (const [filePath, output] of outputs) {
          if (output.generatedMedia) declarations.push({ filePath, kind: RemoteFileDeliveryKind.Link });
        }
      }
      remoteFileDiagnostic('delivery_scan', { sessionId, runId: run.runId, messageId: final.id, messageCount: messages.length,
        declarationCount: declarations.length, produced: produced || outputs.size > 0, toolOutputCount: outputs.size });
      let history: ReturnType<RemoteDeliveredFileSync['deckHistory']> | undefined;
      const messagesByRun = new Map<string, DeliveryMessage[]>();
      for (const delivery of declarations.slice(0, Math.min(20, policy.limits.maxTaskArtifactCount))) {
        const explicitMedia = delivery.kind === RemoteFileDeliveryKind.Media;
        let filePath = delivery.filePath;
        const directoryLink = !explicitMedia && produced && policy.features.htmlPreviewBundle && newWebsiteDirectory(entry.baseline, filePath)
          && (await fs.promises.lstat(filePath).catch((): null => null))?.isDirectory();
        if (directoryLink) filePath = path.join(filePath, 'index.html');
        const context = { sessionId, runId: run.runId, messageId: final.id, fileKey: remoteFileDiagnosticKey(filePath), explicitMedia };
        const output = explicitMedia ? undefined : outputs.get(filePath);
        const previousDeck = entry.previous.length > 0 && !explicitMedia && /\.pptx?$/iu.test(filePath);
        if (!explicitMedia && !produced && !output && !previousDeck) { remoteFileDiagnostic('delivery_skipped', { ...context, reason: 'SUCCESSFUL_PRODUCER_MISSING' }); continue; }
        if (entry.captured.has(filePath)) continue;
        // A continuation can rewrite an index in an existing project. Bind its final link to
        // the exact successful write in this run and verify the sealed bytes before indexing.
        const verifiedWrite = !explicitMedia && policy.features.htmlPreviewBundle && /^index\.html?$/i.test(path.basename(filePath))
          && !newWebsiteDirectory(entry.baseline, path.dirname(filePath))
          && !path.basename(path.dirname(filePath)).startsWith('.') && entry.baseline.directories.some(dir => dir.path === path.dirname(path.dirname(filePath)))
          ? this.writtenEntryDigest(messages, filePath) : undefined;
        const valid = (): boolean => entry.current() && current(sessionId)
          && this.deps.store.run(sessionId)?.finishedAt === run.finishedAt
          && this.declarationCurrent(sessionId, run.runId, final)
          && (!output || this.toolOutputCurrent(sessionId, output.call, output.result, output.renderContent));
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
          let receipt = (explicitMedia || produced || output) ? await changedDeliveredFile(entry.baseline, filePath, finishedAt + 1, valid, explicitMedia || Boolean(verifiedWrite),
            reason => remoteFileDiagnostic('delivery_skipped', { ...context, reason }), output?.wroteFile ? 'written' : 'created') : null;
          if (!receipt && previousDeck) {
            history ??= this.deckHistory(sessionId, entry);
            for (const { delivery: previous, finishedAt: previousFinish } of history) {
              let previousMessages = messagesByRun.get(previous.runId);
              if (!previousMessages) {
                previousMessages = this.messages(sessionId, previous.runId, true);
                messagesByRun.set(previous.runId, previousMessages);
              }
              if (!this.producerNamedDeck(previousMessages, filePath, previous.cwd)) continue;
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
          if (!receipt) continue;
          if (verifiedWrite && (await fs.promises.lstat(filePath)).nlink !== 1) continue;
          const name = path.basename(filePath);
          const negotiated = negotiatedArtifactRule(policy, name);
          const detectedType = negotiated?.previewKind ?? getLibraryArtifactTypeForExtension(path.extname(filePath));
          const policyReason = remoteFileRule(policy, name, receipt.sizeBytes, true);
          if (!detectedType || policyReason) { remoteFileDiagnostic('delivery_skipped', { ...context, reason: policyReason || 'ARTIFACT_TYPE_UNKNOWN' }); continue; }
          snapshot = await captureRemoteFileSnapshot(filePath, this.deps.cacheRoot, owner, Number(receipt.sizeBytes), assert, previewRequiresUtf8(negotiated?.previewKind, name));
          assert();
          if (snapshot.identity !== receipt.identity) throw new Error(RemoteFileReason.Source);
          if (verifiedWrite && snapshot.sha256 !== verifiedWrite) {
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
            relationKind: explicitMedia ? LibraryRelationKind.Referenced : LibraryRelationKind.Modified, relatedAt: finishedAt, origin: LibraryOrigin.Conversation }, owner, assert, validateIndexed);
          assert();
          if (!recorded || !await accept(sessionId, final.id, run.runId, filePath, snapshot, assert)) throw new Error(RemoteFileReason.Source);
          retained = true;
          entry.captured.add(filePath);
          remoteFileDiagnostic('delivery_enqueued', { ...context, sizeBytes: snapshot.sizeBytes });
          telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Succeeded });
        } catch (error) {
          if (error instanceof Error && error.message === 'FILE_CONTENT_INVALID') {
            remoteFileDiagnostic('delivery_skipped', { ...context, reason: error.message }); continue;
          }
          retry = true; remoteFileDiagnostic('delivery_retry', { ...context, reason: remoteFileTelemetryReason(error) }); telemetry.emit(Telemetry.Stage, { stage: Telemetry.Snapshot, outcome: Telemetry.Deferred, reason: remoteFileTelemetryReason(error) }); /* Retry privately; never reject the local task or alter ordinary file references. */ }
        finally { if (snapshot && !retained) await fs.promises.rm(snapshot.path, { force: true }).catch((): void => undefined); }
      }
      if (this.pending.get(sessionId) !== entry) continue;
      if (!current(sessionId)) continue;
      remoteFileDiagnostic('delivery_scan_finished', { sessionId, runId: run.runId, capturedCount: entry.captured.size, retry });
      if (retry && entry.current()) entry.retryAt = Date.now() + 60_000;
      else this.pending.delete(sessionId);
    }
  }
}
