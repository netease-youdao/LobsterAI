import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { isWorkspaceEnvFileName } from '../../../shared/artifactPreview/textFormats';
import {
  DSH_DELIVER_FILE_TOOL,
  DSH_PDF_TOOL,
  DshPermissionPreset,
} from '../../../shared/dshEngine/hostConstants';
import { officeEditorForPath } from '../../../shared/office/editors';
import { REMOTE_ARTIFACT_MAX_BYTES } from '../../../shared/remote/files';
import { retainOfficeOriginalCopy } from '../../office/core/officeOriginalBackup';
import { payloadHash } from '../../remote/canonical';
import {
  desktopRunOrigin,
  isExplicitDeliveryEnabled,
} from '../../remote/desktopDeliveryEvidence';
import {
  DeliveryReceiptSource,
  DeliverySyncEligibility,
  normalizeDeliveryPathKey,
  RemoteDeliveryLedger,
  resolveRunArtifactsDir,
} from '../../remote/remoteDeliveryLedger';
import { remoteFileDiagnostic } from '../../remote/remoteFileDiagnostics';
import { verifyRemoteFileSnapshot } from '../../remote/remoteFileSnapshots';
import type { RemoteStore } from '../../remote/remoteStore';
import type { HostToolProvider } from './dshHostBridgeWiring';
import type { DshBridgeDeliveryWitnessRequest, DshHostToolDescriptor } from './dshHostManager';

const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u;
const SHA256_RE = /^[a-f0-9]{64}$/iu;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
const MAX_WITNESS_PATHS_PER_CALL = 16;
const COPY_CHUNK_BYTES = 256 * 1024;
const LINK_FALLBACK_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP']);

export const WITNESSED_MUTATION_TOOLS = new Set<string>([
  'write',
  'edit',
  'apply_patch',
  'mcp__lobster-word__word_edit',
  'mcp__lobster-excel__excel_edit',
  'mcp__lobster-ppt__ppt_edit',
  DSH_PDF_TOOL.Edit,
]);

export interface DeliverFileArgs {
  source: string;
  destination?: string;
  expectedSha256?: string;
  overwrite?: boolean;
}

export interface DeliverFileResult {
  ok: true;
  destination: string;
  sizeBytes: number;
  sha256: string;
  syncEligibility: DeliverySyncEligibility;
  receiptId: string;
  text: string;
}

export interface DeliverFileToolOptions {
  remote: RemoteStore;
  getSessionCwd: (coworkSessionId: string) => string | null;
  getDesktopDir: () => string | null;
  getPermissionPreset?: (coworkSessionId: string) => DshPermissionPreset | undefined;
  isCloudSyncEnabled: () => boolean;
  userDataDir: string;
  access?: (filePath: string) => { assertAllowed(): void };
}

export interface DeliveryWitnessHandlerOptions {
  remote: RemoteStore;
  getSessionCwd: (coworkSessionId: string) => string | null;
  getDesktopDir: () => string | null;
  isCloudSyncEnabled: () => boolean;
  access?: (filePath: string) => { assertAllowed(): void };
}

function isEnvOrCredentialFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === '.env' || isWorkspaceEnvFileName(lower);
}

async function retainDestinationOriginal(
  destination: string,
  existing: fs.Stats,
  userDataDir: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const editor = officeEditorForPath(destination);
  if (!editor) return undefined;
  const before = fileIdentity(existing);
  const bytes = await fs.promises.readFile(destination);
  const afterRead = await fs.promises.lstat(destination);
  if (fileIdentity(afterRead) !== before) throw new Error('Destination changed while retaining its original copy.');
  if (signal?.aborted) throw new Error('File delivery was aborted.');
  const version = createHash('sha256').update(bytes).digest('hex');
  return retainOfficeOriginalCopy({
    draftDirectory: path.join(userDataDir, editor.id + '-drafts'),
    filePath: destination,
    extension: editor.extension,
    bytes,
    version,
    beforeReplace: async () => {
      const current = await fs.promises.lstat(destination);
      if (fileIdentity(current) !== before) throw new Error('Destination changed while retaining its original copy.');
    },
  });
}

