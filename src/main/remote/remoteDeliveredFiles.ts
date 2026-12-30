import { declaredArtifactFiles, type RemoteFileDelivery } from '../../shared/artifactPreview/declaredFiles';
export { RemoteFileDeliveryKind } from '../../shared/artifactPreview/declaredFiles';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { fileURLToPath } from 'url';

import { isRemotePreviewCandidate, REMOTE_ARTIFACT_MAX_BYTES } from '../../shared/remote/files';
import { type DeliveryRejectionDiagnostic, reportDeliveryRejection } from './remoteFileDiagnostics';

const MAX_DIRECTORY_ENTRIES = 256;
const BASELINE_BATCH_SIZE = 16;
const MAX_ROOTS = 2;
const MAX_DELIVERY_DEPTH = 32;
export const REMOTE_DELIVERY_BASELINE_BUDGET_MS = 1000;
export const FILE_DELIVERY_PREFIX = 'fileDelivery:';
const fileIdentity = (stat: fs.Stats): string => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
const directoryIdentity = (stat: fs.Stats): string => `${stat.dev}:${stat.ino}`;
const permitted = (current: () => boolean): boolean => {
  try { return current(); } catch { return false; }
};

interface DeliveryDirectory {
  path: string;
  identity: string;
  scannedAt?: number;
  existingNames?: ReadonlySet<string>;
  files: Readonly<Record<string, string | null>>;
}

export interface DeliveryRoot {
  path: string;
  identity: string;
  scannedAt: number;
}

export interface DeliveryBaseline {
  readonly directories: readonly DeliveryDirectory[];
  /** Identity only. An incomplete inventory never proves that any name was absent. */
  readonly roots?: readonly DeliveryRoot[];
  /** Captures the original account epoch and run, including across A -> B -> A switches. */
  readonly current: () => boolean;
}

export const PartialDeliveryProof = { Written: 'written', Produced: 'produced', Attachment: 'attachment' } as const;
type PartialDeliveryProof = typeof PartialDeliveryProof[keyof typeof PartialDeliveryProof];

