import type { IpcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import {
  CoworkWorktreeBlockReason,
  type CoworkWorktreeBranchListResult,
  type CoworkWorktreeProbeResult,
} from '../../../shared/cowork/worktree';
import {
  listCoworkWorktreeBranches,
  probeWorktreeEligibility,
} from '../../libs/coworkWorktree/worktreeService';

const UNAVAILABLE_PROBE: CoworkWorktreeProbeResult = {
  eligible: false,
  branch: null,
  repositoryRoot: null,
  reason: CoworkWorktreeBlockReason.Unavailable,
};

const EMPTY_BRANCHES: CoworkWorktreeBranchListResult = { branches: [] };

/** Exposes worktree eligibility and branch options for the home composer's worktree menu. */
export function registerCoworkWorktree(ipc: IpcMain): void {
  ipc.handle(CoworkIpcChannel.WorktreeProbe, async (_event, cwd: unknown): Promise<CoworkWorktreeProbeResult> => {
    if (typeof cwd !== 'string' || !cwd.trim()) return UNAVAILABLE_PROBE;
    try {
      return await probeWorktreeEligibility(cwd.trim());
    } catch {
      return UNAVAILABLE_PROBE;
    }
  });

  ipc.handle(
    CoworkIpcChannel.WorktreeBranches,
    async (_event, cwd: unknown): Promise<CoworkWorktreeBranchListResult> => {
      if (typeof cwd !== 'string' || !cwd.trim()) return EMPTY_BRANCHES;
      try {
        return await listCoworkWorktreeBranches(cwd.trim());
      } catch {
        return EMPTY_BRANCHES;
      }
    },
  );
}
