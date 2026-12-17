import fs from 'fs';
import path from 'path';

import type { RemoteOwner } from '../../shared/remote/constants';
import { REMOTE_ARTIFACT_MAX_BYTES } from '../../shared/remote/files';
import { payloadHash } from './canonical';
import { isCloudSyncExcludedSession } from './remoteCloudSyncPolicy';
import { remoteFileDiagnostic, remoteFileDiagnosticKey } from './remoteFileDiagnostics';
import { verifyRemoteFileSnapshot } from './remoteFileSnapshots';
import { LocalDispatchOrigin, type RemoteStore } from './remoteStore';
import { activeRemoteSyncTargetContext } from './remoteSyncTargetStore';

export const DesktopDeliveryTool = { Call: 'tool_use', Result: 'tool_result', Bash: 'bash', Pwsh: 'pwsh', Exec: 'exec' } as const;
const Tool = DesktopDeliveryTool;
const shells = new Set<string>([Tool.Bash, Tool.Pwsh, Tool.Exec]);
const maximum = 20;
const supported = /\.(?:pptx|docx|xlsx|pdf|png|jpe?g|webp|mp4|mov|webm|srt|vtt|md|txt|csv)$/iu;
export const DesktopDeliveryRollout = { Off: 'off', Observe: 'observe' } as const;
export const MOBILE_DELIVERY_EVIDENCE_ENV = 'LOBSTERAI_MOBILE_DELIVERY_EVIDENCE' as const;
export const EXPLICIT_DELIVERY_ENV = 'LOBSTERAI_EXPLICIT_DELIVERY' as const;
export type LiveDeliveryOrigin = typeof LocalDispatchOrigin.Local | typeof LocalDispatchOrigin.Mobile;
type Metadata = Record<string, unknown>;
// Match CoworkStore's persisted metadata when the runtime omits optional fields such as seq.
const storedMetadataHash = (metadata: Metadata): string => payloadHash(JSON.parse(JSON.stringify(metadata)));
type Observer = (sessionId: string, runId: string, id: string, type: string, metadata: Metadata) => Promise<void> | undefined;
const observers = new WeakMap<RemoteStore, Observer>();

export function bindDesktopToolObserver(store: RemoteStore, observer: Observer): void {
  observers.set(store, observer);
}

/** Live commits only. A transcript import or a recovered command cannot issue a new receipt. */
export async function observeDesktopTool(store: RemoteStore, sessionId: string, runId: string, id: string, type: string, metadata: Metadata): Promise<void> {
  try { await observers.get(store)?.(sessionId, runId, id, type, metadata); }
  catch { remoteFileDiagnostic('desktop_probe_failed', { sessionId, runId }); }
}

export function isExplicitDeliveryEnabled(): boolean {
  return process.env[EXPLICIT_DELIVERY_ENV] !== DesktopDeliveryRollout.Off;
}

/** Returns the committed origin (`local` or `mobile`) when live observation is permitted for this run. */
export function desktopRunOrigin(store: RemoteStore, owner: RemoteOwner, sessionId: string, runId: string): LiveDeliveryOrigin | null {
  if (process.env.LOBSTERAI_DESKTOP_DELIVERY === DesktopDeliveryRollout.Off) return null;
  const target = activeRemoteSyncTargetContext(store, owner);
  if (isCloudSyncExcludedSession(store.db, sessionId)
    || (target && store.get('syncRunTarget:' + runId) !== target.targetId)) return null;
  const row = store.db.prepare('SELECT origin FROM local_execution_origin WHERE session_id=? AND run_id=? AND origin IN (?,?) AND owner_hash=?')
    .get(sessionId, runId, LocalDispatchOrigin.Local, LocalDispatchOrigin.Mobile, payloadHash(owner)) as { origin: LiveDeliveryOrigin } | undefined;
  if (!row) return null;
  if (row.origin === LocalDispatchOrigin.Mobile && process.env[MOBILE_DELIVERY_EVIDENCE_ENV] === DesktopDeliveryRollout.Off) return null;
  return row.origin;
}

/** Allows live observation only for committed local or mobile runs of the active owner and sync target. */
export function desktopRun(store: RemoteStore, owner: RemoteOwner, sessionId: string, runId: string): boolean {
  return desktopRunOrigin(store, owner, sessionId, runId) !== null;
}

