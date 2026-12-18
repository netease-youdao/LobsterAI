import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

/** Only the application's own default directory may be created implicitly. */
export async function prepareDefaultWorkspace(candidate: string, applicationDefault: string): Promise<{ path: string; name: string }> {
  const requested = path.resolve(candidate);
  if (requested === path.resolve(applicationDefault)) await fs.mkdir(requested, { recursive: true });
  const resolved = await fs.realpath(requested);
  if (!(await fs.stat(resolved)).isDirectory()) throw new Error('Workspace is not a directory');
  await fs.access(resolved, constants.R_OK | constants.W_OK | constants.X_OK);
  return { path: resolved, name: path.basename(resolved) || path.parse(resolved).root };
}

export const WorkspaceProbeErrorCode = {
  Busy: 'busy',
  Timeout: 'timeout',
} as const;
export type WorkspaceProbeErrorCode = typeof WorkspaceProbeErrorCode[keyof typeof WorkspaceProbeErrorCode];

export class WorkspaceProbeError extends Error {
  constructor(readonly code: WorkspaceProbeErrorCode, message: string) {
    super(message);
    this.name = 'WorkspaceProbeError';
  }
}

export function isTransientWorkspaceProbeError(error: unknown): error is WorkspaceProbeError {
  return error instanceof WorkspaceProbeError
    && (error.code === WorkspaceProbeErrorCode.Busy || error.code === WorkspaceProbeErrorCode.Timeout);
}

/** Hold the slot until the OS call settles, even when a caller has already timed out on a network mount. */
export class RemoteWorkspaceProbe {
  private pending = 0;

  async check<T>(probe: () => Promise<T> | T, timeoutMs = 2000): Promise<T> {
    if (this.pending >= 2) throw new WorkspaceProbeError(WorkspaceProbeErrorCode.Busy, 'Workspace check busy');
    this.pending++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (async () => probe())().finally(() => { this.pending--; });
    try {
      return await Promise.race([work, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new WorkspaceProbeError(WorkspaceProbeErrorCode.Timeout, 'Workspace check timed out')),
          timeoutMs,
        );
        timer.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  }
}

export const remoteWorkspaceProbe = new RemoteWorkspaceProbe();
