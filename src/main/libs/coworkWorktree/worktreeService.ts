// Main-process Git worktree support for LobsterAI's native "New worktree"
// option on new sessions. Pure Node (no Electron) so it is unit-testable.
//
// Worktrees live in the same `<repo>/.agents/worktrees/` pool that DSH's
// `@deepseek-ai/dsh-experimental-worktree` service uses, with a self-ignoring
// `.gitignore` written only when this process creates the pool directory.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

import {
  COWORK_LOCAL_BRANCH_REF_PREFIX,
  COWORK_REMOTE_BRANCH_REF_PREFIX,
  COWORK_WORKTREE_BRANCH_PREFIX,
  COWORK_WORKTREE_POOL_DIR,
  CoworkWorktreeBlockReason,
  type CoworkWorktreeBranch,
  type CoworkWorktreeBranchListResult,
  CoworkWorktreeCreateFailure,
  type CoworkWorktreeProbeResult,
  type CreateCoworkWorktreeOptions,
  type CreateCoworkWorktreeResult,
} from '../../../shared/cowork/worktree';
import { withReadOnlyGitKeychain } from '../macGitKeychain';

const execFileAsync = promisify(execFile);

const GIT_PROBE_TIMEOUT_MS = 2500;
const GIT_WORKTREE_CREATE_TIMEOUT_MS = 120_000;
const GIT_CLEANUP_TIMEOUT_MS = 15_000;
const GIT_OUTPUT_LIMIT_BYTES = 1024 * 1024;
const MAX_NAME_ATTEMPTS = 5;
const MAX_BRANCH_LIST_ENTRIES = 500;
// Bases are restricted to full local or remote-tracking refs so they can
// never be interpreted as Git options or arbitrary revisions.
const ALLOWED_BASE_REF = /^refs\/(?:heads|remotes)\/[^\s~^:?*\\[\x00-\x1f\x7f]+$/;

interface GitRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function runGit(cwd: string, args: readonly string[], timeout: number): Promise<GitRunResult> {
  const env = await withReadOnlyGitKeychain({
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
  });
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout,
      maxBuffer: GIT_OUTPUT_LIMIT_BYTES,
      env,
      windowsHide: true,
    });
    return { ok: true, stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const failure = error as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: failure.stdout === undefined ? '' : String(failure.stdout),
      stderr: failure.stderr === undefined ? (failure.message ?? '') : String(failure.stderr),
    };
  }
}

function firstLine(text: string | undefined): string {
  return (text ?? '').split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0) ?? '';
}

