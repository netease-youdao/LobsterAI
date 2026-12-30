import type { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { BuiltinSessionViewId } from '../../../shared/dshEngine/sessionExtensions';

export const TRAJECTORY_RETAIN_MS = 30_000;

export interface TrajectoryOwner {
  sessionId: string;
  dshSessionId: string;
  accountGeneration: number;
  permissionPreset?: DshPermissionPreset | null;
}

export interface SessionViewSelection {
  owner?: string;
  id: string;
  trajectory?: TrajectoryOwner;
}

// Only an explicit return from trajectory to chat keeps that guest alive.
// Other plugins still close immediately and cannot inherit its scoped client.
export function selectSessionView(
  previous: SessionViewSelection | undefined,
  owner: string | undefined,
  id: string,
  trajectory: TrajectoryOwner | undefined,
): SessionViewSelection {
  if (id === BuiltinSessionViewId.Trajectory && trajectory) return { owner, id, trajectory };
  if (id === BuiltinSessionViewId.Chat && previous?.trajectory && previous.trajectory === trajectory) {
    return previous.id === id ? previous : { owner, id, trajectory };
  }
  return { owner, id };
}

export function currentSessionView(
  selection: SessionViewSelection | undefined,
  sessionId: string | undefined,
  trajectory: TrajectoryOwner | undefined,
): SessionViewSelection | undefined {
  if (selection?.owner !== sessionId) return undefined;
  if (selection?.trajectory && selection.trajectory !== trajectory) return undefined;
  return selection;
}
