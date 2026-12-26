import type {
  CoworkWorktreeBranchListResult,
  CoworkWorktreeProbeResult,
} from '../../shared/cowork/worktree';

const EMPTY_PROBE: CoworkWorktreeProbeResult = {
  eligible: false,
  branch: null,
  repositoryRoot: null,
};

const EMPTY_BRANCHES: CoworkWorktreeBranchListResult = { branches: [] };

/** Checks whether the home composer's folder can start a session in a new Git worktree. */
export async function probeCoworkWorktree(cwd: string): Promise<CoworkWorktreeProbeResult> {
  const directory = cwd.trim();
  const api = window.electron?.cowork?.probeWorktree;
  if (!directory || typeof api !== 'function') return EMPTY_PROBE;
  try {
    const result = await api(directory);
    return result && typeof result === 'object' ? result : EMPTY_PROBE;
  } catch {
    return EMPTY_PROBE;
  }
}

/** Lists the branches that can be selected as the worktree base for a repository. */
export async function listCoworkWorktreeBranches(cwd: string): Promise<CoworkWorktreeBranchListResult> {
  const directory = cwd.trim();
  const api = window.electron?.cowork?.listWorktreeBranches;
  if (!directory || typeof api !== 'function') return EMPTY_BRANCHES;
  try {
    const result = await api(directory);
    return result && Array.isArray(result.branches) ? result : EMPTY_BRANCHES;
  } catch {
    return EMPTY_BRANCHES;
  }
}