/** Only complete, stable directory scans may establish that an output did not exist. */
export async function captureDeliveryBaseline(roots: string[], current: () => boolean, observedBefore?: number, diagnostic?: DeliveryRejectionDiagnostic, budgetMs = REMOTE_DELIVERY_BASELINE_BUDGET_MS): Promise<DeliveryBaseline> {
  const scannedAt = observedBefore ?? Date.now();
  const directories: Array<DeliveryDirectory | undefined> = [];
  const identities: Array<DeliveryRoot | undefined> = [];
  const deadline = performance.now() + budgetMs;
  let accepting = true;
  const withinBudget = (): boolean => accepting && performance.now() < deadline;
  const active = (): boolean => withinBudget() && permitted(current);
  const predatesDispatch = (stat: fs.Stats): boolean => observedBefore === undefined || stat.mtimeMs <= observedBefore && stat.ctimeMs <= observedBefore;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Each root makes independent progress: a slow cwd must not starve Desktop.
  // Keep one bounded deadline and accept only complete, unchanged directory scans.
  const scan = async (root: string, index: number): Promise<void> => {
    if (!active()) { reportDeliveryRejection(diagnostic, 'BASELINE_BUDGET_OR_CONTEXT_EXPIRED'); return; }
    try {
      const before = await fs.promises.lstat(root);
      if (!active() || !before.isDirectory() || before.isSymbolicLink() || !predatesDispatch(before)) {
        reportDeliveryRejection(diagnostic, !active() ? 'BASELINE_BUDGET_OR_CONTEXT_EXPIRED' : !predatesDispatch(before) ? 'ROOT_CHANGED_AFTER_DISPATCH' : 'ROOT_NOT_PLAIN_DIRECTORY'); return;
      }
      if (await fs.promises.realpath(root) !== root || !active()) { reportDeliveryRejection(diagnostic, 'ROOT_NOT_CANONICAL_OR_CONTEXT_EXPIRED'); return; }
      identities[index] = { path: root, identity: directoryIdentity(before), scannedAt };
      const files: Record<string, string | null> = Object.create(null);
      const directory = await fs.promises.opendir(root, { bufferSize: 32 });
      const existingNames = new Set<string>();
      let count = 0;
      let complete = true;
      let batch: string[] = [];
      // Check the account and run on both sides of each bounded metadata read.
      // No partial batch or directory can become a publication baseline.
      const readBatch = async (): Promise<boolean> => {
        if (!active()) return false;
        const names = batch.filter(isRemotePreviewCandidate);
        const stats = await Promise.all(names.map(name => fs.promises.lstat(path.join(root, name))));
        if (!active()) return false;
        if (!stats.every(predatesDispatch)) {
          reportDeliveryRejection(diagnostic, 'BASELINE_FILE_CHANGED_AFTER_DISPATCH'); return false;
        }
        stats.forEach((stat, i) => { files[names[i]] = stat.isFile() && !stat.isSymbolicLink() ? fileIdentity(stat) : null; });
        batch = [];
        return true;
      };
      for await (const entry of directory) {
        if (!withinBudget() || ++count > MAX_DIRECTORY_ENTRIES) {
          reportDeliveryRejection(diagnostic, count > MAX_DIRECTORY_ENTRIES ? 'BASELINE_ENTRY_LIMIT' : 'BASELINE_BUDGET_OR_CONTEXT_EXPIRED'); complete = false; break;
        }
        existingNames.add(entry.name.normalize('NFC').toLowerCase());
        batch.push(entry.name);
        if (batch.length === BASELINE_BATCH_SIZE && !await readBatch()) { complete = false; break; }
      }
      if (!complete || (batch.length > 0 && !await readBatch()) || !active()) return;
      const after = await fs.promises.lstat(root);
      if (!active() || !after.isDirectory() || after.isSymbolicLink() || !predatesDispatch(after)
        || fileIdentity(before) !== fileIdentity(after) || await fs.promises.realpath(root) !== root || !active()) {
        reportDeliveryRejection(diagnostic, 'BASELINE_ROOT_CHANGED_OR_CONTEXT_EXPIRED'); return;
      }
      directories[index] = { path: root, identity: directoryIdentity(after), scannedAt, existingNames, files };
    } catch { reportDeliveryRejection(diagnostic, 'BASELINE_IO_FAILED'); }
  };
  try {
    const selected = [...new Set(roots.slice(0, MAX_ROOTS).filter(value => path.isAbsolute(value)).map(value => path.resolve(value)))];
    await Promise.race([Promise.all(selected.map(scan)), new Promise<void>(resolve => { timer = setTimeout(resolve, budgetMs); })]);
  } finally {
    accepting = false;
    if (timer) clearTimeout(timer);
  }
  if (!permitted(current)) return { directories: [], current };
  return { directories: directories.filter((value): value is DeliveryDirectory => value !== undefined),
    roots: identities.filter((value): value is DeliveryRoot => value !== undefined), current };
}

/** Only a newly created immediate child directory can implicitly deliver its index. */
export function newWebsiteDirectory(baseline: DeliveryBaseline, dir: string): boolean {
  const root = baseline.directories.find(item => item.path === path.dirname(dir));
  const name = path.basename(dir);
  return Boolean(root?.existingNames && !name.startsWith('.') && !root.existingNames.has(name.normalize('NFC').toLowerCase()));
}