interface Target { file: string; expected?: string }
interface Probe { id: string; metadata: string; candidates: Promise<Target[]>; finished: boolean }
export interface DesktopReceipt {
  file: string; identity: string; sha256: string;
  call: string; result: string; callHash: string; resultHash: string;
}

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '', quote: '"' | '\'' | '' = '';
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = '';
      current += ch;
      continue;
    }
    if (ch === '"' || ch === '\'') { quote = ch; current += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|') {
      segments.push(current); current = '';
      if (ch === '|' && command[i + 1] === '|') i++;
      continue;
    }
    if (ch === '&' && command[i + 1] === '&') { segments.push(current); current = ''; i++; continue; }
    current += ch;
  }
  if (current) segments.push(current);
  return segments;
}

// A literal output argument only selects a path to observe. Never evaluate shell text or trust stdout.
export function desktopOutputTargets(command: string, cwd: string, roots: string[]): Target[] {
  if (!command || command.length > 32768 || command.includes('\0')) return [];
  const targets = new Map<string, Target>();
  for (const segment of splitShellSegments(command).slice(0, 32)) {
    const argv = Array.from(segment.matchAll(/"([^"\n]*)"|'([^'\n]*)'|[^\s"']+/gu), m => m[1] ?? m[2] ?? m[0]);
    if (argv[0] === '&') argv.shift();
    const program = path.basename(argv[0] || '');
    const ppt = /^node(?:\.exe)?$/iu.test(program) && /(?:^|[\\/])pptx[\\/]dist[\\/]presentation\.cjs$/iu.test(argv[1] ?? '')
      && argv[2] === 'deliver';
    const script = /^(?:node|python(?:3(?:\.\d+)?)?|py|ffmpeg)(?:\.exe)?$/iu.test(program);
    if (!ppt && !script) continue;
    const add = (literal: string | undefined, expected?: string) => {
      if (!literal || !supported.test(literal) || /[$%*?<>|@\x60\r]/u.test(literal) || targets.size >= maximum) return;
      const file = path.resolve(cwd, literal);
      if (!roots.some(root => {
        const relative = path.relative(root, file);
        return relative && !path.isAbsolute(relative) && relative.split(path.sep).every(part => !part.startsWith('.'));
      })) return;
      targets.set(file, { file, expected });
    };
    if (ppt) {
      const index = argv.indexOf('--sha256');
      if (index >= 5 && /^[a-f0-9]{64}$/iu.test(argv[index + 1] || '')) add(argv[4], argv[index + 1].toLowerCase());
      else if (index < 0 && argv.includes('--fresh')) add(argv[4]);
    } else if (/^ffmpeg/i.test(program)) add(argv.at(-1));
    else if (/\.(?:py|m?js|cjs)$/iu.test(argv[1] ?? '')) {
      for (const [index, arg] of argv.entries()) {
        if (/^(?:-o|--output|--out|--output-file)$/u.test(arg)) add(argv[index + 1]);
        else if (/^--(?:output|out|output-file)=/u.test(arg)) add(arg.slice(arg.indexOf('=') + 1) || argv[index + 1]);
      }
    }
  }
  return [...targets.values()];
}

export class DesktopDeliveryEvidence {
  private readonly calls = new Map<string, Probe>();
  private remaining = maximum;
  private readonly waiting = new Set<Promise<void>>();
  private readonly records = new Map<string, DesktopReceipt>();
  constructor(private readonly roots: string[], private readonly current: () => boolean,
    private readonly access: (file: string) => { assertAllowed(): void }, private readonly changed: () => void,
    private readonly origin?: LiveDeliveryOrigin) {}