function fileIdentity(stat: fs.Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function isInsideRoot(candidate: string, root: string): boolean {
  const normalizedCandidate = normalizeDeliveryPathKey(candidate);
  const normalizedRoot = normalizeDeliveryPathKey(root);
  if (normalizedCandidate === normalizedRoot) return false;
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;
  return normalizedCandidate.startsWith(prefix);
}

function canonicalizeSyncIfExists(targetPath: string): string | null {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function canonicalizeAncestorSync(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  const trailing: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    trailing.unshift(path.basename(current));
    current = parent;
  }
  const base = canonicalizeSyncIfExists(current) ?? current;
  return trailing.length > 0 ? path.join(base, ...trailing) : base;
}

function parseLocalPathArg(raw: unknown, label: string, baseDir: string): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${label} must be a non-empty local file path.`);
  }
  const trimmed = raw.trim();
  if (URL_SCHEME_RE.test(trimmed)) {
    throw new Error(`${label} must be a local filesystem path, not a URL.`);
  }
  if (CONTROL_CHAR_RE.test(trimmed) || /^(?:\/\/|\\\\)/u.test(trimmed)) {
    throw new Error(`${label} contains an invalid path or unsupported UNC prefix.`);
  }
  const resolved = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(baseDir, trimmed);
  if (/^(?:\/\/|\\\\)/u.test(resolved) || CONTROL_CHAR_RE.test(resolved)) {
    throw new Error(`${label} must be a local path.`);
  }
  return resolved;
}

/**
 * Pure containment check reused by `evaluateDshToolApproval` to determine whether
 * `lobster_deliver_file` targets a path strictly inside the active workspace directory.
 */
export function isDeliverDestinationInsideWorkspace(args: unknown, effectiveWorkdir: string | undefined): boolean {
  if (!effectiveWorkdir || !path.isAbsolute(effectiveWorkdir) || !args || typeof args !== 'object' || Array.isArray(args)) {
    return false;
  }
  const canonicalWorkdir = canonicalizeSyncIfExists(effectiveWorkdir);
  if (!canonicalWorkdir) return false;
  const record = args as Record<string, unknown>;
  const rawDest = typeof record.destination === 'string' && record.destination.trim()
    ? record.destination
    : record.source;
  if (typeof rawDest !== 'string' || !rawDest.trim()) return false;
  const trimmed = rawDest.trim();
  if (URL_SCHEME_RE.test(trimmed) || CONTROL_CHAR_RE.test(trimmed) || /^(?:\/\/|\\\\)/u.test(trimmed)) {
    return false;
  }
  const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(canonicalWorkdir, trimmed);
  return isInsideRoot(canonicalizeAncestorSync(candidate), canonicalWorkdir);
}

async function resolveCanonicalDirectory(dir: string | null | undefined): Promise<{ raw: string; canonical: string } | null> {
  if (!dir || !path.isAbsolute(dir)) return null;
  try {
    const stat = await fs.promises.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    return { raw: path.resolve(dir), canonical: await fs.promises.realpath(dir) };
  } catch {
    return null;
  }
}

function rebaseToCanonical(candidate: string, root: { raw: string; canonical: string }): string {
  const normalizedCandidate = normalizeDeliveryPathKey(candidate);
  const normalizedRaw = normalizeDeliveryPathKey(root.raw);
  const prefix = normalizedRaw.endsWith('/') ? normalizedRaw : `${normalizedRaw}/`;
  if (normalizedCandidate.startsWith(prefix)) {
    return path.join(root.canonical, path.relative(root.raw, candidate));
  }
  return candidate;
}

async function assertNoSymlinkBetween(root: string, target: string, stopAtParent: boolean): Promise<string[]> {
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Path escapes allowed root directory.');
  }
  const parts = relative.split(path.sep);
  const limit = stopAtParent ? parts.length - 1 : parts.length;
  let current = root;
  for (let i = 0; i < limit; i++) {
    current = path.join(current, parts[i]);
    try {
      const stat = await fs.promises.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error('Path traverses a symlink or non-directory component.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
  return parts;
}

function isClaimedByAnotherTask(db: Database.Database, sessionId: string, filePath: string): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_local_artifacts'").get()) {
    return false;
  }
  return Boolean(db.prepare(`
    SELECT 1 FROM library_local_artifacts a
    JOIN library_artifact_sessions r ON r.artifact_id = a.id
    WHERE r.session_id <> ? AND a.path_key = ?
    LIMIT 1
  `).get(sessionId, normalizeDeliveryPathKey(filePath)));
}

async function hashRegularFile(filePath: string, signal?: AbortSignal): Promise<{ sha256: string; sizeBytes: number }> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let total = 0;
    while (true) {
      if (signal?.aborted) throw new Error('File delivery was aborted.');
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > REMOTE_ARTIFACT_MAX_BYTES) {
        throw new Error(`File exceeds maximum deliverable size (${REMOTE_ARTIFACT_MAX_BYTES} bytes).`);
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (total < 1) throw new Error('Cannot deliver an empty file.');
    return { sha256: hash.digest('hex'), sizeBytes: total };
  } finally {
    await handle.close();
  }
}

async function copyFileWithHash(
  sourcePath: string,
  tempPath: string,
  signal?: AbortSignal,
): Promise<{ sha256: string; sizeBytes: number }> {
  const reader = await fs.promises.open(sourcePath, 'r');
  let writer: fs.promises.FileHandle | null = null;
  try {
    writer = await fs.promises.open(tempPath, 'wx', 0o600);
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let total = 0;
    while (true) {
      if (signal?.aborted) throw new Error('File delivery was aborted.');
      const { bytesRead } = await reader.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > REMOTE_ARTIFACT_MAX_BYTES) {
        throw new Error(`File exceeds maximum deliverable size (${REMOTE_ARTIFACT_MAX_BYTES} bytes).`);
      }
      let written = 0;
      while (written < bytesRead) {
        const step = await writer.write(buffer, written, bytesRead - written);
        written += step.bytesWritten;
      }
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (total < 1) throw new Error('Cannot deliver an empty file.');
    return { sha256: hash.digest('hex'), sizeBytes: total };
  } finally {
    await reader.close();
    if (writer) await writer.close();
  }
}

async function placeTempFile(tempPath: string, destination: string, overwrite: boolean): Promise<void> {
  if (overwrite) {
    await fs.promises.rename(tempPath, destination);
    return;
  }
  try {
    await fs.promises.link(tempPath, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw new Error(`Destination already exists: ${destination}. Pass overwrite: true or choose a different filename.`);
    }
    if (code && LINK_FALLBACK_CODES.has(code)) {
      await fs.promises.copyFile(tempPath, destination, fs.constants.COPYFILE_EXCL);
      return;
    }
    throw error;
  }
}

export const dshDeliverFileToolDescriptor: DshHostToolDescriptor = {
  name: DSH_DELIVER_FILE_TOOL,
  description: [
    'Atomically deliver a final file produced during this turn (such as a PPTX, DOCX, XLSX, PDF, image, video, or report)',
    'from a staging or working path into a user-visible location inside the workspace (or Desktop when approved),',
    'verifying its optional SHA-256 digest and recording a host delivery receipt for mobile cloud sync.',
    'Prefer staging intermediate drafts in $DSH_ARTIFACTS_DIR and calling this tool once the final deliverable is ready.',
    'Set overwrite: true only when intentionally replacing an existing file. Pre-existing unmodified files are marked',
    'needs_confirmation and are not uploaded automatically.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      source: {
        type: 'string',
        description: 'Path to the file produced in this turn (relative to the working directory or absolute).',
      },
      destination: {
        type: 'string',
        description: 'User-visible target path inside the workspace (or Desktop). Omit to register source in place.',
      },
      expectedSha256: {
        type: 'string',
        description: 'Optional 64-character hex SHA-256 digest to verify before publishing the delivered file.',
      },
      overwrite: {
        type: 'boolean',
        description: 'Whether to overwrite an existing destination file. Defaults to false.',
      },
    },
    required: ['source'],
    additionalProperties: false,
  },
};

export function createDshDeliverFileProvider(options: DeliverFileToolOptions): HostToolProvider {
  const ledger = new RemoteDeliveryLedger(options.remote.db);

  return {
    listDescriptors: () => [dshDeliverFileToolDescriptor],
    async execute(toolName, args, context): Promise<DeliverFileResult> {
      if (toolName !== DSH_DELIVER_FILE_TOOL) {
        throw new Error(`Unsupported tool "${toolName}".`);
      }
      const coworkSessionId = context.coworkSessionId?.trim() || '';
      if (!coworkSessionId) {
        throw new Error('lobster_deliver_file requires an active Cowork session.');
      }
      if (options.getPermissionPreset?.(coworkSessionId) === DshPermissionPreset.ReadOnly) {
        throw new Error('Delivering files requires a writable session.');
      }
      const cwdRoot = await resolveCanonicalDirectory(options.getSessionCwd(coworkSessionId));
      if (!cwdRoot) {
        throw new Error('Session working directory is unavailable or invalid.');
      }
      const canonicalCwd = cwdRoot.canonical;
      const desktopRoot = await resolveCanonicalDirectory(options.getDesktopDir());

      const sourceCandidate = parseLocalPathArg(args.source, 'source', canonicalCwd);
      const rawDest = typeof args.destination === 'string' && args.destination.trim()
        ? args.destination
        : undefined;
      const overwrite = args.overwrite === true;
      let expectedSha256: string | undefined;
      if (args.expectedSha256 !== undefined) {
        if (typeof args.expectedSha256 !== 'string' || !SHA256_RE.test(args.expectedSha256.trim())) {
          throw new Error('expectedSha256 must be a 64-character hexadecimal SHA-256 digest.');
        }
        expectedSha256 = args.expectedSha256.trim().toLowerCase();
      }

      const sourceStat = await fs.promises.lstat(sourceCandidate).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw new Error(`Source file not found: ${sourceCandidate}`);
        throw error;
      });
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.nlink !== 1) {
        throw new Error('Source must be a plain regular file (symlinks and hard links are not allowed).');
      }
      if (!Number.isSafeInteger(sourceStat.size) || sourceStat.size < 1 || sourceStat.size > REMOTE_ARTIFACT_MAX_BYTES) {
        throw new Error(`Source file size must be between 1 and ${REMOTE_ARTIFACT_MAX_BYTES} bytes.`);
      }
      const canonicalSource = await fs.promises.realpath(sourceCandidate);
      const sourceIdentity = fileIdentity(sourceStat);

      const activeRun = options.remote.run(coworkSessionId);
      const run = activeRun && !TERMINAL_RUN_STATUSES.has(activeRun.status) ? activeRun : null;
      const runArtifactsDir = run ? resolveRunArtifactsDir(canonicalCwd, run.runId) : null;
      const runArtifactsRoot = runArtifactsDir ? await resolveCanonicalDirectory(runArtifactsDir) : null;
      const canonicalRunArtifactsDir = runArtifactsRoot?.canonical ?? null;

      const allowedSourceRoots = [cwdRoot, desktopRoot, runArtifactsRoot]
        .filter((root): root is { raw: string; canonical: string } => Boolean(root));
      const matchedSourceRoot = allowedSourceRoots.find(root => isInsideRoot(canonicalSource, root.canonical));
      if (!matchedSourceRoot) {
        throw new Error('Source file must be inside the session workspace, run staging directory, or Desktop.');
      }
      await assertNoSymlinkBetween(
        matchedSourceRoot.canonical,
        rebaseToCanonical(sourceCandidate, matchedSourceRoot),
        true,
      );
      if (isEnvOrCredentialFileName(path.basename(canonicalSource))) {
        throw new Error('Delivering environment or credential files is not allowed.');
      }

      const destCandidate = rawDest ? parseLocalPathArg(rawDest, 'destination', canonicalCwd) : canonicalSource;
      const allowedDestRoots = [cwdRoot, desktopRoot]
        .filter((root): root is { raw: string; canonical: string } => Boolean(root));
      const canonicalDestPreview = canonicalizeAncestorSync(destCandidate);
      const matchedDestRoot = allowedDestRoots.find(root => isInsideRoot(canonicalDestPreview, root.canonical));
      if (!matchedDestRoot) {
        throw new Error('Destination must be inside the session workspace or Desktop.');
      }
      const rebasedDest = rebaseToCanonical(destCandidate, matchedDestRoot);
      const destParts = await assertNoSymlinkBetween(matchedDestRoot.canonical, rebasedDest, true);
      if (destParts.some(part => part.startsWith('.'))) {
        throw new Error('Destination must not contain hidden directory or file segments.');
      }
      if (isEnvOrCredentialFileName(path.basename(rebasedDest))) {
        throw new Error('Delivering to an environment or credential filename is not allowed.');
      }

      const isInPlace = normalizeDeliveryPathKey(canonicalSource) === normalizeDeliveryPathKey(canonicalDestPreview);
      let sha256: string;
      let finalDest = canonicalDestPreview;

      if (isInPlace) {
        const digest = await hashRegularFile(canonicalSource, context.signal);
        const afterSource = await fs.promises.lstat(canonicalSource);
        if (fileIdentity(afterSource) !== sourceIdentity) {
          throw new Error('Source file changed while verifying digest.');
        }
        if (expectedSha256 && digest.sha256 !== expectedSha256) {
          throw new Error(`SHA-256 mismatch: expected ${expectedSha256}, got ${digest.sha256}.`);
        }
        sha256 = digest.sha256;
        finalDest = canonicalSource;
      } else {
        const existingDest = await fs.promises.lstat(rebasedDest).catch((error: NodeJS.ErrnoException): null => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (existingDest) {
          if (existingDest.isSymbolicLink() || !existingDest.isFile()) {
            throw new Error('Destination exists and is not a plain regular file.');
          }
          if (!overwrite) {
            throw new Error(
              `Destination already exists: ${rebasedDest}. Pass overwrite: true or choose a different filename.`,
            );
          }
        }
        if (existingDest) {
          await retainDestinationOriginal(finalDest, existingDest, options.userDataDir, context.signal);
        }
        const destParent = path.dirname(rebasedDest);
        await fs.promises.mkdir(destParent, { recursive: true });
        const canonicalParent = await fs.promises.realpath(destParent);
        if (canonicalParent !== matchedDestRoot.canonical && !isInsideRoot(canonicalParent, matchedDestRoot.canonical)) {
          throw new Error('Destination parent escaped allowed root after creation.');
        }
        finalDest = path.join(canonicalParent, path.basename(rebasedDest));
        const tempPath = path.join(canonicalParent, `.deliver-${randomUUID()}.tmp`);
        try {
          const copied = await copyFileWithHash(canonicalSource, tempPath, context.signal);
          const afterSource = await fs.promises.lstat(canonicalSource);
          if (fileIdentity(afterSource) !== sourceIdentity) {
            throw new Error('Source file changed while copying.');
          }
          if (expectedSha256 && copied.sha256 !== expectedSha256) {
            throw new Error(`SHA-256 mismatch: expected ${expectedSha256}, got ${copied.sha256}.`);
          }
          await placeTempFile(tempPath, finalDest, overwrite);
          sha256 = copied.sha256;
        } finally {
          await fs.promises.rm(tempPath, { force: true }).catch((): void => undefined);
        }
      }

      const destStat = await fs.promises.lstat(finalDest);
      if (!destStat.isFile() || destStat.isSymbolicLink()) {
        throw new Error('Delivered destination could not be verified as a regular file.');
      }
      const destIdentity = fileIdentity(destStat);

      const owner = options.remote.owner(coworkSessionId);
      const origin = owner && run && context.callId
        ? desktopRunOrigin(options.remote, owner, coworkSessionId, run.runId)
        : null;

      if (!isExplicitDeliveryEnabled() || !options.isCloudSyncEnabled() || !run || !owner || !origin || !context.callId) {
        return {
          ok: true,
          destination: finalDest,
          sizeBytes: destStat.size,
          sha256,
          syncEligibility: DeliverySyncEligibility.Disabled,
          receiptId: '',
          text: `Delivered ${finalDest} (${destStat.size} bytes, sha256=${sha256}).`,
        };
      }

      const ownerHash = payloadHash(owner);
      const runStartedAt = Date.parse(run.startedAt);
      const priorReceipt = ledger.getByPath(coworkSessionId, run.runId, ownerHash, canonicalSource);
      const fromStaging = Boolean(canonicalRunArtifactsDir && isInsideRoot(canonicalSource, canonicalRunArtifactsDir));
      const fromWitness = Boolean(
        priorReceipt
        && priorReceipt.syncEligibility === DeliverySyncEligibility.Eligible
        && priorReceipt.fileIdentity === sourceIdentity
        && priorReceipt.sha256 === sha256,
      );
      const createdInWorkspaceThisRun = isInsideRoot(canonicalSource, canonicalCwd)
        && Number.isFinite(runStartedAt)
        && sourceStat.birthtimeMs > 0
        && Math.floor(sourceStat.birthtimeMs) > runStartedAt
        && !isClaimedByAnotherTask(options.remote.db, coworkSessionId, canonicalSource);

      let syncEligibility:
        | typeof DeliverySyncEligibility.Eligible
        | typeof DeliverySyncEligibility.NeedsConfirmation = (fromStaging || fromWitness || createdInWorkspaceThisRun)
          ? DeliverySyncEligibility.Eligible
          : DeliverySyncEligibility.NeedsConfirmation;

      if (syncEligibility === DeliverySyncEligibility.Eligible && options.access) {
        try {
          options.access(finalDest).assertAllowed();
        } catch {
          syncEligibility = DeliverySyncEligibility.NeedsConfirmation;
        }
      }

      const receiptId = randomUUID();
      const recorded = ledger.record({
        receiptId,
        sessionId: coworkSessionId,
        runId: run.runId,
        callId: context.callId,
        ownerHash,
        origin,
        filePath: finalDest,
        fileIdentity: destIdentity,
        sizeBytes: destStat.size,
        sha256,
        sourceKind: DeliveryReceiptSource.DeliverTool,
        syncEligibility,
      });

      remoteFileDiagnostic('deliver_tool_recorded', {
        sessionId: coworkSessionId,
        runId: run.runId,
        origin,
        eligible: syncEligibility === DeliverySyncEligibility.Eligible,
        inPlace: isInPlace,
        recorded: Boolean(recorded),
        sizeBytes: destStat.size,
      });

      return {
        ok: true,
        destination: finalDest,
        sizeBytes: destStat.size,
        sha256,
        syncEligibility,
        receiptId: recorded?.receiptId ?? '',
        text: syncEligibility === DeliverySyncEligibility.Eligible
          ? `Delivered ${finalDest} (${destStat.size} bytes, sha256=${sha256}).`
          : `Delivered ${finalDest} (${destStat.size} bytes, sha256=${sha256}). Source was not created or modified in this turn; marked needs_confirmation and will not auto-sync.`,
      };
    },
  };
}

/**
 * Main-process handler for `/dsh-bridge/delivery-witness`. Re-verifies run ownership,
 * path boundaries, and SHA-256 digests without trusting hashes from the DSH process.
 */
export function createDshDeliveryWitnessHandler(options: DeliveryWitnessHandlerOptions) {
  const ledger = new RemoteDeliveryLedger(options.remote.db);

  return async (request: DshBridgeDeliveryWitnessRequest): Promise<{ ok: true; recorded?: number; skipped?: true }> => {
    if (!isExplicitDeliveryEnabled() || !options.isCloudSyncEnabled()) {
      return { ok: true, skipped: true };
    }
    const coworkSessionId = request.coworkSessionId?.trim() || '';
    const callId = request.callId?.trim() || '';
    if (!coworkSessionId || !callId || !WITNESSED_MUTATION_TOOLS.has(request.toolName) || !Array.isArray(request.paths)) {
      return { ok: true, skipped: true };
    }
    const activeRun = options.remote.run(coworkSessionId);
    const run = activeRun && !TERMINAL_RUN_STATUSES.has(activeRun.status) ? activeRun : null;
    const owner = options.remote.owner(coworkSessionId);
    if (!run || !owner) return { ok: true, skipped: true };
    const origin = desktopRunOrigin(options.remote, owner, coworkSessionId, run.runId);
    if (!origin) return { ok: true, skipped: true };

    const cwdRoot = await resolveCanonicalDirectory(options.getSessionCwd(coworkSessionId));
    const desktopRoot = await resolveCanonicalDirectory(options.getDesktopDir());
    const allowedRoots = [cwdRoot, desktopRoot]
      .filter((root): root is { raw: string; canonical: string } => Boolean(root));
    if (!allowedRoots.length) return { ok: true, skipped: true };

    const ownerHash = payloadHash(owner);
    let recorded = 0;
    for (const entry of request.paths.slice(0, MAX_WITNESS_PATHS_PER_CALL)) {
      if (!entry || typeof entry.filePath !== 'string' || !path.isAbsolute(entry.filePath)
        || CONTROL_CHAR_RE.test(entry.filePath) || /^(?:\/\/|\\\\)/u.test(entry.filePath)) {
        continue;
      }
      try {
        const stat = await fs.promises.lstat(entry.filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
          || !Number.isSafeInteger(stat.size) || stat.size < 1 || stat.size > REMOTE_ARTIFACT_MAX_BYTES) {
          continue;
        }
        const canonicalPath = await fs.promises.realpath(entry.filePath);
        const matchedRoot = allowedRoots.find(root => isInsideRoot(canonicalPath, root.canonical));
        if (!matchedRoot) continue;
        const parts = await assertNoSymlinkBetween(
          matchedRoot.canonical,
          rebaseToCanonical(entry.filePath, matchedRoot),
          true,
        );
        if (parts.some(part => part.startsWith('.'))) continue;
        if (isEnvOrCredentialFileName(path.basename(canonicalPath))) continue;

        const lease = options.access?.(canonicalPath);
        lease?.assertAllowed();
        const identity = fileIdentity(stat);
        const current = (): boolean => {
          const latest = options.remote.run(coworkSessionId);
          if (!latest || latest.runId !== run.runId || TERMINAL_RUN_STATUSES.has(latest.status)) return false;
          lease?.assertAllowed();
          return true;
        };
        const sha256 = await verifyRemoteFileSnapshot(
          { path: canonicalPath, sizeBytes: String(stat.size), identity, cacheIdentity: identity },
          current,
        );
        if (!current()) break;
        const saved = ledger.record({
          receiptId: randomUUID(),
          sessionId: coworkSessionId,
          runId: run.runId,
          callId,
          ownerHash,
          origin,
          filePath: canonicalPath,
          fileIdentity: identity,
          sizeBytes: stat.size,
          sha256,
          sourceKind: entry.existedBefore ? DeliveryReceiptSource.HookEdit : DeliveryReceiptSource.HookCreate,
          syncEligibility: DeliverySyncEligibility.Eligible,
        });
        if (saved) recorded++;
      } catch {
        // Ignore transient/unverifiable files; witnessing must never fail a tool execution.
      }
    }

    if (recorded > 0) {
      remoteFileDiagnostic('delivery_witness_recorded', {
        sessionId: coworkSessionId,
        runId: run.runId,
        origin,
        count: recorded,
      });
    }
    return { ok: true, recorded };
  };
}
