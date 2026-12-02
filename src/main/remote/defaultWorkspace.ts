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

/** Hold the slot until the OS call settles, even when a caller has already timed out on a network mount. */
export class RemoteWorkspaceProbe {
  private pending = 0;

  async check<T>(probe: () => Promise<T> | T, timeoutMs = 2000): Promise<T> {
    if (this.pending >= 2) throw new Error('Workspace check busy');
    this.pending++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = (async () => probe())().finally(() => { this.pending--; });
    try {
      return await Promise.race([work, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Workspace check timed out')), timeoutMs);
        timer.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  }
}

export const remoteWorkspaceProbe = new RemoteWorkspaceProbe();