async function canonicalPath(value: string): Promise<string> {
  try {
    return await fs.realpath(value);
  } catch {
    return path.resolve(value);
  }
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function blockedProbe(
  reason: CoworkWorktreeBlockReason,
  repositoryRoot: string | null = null,
): CoworkWorktreeProbeResult {
  return { eligible: false, branch: null, repositoryRoot, reason };
}

/**
 * Checks whether `cwd` can start a new session in a worktree: it must be the
 * top-level checkout root of a Git repository (not a subdirectory, not a
 * linked worktree) with at least one commit to branch from.
 */
export async function probeWorktreeEligibility(cwd: string): Promise<CoworkWorktreeProbeResult> {
  const trimmed = typeof cwd === 'string' ? cwd.trim() : '';
  if (!trimmed || !path.isAbsolute(trimmed)) {
    return blockedProbe(CoworkWorktreeBlockReason.Unavailable);
  }
  try {
    if (!(await fs.stat(trimmed)).isDirectory()) {
      return blockedProbe(CoworkWorktreeBlockReason.Unavailable);
    }
  } catch {
    return blockedProbe(CoworkWorktreeBlockReason.Unavailable);
  }

  const target = await canonicalPath(trimmed);
  const probe = (args: readonly string[]) => runGit(target, ['--no-optional-locks', ...args], GIT_PROBE_TIMEOUT_MS);
  const [inside, top, absoluteGitDir, commonDir, head, branch] = await Promise.all([
    probe(['rev-parse', '--is-inside-work-tree']),
    probe(['rev-parse', '--show-toplevel']),
    probe(['rev-parse', '--absolute-git-dir']),
    probe(['rev-parse', '--git-common-dir']),
    probe(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    probe(['symbolic-ref', '--quiet', '--short', 'HEAD']),
  ]);

  if (!inside.ok || inside.stdout.trim() !== 'true' || !top.ok || !top.stdout.trim()) {
    return blockedProbe(CoworkWorktreeBlockReason.NotGit);
  }
  const repositoryRoot = await canonicalPath(top.stdout.trim());
  if (!samePath(target, repositoryRoot)) {
    return blockedProbe(CoworkWorktreeBlockReason.NotRepositoryRoot, repositoryRoot);
  }
  if (!absoluteGitDir.ok || !commonDir.ok || !absoluteGitDir.stdout.trim() || !commonDir.stdout.trim()) {
    return blockedProbe(CoworkWorktreeBlockReason.Unavailable, repositoryRoot);
  }
  const gitDir = await canonicalPath(path.resolve(target, absoluteGitDir.stdout.trim()));
  const sharedGitDir = await canonicalPath(path.resolve(target, commonDir.stdout.trim()));
  if (!samePath(gitDir, sharedGitDir)) {
    return blockedProbe(CoworkWorktreeBlockReason.LinkedWorktree, repositoryRoot);
  }
  if (!head.ok || !head.stdout.trim()) {
    return blockedProbe(CoworkWorktreeBlockReason.NoCommits, repositoryRoot);
  }
  return {
    eligible: true,
    branch: branch.ok && branch.stdout.trim() ? branch.stdout.trim() : null,
    repositoryRoot,
  };
}

async function cleanupFailedWorktree(repositoryRoot: string, worktreePath: string, branch: string): Promise<void> {
  await runGit(repositoryRoot, ['worktree', 'remove', '--force', worktreePath], GIT_CLEANUP_TIMEOUT_MS)
    .catch((): void => undefined);
  await fs.rm(worktreePath, { recursive: true, force: true }).catch((): void => undefined);
  await runGit(repositoryRoot, ['branch', '-D', branch], GIT_CLEANUP_TIMEOUT_MS)
    .catch((): void => undefined);
}

async function refResolvesToCommit(repositoryRoot: string, ref: string): Promise<boolean> {
  const result = await runGit(
    repositoryRoot,
    ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
    GIT_PROBE_TIMEOUT_MS,
  );
  return result.ok && result.stdout.trim().length > 0;
}

async function branchExists(repositoryRoot: string, branch: string): Promise<boolean> {
  const result = await runGit(
    repositoryRoot,
    ['show-ref', '--verify', '--quiet', `${COWORK_LOCAL_BRANCH_REF_PREFIX}${branch}`],
    GIT_PROBE_TIMEOUT_MS,
  );
  return result.ok;
}

function toBranchListEntry(ref: string): CoworkWorktreeBranch | null {
  if (ref.startsWith(COWORK_LOCAL_BRANCH_REF_PREFIX)) {
    const name = ref.slice(COWORK_LOCAL_BRANCH_REF_PREFIX.length);
    return name ? { ref, name, scope: 'local' } : null;
  }
  if (ref.startsWith(COWORK_REMOTE_BRANCH_REF_PREFIX)) {
    const rest = ref.slice(COWORK_REMOTE_BRANCH_REF_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return null;
    const remote = rest.slice(0, slash);
    const branch = rest.slice(slash + 1);
    if (!branch || branch === 'HEAD') return null;
    return { ref, name: `${remote}/${branch}`, scope: 'remote', remote };
  }
  return null;
}

/**
 * Lists local branches and remote-tracking branches that can be chosen as a
 * worktree base, marking the current branch and each remote's default branch.
 */
export async function listCoworkWorktreeBranches(cwd: string): Promise<CoworkWorktreeBranchListResult> {
  const probe = await probeWorktreeEligibility(cwd);
  if (!probe.eligible || !probe.repositoryRoot) return { branches: [] };
  const listed = await runGit(
    probe.repositoryRoot,
    ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/heads', 'refs/remotes'],
    GIT_PROBE_TIMEOUT_MS * 2,
  );
  if (!listed.ok) return { branches: [] };

  const remoteDefaults = new Map<string, string>();
  const branches: CoworkWorktreeBranch[] = [];
  for (const line of listed.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const [ref, symref = ''] = line.split('\0');
    if (!ref) continue;
    const remoteHead = /^refs\/remotes\/([^/]+)\/HEAD$/.exec(ref);
    if (remoteHead?.[1] && symref.startsWith(COWORK_REMOTE_BRANCH_REF_PREFIX)) {
      remoteDefaults.set(remoteHead[1], symref);
      continue;
    }
    const entry = toBranchListEntry(ref);
    if (!entry) continue;
    if (branches.length >= MAX_BRANCH_LIST_ENTRIES) break;
    branches.push({
      ...entry,
      ...(entry.scope === 'local' && entry.name === probe.branch ? { isCurrent: true } : {}),
      ...(entry.scope === 'remote' && entry.remote && remoteDefaults.get(entry.remote) === entry.ref
        ? { isRemoteDefault: true }
        : {}),
    });
  }

  const rank = (branch: CoworkWorktreeBranch): number => {
    if (branch.isCurrent) return 0;
    if (branch.isRemoteDefault) return 1;
    if (branch.scope === 'local') return 2;
    return 3;
  };
  branches.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    if (a.scope === 'remote' && b.scope === 'remote' && a.remote !== b.remote) {
      return (a.remote ?? '').localeCompare(b.remote ?? '');
    }
    return a.name.localeCompare(b.name);
  });
  return { branches };
}

/**
 * Creates a new branch (`lobsterai-<hex>-<hex>`) and worktree checkout under
 * `<repo>/.agents/worktrees/` from `options.baseRef` (defaults to the current
 * `HEAD`). Rejects without creating anything when the directory cannot host a
 * worktree or the base ref does not resolve.
 */
export async function createCoworkWorktree(
  cwd: string,
  options: CreateCoworkWorktreeOptions = {},
): Promise<CreateCoworkWorktreeResult> {
  const probe = await probeWorktreeEligibility(cwd);
  if (!probe.eligible || !probe.repositoryRoot) {
    return { ok: false, reason: probe.reason ?? CoworkWorktreeBlockReason.Unavailable };
  }
  const repositoryRoot = probe.repositoryRoot;

  const requestedBase = typeof options.baseRef === 'string' ? options.baseRef.trim() : '';
  let baseRef = 'HEAD';
  if (requestedBase) {
    if (!ALLOWED_BASE_REF.test(requestedBase) || !(await refResolvesToCommit(repositoryRoot, requestedBase))) {
      return { ok: false, reason: CoworkWorktreeCreateFailure.InvalidBaseRef, error: requestedBase };
    }
    baseRef = requestedBase;
  }

  const poolDir = path.join(repositoryRoot, ...COWORK_WORKTREE_POOL_DIR.split('/'));
  let createdPool = false;
  try {
    await fs.mkdir(path.dirname(poolDir), { recursive: true });
    try {
      await fs.mkdir(poolDir);
      createdPool = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (createdPool) {
      // Keep the worktree pool out of the repository's own `git status`.
      await fs.writeFile(path.join(poolDir, '.gitignore'), '*\n', { flag: 'wx' }).catch((): void => undefined);
    }
  } catch (error) {
    return {
      ok: false,
      reason: CoworkWorktreeBlockReason.Unavailable,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let branch: string | null = null;
  let worktreePath = '';
  for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
    const candidate = `${COWORK_WORKTREE_BRANCH_PREFIX}${randomBytes(4).toString('hex')}-${randomBytes(2).toString('hex')}`;
    const candidatePath = path.join(poolDir, candidate);
    if (existsSync(candidatePath) || (await branchExists(repositoryRoot, candidate))) continue;
    branch = candidate;
    worktreePath = candidatePath;
    break;
  }
  if (!branch) {
    return { ok: false, reason: CoworkWorktreeCreateFailure.AlreadyExists, error: 'worktree name already exists' };
  }

  const created = await runGit(
    repositoryRoot,
    ['-c', 'submodule.recurse=false', 'worktree', 'add', '-b', branch, worktreePath, baseRef],
    GIT_WORKTREE_CREATE_TIMEOUT_MS,
  );
  if (!created.ok) {
    await cleanupFailedWorktree(repositoryRoot, worktreePath, branch);
    return {
      ok: false,
      reason: CoworkWorktreeCreateFailure.GitFailed,
      error: firstLine(created.stderr) || 'git worktree add failed',
    };
  }
  return { ok: true, worktreePath, branch, baseRef, repositoryRoot };
}
