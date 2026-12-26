// Shared contracts for LobsterAI's native "New worktree" option on new sessions
// started in a Git repository. Kept dependency-free so the main-process git
// service, the IPC probe, and the renderer composer can share one vocabulary.

/** Why a directory cannot start a session in a new Git worktree. */
export const CoworkWorktreeBlockReason = {
  NotGit: 'not-git',
  NotRepositoryRoot: 'not-repository-root',
  LinkedWorktree: 'linked-worktree',
  NoCommits: 'no-commits',
  Unavailable: 'unavailable',
} as const;
export type CoworkWorktreeBlockReason = typeof CoworkWorktreeBlockReason[keyof typeof CoworkWorktreeBlockReason];

/** Result of checking whether the selected working folder can start a worktree session. */
export interface CoworkWorktreeProbeResult {
  eligible: boolean;
  /** Current branch name, or null when HEAD is detached. */
  branch: string | null;
  /** Canonical top-level directory of the repository checkout, when inside one. */
  repositoryRoot: string | null;
  reason?: CoworkWorktreeBlockReason;
}

/** One branch offered as a worktree base. */
export interface CoworkWorktreeBranch {
  /** Full Git ref, e.g. refs/heads/main or refs/remotes/origin/main. */
  ref: string;
  /** Short display name, e.g. main or origin/main. */
  name: string;
  scope: 'local' | 'remote';
  /** Remote name for remote-tracking branches. */
  remote?: string;
  isCurrent?: boolean;
  isRemoteDefault?: boolean;
}

/** Branches that can be selected as the worktree base for a repository. */
export interface CoworkWorktreeBranchListResult {
  branches: CoworkWorktreeBranch[];
}

/** Options for creating a worktree for a new session. */
export interface CreateCoworkWorktreeOptions {
  /** Full ref to branch from; defaults to the repository's current HEAD. */
  baseRef?: string;
}

/** Result of creating a worktree for a new session. */
export interface CreateCoworkWorktreeResult {
  ok: boolean;
  worktreePath?: string;
  branch?: string;
  baseRef?: string;
  repositoryRoot?: string;
  reason?: CoworkWorktreeBlockReason | typeof CoworkWorktreeCreateFailure[keyof typeof CoworkWorktreeCreateFailure];
  /** Raw Git failure text (safe to log; the session error message is localized by the caller). */
  error?: string;
}

/** Failure classes unique to worktree creation (eligibility failures reuse `CoworkWorktreeBlockReason`). */
export const CoworkWorktreeCreateFailure = {
  AlreadyExists: 'already-exists',
  GitFailed: 'git-failed',
  InvalidBaseRef: 'invalid-base-ref',
} as const;
export type CoworkWorktreeCreateFailure = typeof CoworkWorktreeCreateFailure[keyof typeof CoworkWorktreeCreateFailure];

/** Directory (relative to the repository root) that holds native and DSH-created worktrees. */
export const COWORK_WORKTREE_POOL_DIR = '.agents/worktrees';
/** Branch and checkout name prefix for worktrees created by LobsterAI. */
export const COWORK_WORKTREE_BRANCH_PREFIX = 'lobsterai-';
/** Git ref namespace prefixes accepted as worktree bases. */
export const COWORK_LOCAL_BRANCH_REF_PREFIX = 'refs/heads/';
export const COWORK_REMOTE_BRANCH_REF_PREFIX = 'refs/remotes/';