/** A nested output needs evidence for the named file because the baseline does not scan subdirectories. */
export async function changedDeliveredFile(baseline: DeliveryBaseline, filePath: string, finishedAt: number,
  current: () => boolean, allowUnchanged = false, diagnostic?: DeliveryRejectionDiagnostic, nested?: 'created' | 'written',
  proof?: PartialDeliveryProof | { identity: string }, verifiedExclusion?: (identity: string, sizeBytes: number) => void): Promise<{
    filePath: string; identity: string; sizeBytes: string; directories: Array<{ path: string; identity: string }>;
  } | null> {
  const active = (): boolean => permitted(baseline.current) && permitted(current);
  if (!active() || !path.isAbsolute(filePath) || !Number.isFinite(finishedAt) || finishedAt <= 0)
    return reportDeliveryRejection(diagnostic, 'RECEIPT_CONTEXT_OR_ARGUMENT_INVALID');
  const resolved = path.resolve(filePath), root = path.dirname(resolved), name = path.basename(resolved);
  const contains = (item: { path: string }): boolean => {
    const relative = path.relative(item.path, root);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const inventory = baseline.directories.find(item => item.path === root)
    ?? (allowUnchanged || nested ? baseline.directories.find(contains) : undefined);
  // Only the final-reply collector supplies named-file evidence. Other callers
  // (including website discovery) must still have a complete inventory.
  const directory = inventory ?? (proof && baseline.roots?.find(contains));
  const excluded = !isRemotePreviewCandidate(name);
  if (!directory || excluded && !verifiedExclusion) return reportDeliveryRejection(diagnostic, excluded ? 'FILE_TYPE_NOT_ALLOWED' : 'FILE_OUTSIDE_CAPTURED_BASELINE');
  const limit = REMOTE_ARTIFACT_MAX_BYTES;
  try {
    // Inspect only the ancestry of this particular delivery.
    const relative = path.relative(directory.path, root);
    const parts = relative ? relative.split(path.sep) : [];
    if (!inventory && proof === PartialDeliveryProof.Attachment && !parts.length)
      return reportDeliveryRejection(diagnostic, 'FILE_OUTSIDE_CAPTURED_BASELINE');
    if (parts.length > MAX_DELIVERY_DEPTH) return reportDeliveryRejection(diagnostic, 'DIRECTORY_DEPTH_LIMIT');
    if ((!inventory || parts.length && !allowUnchanged) && [name, ...parts].some(part => part.startsWith('.')))
      return reportDeliveryRejection(diagnostic, 'FILE_OUTSIDE_CAPTURED_BASELINE');
    const directories: Array<{ path: string; identity: string }> = [];
    let parent = directory.path;
    for (let index = 0; index <= parts.length; index++) {
      if (index) parent = path.join(parent, parts[index - 1]);
      const stat = await fs.promises.lstat(parent);
      if (!inventory && index === 1 && proof === PartialDeliveryProof.Attachment
        && !(Math.floor(stat.birthtimeMs) > directory.scannedAt! && stat.birthtimeMs <= finishedAt))
        return reportDeliveryRejection(diagnostic, 'ANCESTOR_NOT_CREATED_IN_RUN');
      if (!active() || !stat.isDirectory() || stat.isSymbolicLink()
        || index === 0 && directoryIdentity(stat) !== directory.identity
        || await fs.promises.realpath(parent) !== parent || !active()) return reportDeliveryRejection(diagnostic, 'ANCESTOR_CHANGED_OR_CONTEXT_EXPIRED');
      directories.push({ path: parent, identity: directoryIdentity(stat) });
    }
    const stat = await fs.promises.lstat(resolved);
    if (!active() || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !Number.isSafeInteger(stat.size)
      || stat.size < 1 || stat.size > limit || stat.mtimeMs > finishedAt || stat.ctimeMs > finishedAt)
      return reportDeliveryRejection(diagnostic, !active() ? 'RECEIPT_CONTEXT_EXPIRED' : stat.size < 1 || stat.size > limit ? 'FILE_SIZE_INVALID'
        : stat.mtimeMs > finishedAt || stat.ctimeMs > finishedAt ? 'FILE_CHANGED_AFTER_FINISH' : 'FILE_NOT_PLAIN_REGULAR');
    const identity = fileIdentity(stat);
    // An exact version can predate an incomplete scan on a follow-up. The
    // collector also checks its digest after sealing the bytes.
    if (typeof proof === 'object') {
      if (identity !== proof.identity) return reportDeliveryRejection(diagnostic, 'FILE_RECHECK_FAILED');
    } else if (!inventory || parts.length && !allowUnchanged) {
      const start = directory.scannedAt ?? Infinity;
      const newDirectory = inventory?.existingNames && !inventory.existingNames.has(parts[0].normalize('NFC').toLowerCase());
      // An existing directory has no per-file baseline. Reject ambiguous creation times in the dispatch millisecond.
      const created = stat.birthtimeMs <= finishedAt && (newDirectory ? stat.birthtimeMs >= start : Math.floor(stat.birthtimeMs) > start);
      const written = (nested === 'written' || proof === PartialDeliveryProof.Written) && Math.floor(stat.mtimeMs) > start;
      if (!(created || written)) return reportDeliveryRejection(diagnostic, 'LINK_FILE_UNCHANGED');
    }
    if (inventory?.path === root && Object.prototype.hasOwnProperty.call(inventory.files, name)
      && (inventory.files[name] === null || !allowUnchanged && inventory.files[name] === identity))
      return reportDeliveryRejection(diagnostic, inventory.files[name] === null ? 'BASELINE_FILE_NOT_REGULAR' : 'LINK_FILE_UNCHANGED');
    for (const parent of directories) {
      const after = await fs.promises.lstat(parent.path);
      if (!active() || !after.isDirectory() || after.isSymbolicLink() || directoryIdentity(after) !== parent.identity)
        return reportDeliveryRejection(diagnostic, 'ANCESTOR_RECHECK_FAILED');
    }
    if (await fs.promises.realpath(resolved) !== resolved || !active()
      || fileIdentity(await fs.promises.lstat(resolved)) !== identity || !active()) return reportDeliveryRejection(diagnostic, 'FILE_RECHECK_FAILED');
    if (excluded) {
      // An explicitly delivered exclusion can explain a rejection, never yield an upload receipt.
      verifiedExclusion?.(identity, stat.size);
      return reportDeliveryRejection(diagnostic, 'FILE_TYPE_NOT_ALLOWED');
    }
    return { filePath: resolved, identity, sizeBytes: String(stat.size), directories };
  } catch (error) {
    if (['EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
    return reportDeliveryRejection(diagnostic, 'RECEIPT_IO_FAILED');
  }
}

export function localDeliveryPath(target: string, markdown: boolean, cwd?: string): string | null {
  try {
    if (markdown && /%2f|%5c/iu.test(target)) return null;
    let filePath: string;
    if (/^file:/iu.test(target)) {
      const url = new URL(target);
      if (url.protocol !== 'file:' || url.hostname && url.hostname !== 'localhost') return null;
      filePath = fileURLToPath(url);
    } else {
      // MEDIA holds a literal filesystem path; percent escapes are meaningful only in a file URL/Markdown href.
      filePath = markdown ? decodeURIComponent(target) : target;
      if (/^(?:\/\/|\\\\|#)/u.test(filePath)) return null;
      if (!path.isAbsolute(filePath)) {
        if (!markdown || !cwd || !path.isAbsolute(cwd) || /^(?:\/\/|\\\\)/u.test(cwd) || /^[a-z][a-z0-9+.-]*:/iu.test(filePath)) return null;
        filePath = path.resolve(cwd, filePath);
      }
    }
    if (!path.isAbsolute(filePath) || /^(?:\/\/|\\\\)/u.test(filePath) || /[\u0000-\u001f\u007f]/u.test(filePath)) return null;
    return path.resolve(filePath);
  } catch { return null; }
}

export function deliveredFileDeclarations(content: string, cwd?: string, visibleOnly = false): RemoteFileDelivery[] {
  return declaredArtifactFiles(content, cwd, localDeliveryPath, visibleOnly);
}

export function deliveredFileLinks(content: string, cwd?: string): string[] {
  return deliveredFileDeclarations(content, cwd).map(value => value.filePath);
}
