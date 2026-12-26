import type { CoworkWorktreeBranch } from '../../../shared/cowork/worktree';

/** State and callbacks for the home composer's worktree menu entry. */
export interface CoworkWorktreeControl {
  /** The selected folder can start a session in a worktree. */
  available: boolean;
  enabled: boolean;
  /** Full ref of the selected base branch; null means the current HEAD. */
  baseRef: string | null;
  /** Short label shown on the active chip, e.g. `main` or `origin/main`. */
  baseLabel: string;
  branches: CoworkWorktreeBranch[];
  loadingBranches?: boolean;
  onChangeEnabled: (enabled: boolean) => void;
  onChangeBase: (ref: string | null) => void;
}
