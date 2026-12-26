import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  COWORK_WORKTREE_BRANCH_PREFIX,
  COWORK_WORKTREE_POOL_DIR,
  CoworkWorktreeBlockReason,
  CoworkWorktreeCreateFailure,
} from '../../../shared/cowork/worktree';
import {
  createCoworkWorktree,
  listCoworkWorktreeBranches,
  probeWorktreeEligibility,
} from './worktreeService';

const tempDirs: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

async function initRepo(): Promise<string> {
  const dir = await tempDir('lobster-worktree-repo-');
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.name', 'Lobster Test');
  git(dir, 'config', 'user.email', 'lobster@example.invalid');
  await fs.writeFile(path.join(dir, 'README.md'), '# hello\n', 'utf8');
  git(dir, 'add', 'README.md');
  git(dir, 'commit', '-m', 'initial');
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('probeWorktreeEligibility', () => {
  test('rejects plain folders and missing or relative paths', async () => {
    const plain = await tempDir('lobster-worktree-plain-');
    await expect(probeWorktreeEligibility(plain)).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.NotGit,
    });
    await expect(probeWorktreeEligibility('')).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.Unavailable,
    });
    await expect(probeWorktreeEligibility('relative/folder')).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.Unavailable,
    });
  });

  test('accepts a repository root with a current branch and commit', async () => {
    const repo = await initRepo();
    await expect(probeWorktreeEligibility(repo)).resolves.toMatchObject({
      eligible: true,
      branch: 'main',
      repositoryRoot: expect.any(String),
    });
  });

  test('rejects subdirectories of a repository', async () => {
    const repo = await initRepo();
    const subdir = path.join(repo, 'packages');
    await fs.mkdir(subdir);
    await expect(probeWorktreeEligibility(subdir)).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.NotRepositoryRoot,
    });
  });

  test('rejects a linked worktree and a repository without commits', async () => {
    const repo = await initRepo();
    const linkedParent = await tempDir('lobster-worktree-linked-');
    const linked = path.join(linkedParent, 'linked');
    git(repo, 'worktree', 'add', '-b', 'linked-test', linked, 'HEAD');
    await expect(probeWorktreeEligibility(linked)).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.LinkedWorktree,
    });

    const unborn = await tempDir('lobster-worktree-unborn-');
    git(unborn, 'init', '-b', 'main');
    await expect(probeWorktreeEligibility(unborn)).resolves.toMatchObject({
      eligible: false,
      reason: CoworkWorktreeBlockReason.NoCommits,
    });
  });
});

describe('listCoworkWorktreeBranches', () => {
  test('lists current, local, remote default, and remote branches with flags', async () => {
    const repo = await initRepo();
    git(repo, 'branch', 'develop');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/feature/pay', 'HEAD');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    const result = await listCoworkWorktreeBranches(repo);
    const byRef = new Map(result.branches.map(branch => [branch.ref, branch]));
    expect(byRef.get('refs/heads/main')).toMatchObject({ name: 'main', scope: 'local', isCurrent: true });
    expect(byRef.get('refs/heads/develop')).toMatchObject({ name: 'develop', scope: 'local' });
    expect(byRef.get('refs/remotes/origin/main')).toMatchObject({
      name: 'origin/main',
      scope: 'remote',
      remote: 'origin',
      isRemoteDefault: true,
    });
    expect(byRef.get('refs/remotes/origin/feature/pay')).toMatchObject({ name: 'origin/feature/pay', scope: 'remote' });
    expect(result.branches.some(branch => branch.ref.endsWith('/HEAD'))).toBe(false);
    expect(result.branches[0]?.isCurrent).toBe(true);
    expect(result.branches[1]?.isRemoteDefault).toBe(true);
  });

  test('returns no branches for folders that cannot host a worktree', async () => {
    const plain = await tempDir('lobster-worktree-plain-');
    await expect(listCoworkWorktreeBranches(plain)).resolves.toEqual({ branches: [] });
  });
});

describe('createCoworkWorktree options', () => {
  test('branches from the selected base ref with an auto-generated branch name', async () => {
    const repo = await initRepo();
    git(repo, 'checkout', '-b', 'develop');
    await fs.writeFile(path.join(repo, 'README.md'), '# develop\n', 'utf8');
    git(repo, 'commit', '-am', 'develop change');
    git(repo, 'checkout', 'main');

    const result = await createCoworkWorktree(repo, { baseRef: 'refs/heads/develop' });
    expect(result.ok).toBe(true);
    expect(result.branch?.startsWith(COWORK_WORKTREE_BRANCH_PREFIX)).toBe(true);
    expect(result.baseRef).toBe('refs/heads/develop');
    expect(result.worktreePath).toBe(
      path.join(await fs.realpath(repo), ...COWORK_WORKTREE_POOL_DIR.split('/'), result.branch!),
    );
    expect((await fs.readFile(path.join(result.worktreePath!, 'README.md'), 'utf8')).replace(/\r\n/g, '\n')).toBe('# develop\n');
    expect(git(result.worktreePath!, 'branch', '--show-current').trim()).toBe(result.branch);
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
  });

  test('rejects invalid base refs without creating anything', async () => {
    const repo = await initRepo();
    await expect(createCoworkWorktree(repo, { baseRef: 'refs/heads/missing' })).resolves.toMatchObject({
      ok: false,
      reason: CoworkWorktreeCreateFailure.InvalidBaseRef,
    });
    await expect(createCoworkWorktree(repo, { baseRef: '--help' })).resolves.toMatchObject({
      ok: false,
      reason: CoworkWorktreeCreateFailure.InvalidBaseRef,
    });
    expect(existsSync(path.join(repo, '.agents'))).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('.agents');
  });
});

describe('createCoworkWorktree', () => {
  test('creates a branch and checkout under the repository worktree pool', async () => {
    const repo = await initRepo();
    const result = await createCoworkWorktree(repo);
    expect(result.ok).toBe(true);
    expect(result.branch?.startsWith(COWORK_WORKTREE_BRANCH_PREFIX)).toBe(true);
    expect(result.repositoryRoot).toBeTruthy();
    const canonicalRepo = await fs.realpath(repo);
    expect(result.worktreePath).toBe(path.join(canonicalRepo, ...COWORK_WORKTREE_POOL_DIR.split('/'), result.branch!));
    expect(existsSync(result.worktreePath!)).toBe(true);
    expect((await fs.readFile(path.join(result.worktreePath!, 'README.md'), 'utf8')).replace(/\r\n/g, '\n')).toBe('# hello\n');
    expect(await fs.readFile(path.join(canonicalRepo, ...COWORK_WORKTREE_POOL_DIR.split('/'), '.gitignore'), 'utf8')).toBe('*\n');

    // The checkout is a registered linked worktree on the new branch, while the
    // original repository stays on main and ignores the pool directory.
    expect(git(result.worktreePath!, 'branch', '--show-current').trim()).toBe(result.branch);
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
    expect(git(repo, 'worktree', 'list', '--porcelain').replace(/\\/g, '/')).toContain(result.worktreePath!.replace(/\\/g, '/'));
    expect(git(repo, 'status', '--porcelain')).not.toContain('.agents');
  });

  test('refuses to create anything for a folder that cannot host a worktree', async () => {
    const plain = await tempDir('lobster-worktree-plain-');
    const result = await createCoworkWorktree(plain);
    expect(result).toMatchObject({ ok: false, reason: CoworkWorktreeBlockReason.NotGit });
    expect(existsSync(path.join(plain, '.agents'))).toBe(false);
    expect(await fs.readdir(plain)).toEqual([]);
  });
});