  observe(id: string, type: string, metadata: Metadata): Promise<void> | undefined {
    const token = metadata.toolUseId;
    if (typeof token !== 'string' || !token || !this.current()) return;
    if (type === Tool.Call && shells.has(String(metadata.toolName)) && this.calls.size < 64 && !this.calls.has(token)) {
      const input = metadata.toolInput as { command?: unknown; workdir?: unknown } | undefined;
      if (!input || typeof input.command !== 'string' || !this.roots[0]) return;
      const cwd = typeof input.workdir === 'string' ? path.resolve(this.roots[0], input.workdir) : this.roots[0];
      const selected = desktopOutputTargets(input.command, cwd, this.roots).slice(0, this.remaining);
      if (!selected.length) return;
      this.remaining -= selected.length;
      const candidates = Promise.all(selected.map(async target => {
        try {
          // The library lease requires an existing file. Take it after creation, before reading any bytes.
          await fs.promises.lstat(target.file);
        } catch (error) {
          // If tool/result has already arrived, the preflight cannot prove prior absence.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !this.calls.get(token)?.finished) return target;
        }
        return null;
      })).then(values => values.filter((item): item is Target => !!item));
      this.calls.set(token, { id, metadata: storedMetadataHash(metadata), candidates, finished: false });
      return candidates.then((): void => undefined);
    }
    const call = this.calls.get(token);
    if (type !== Tool.Result || !call || call.finished || metadata.isFinal !== true) return;
    call.finished = true;
    if (metadata.isError || metadata.isStreaming || (metadata.toolResultDetails as { exitCode?: unknown })?.exitCode !== 0) return;
    const task = this.finish(call, id, storedMetadataHash(metadata)).finally(() => {
      this.waiting.delete(task);
      if (!this.pending) this.changed();
    });
    this.waiting.add(task);
    return task;
  }

  private async finish(call: Probe, result: string, resultHash: string): Promise<void> {
    for (const target of await call.candidates) {
      if (!this.current() || this.records.size >= maximum) return;
      const file = target.file;
      try {
        const lease = this.access(file);
        lease.assertAllowed();
        const stat = await fs.promises.lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > REMOTE_ARTIFACT_MAX_BYTES
          || await fs.promises.realpath(file) !== file) continue;
        const identity = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
        const sha256 = await verifyRemoteFileSnapshot({ path: file, sizeBytes: String(stat.size), identity, cacheIdentity: identity },
          () => { lease.assertAllowed(); return this.current(); });
        if (!this.current() || target.expected && sha256 !== target.expected) continue;
        this.records.set(file, { file, identity, sha256, call: call.id, callHash: call.metadata, result, resultHash });
        remoteFileDiagnostic('desktop_write_observed', { fileKey: remoteFileDiagnosticKey(file), ...(this.origin ? { origin: this.origin } : {}) });
      } catch { remoteFileDiagnostic('desktop_write_unverified', { fileKey: remoteFileDiagnosticKey(file), ...(this.origin ? { origin: this.origin } : {}) }); }
    }
  }
  receipts(): DesktopReceipt[] { return [...this.records.values()]; }
  get pending(): boolean { return this.waiting.size !== 0; }
}

export function receiptCurrent(store: RemoteStore, sessionId: string, runId: string, receipt: DesktopReceipt, origin?: LiveDeliveryOrigin): boolean {
  if (process.env.LOBSTERAI_DESKTOP_DELIVERY === DesktopDeliveryRollout.Observe || !receipt.call || !receipt.result
    || typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.sha256)) return false;
  const resolvedOrigin = origin ?? (store.db.prepare('SELECT origin FROM local_execution_origin WHERE session_id=? AND run_id=?')
    .get(sessionId, runId) as { origin?: string } | undefined)?.origin;
  if (resolvedOrigin === LocalDispatchOrigin.Mobile && process.env[MOBILE_DELIVERY_EVIDENCE_ENV] === DesktopDeliveryRollout.Observe) return false;
  const rows = store.db.prepare('SELECT id,type,metadata FROM cowork_messages WHERE session_id=? AND id IN (?,?) AND length(metadata)<=65536')
    .all(sessionId, receipt.call, receipt.result) as Array<{ id: string; type: string; metadata: string }>;
  return rows.length === 2 && rows.every(row => {
    let data: Metadata;
    try { data = JSON.parse(row.metadata); } catch { return false; }
    if (!data || typeof data !== 'object') return false;
    const call = row.id === receipt.call;
    return data.remoteRunId === runId && row.type === (call ? Tool.Call : Tool.Result)
      && payloadHash(data) === (call ? receipt.callHash : receipt.resultHash);
  });
}
