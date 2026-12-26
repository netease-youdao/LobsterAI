import { afterEach, describe, expect, test, vi } from 'vitest';

import { listCoworkWorktreeBranches, probeCoworkWorktree } from './coworkWorktree';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('probeCoworkWorktree', () => {
  test('returns the main-process eligibility result for a trimmed folder', async () => {
    const probeWorktree = vi.fn().mockResolvedValue({
      eligible: true,
      branch: 'main',
      repositoryRoot: 'E:\\repo',
    });
    vi.stubGlobal('window', { electron: { cowork: { probeWorktree } } });

    await expect(probeCoworkWorktree('  E:\\repo  ')).resolves.toEqual({
      eligible: true,
      branch: 'main',
      repositoryRoot: 'E:\\repo',
    });
    expect(probeWorktree).toHaveBeenCalledExactlyOnceWith('E:\\repo');
  });

  test('returns an ineligible result for empty folders, missing APIs, and rejected probes', async () => {
    const probeWorktree = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('window', { electron: { cowork: { probeWorktree } } });

    await expect(probeCoworkWorktree('   ')).resolves.toEqual({ eligible: false, branch: null, repositoryRoot: null });
    expect(probeWorktree).not.toHaveBeenCalled();
    await expect(probeCoworkWorktree('E:\\repo')).resolves.toEqual({ eligible: false, branch: null, repositoryRoot: null });

    vi.stubGlobal('window', { electron: {} });
    await expect(probeCoworkWorktree('E:\\repo')).resolves.toEqual({ eligible: false, branch: null, repositoryRoot: null });
  });

  test('lists worktree branches and falls back to an empty list on failure', async () => {
    const listWorktreeBranches = vi.fn().mockResolvedValue({
      branches: [{ ref: 'refs/heads/main', name: 'main', scope: 'local', isCurrent: true }],
    });
    vi.stubGlobal('window', { electron: { cowork: { listWorktreeBranches } } });

    await expect(listCoworkWorktreeBranches(' E:\\repo ')).resolves.toEqual({
      branches: [{ ref: 'refs/heads/main', name: 'main', scope: 'local', isCurrent: true }],
    });
    expect(listWorktreeBranches).toHaveBeenCalledExactlyOnceWith('E:\\repo');

    listWorktreeBranches.mockRejectedValue(new Error('denied'));
    await expect(listCoworkWorktreeBranches('E:\\repo')).resolves.toEqual({ branches: [] });
    await expect(listCoworkWorktreeBranches('  ')).resolves.toEqual({ branches: [] });
    expect(listWorktreeBranches).toHaveBeenCalledTimes(2);

    vi.stubGlobal('window', { electron: {} });
    await expect(listCoworkWorktreeBranches('E:\\repo')).resolves.toEqual({ branches: [] });
  });
});
