import { constants, promises as fs, type Stats } from 'node:fs';

import { remoteWorkspaceProbe } from './defaultWorkspace';

export interface FileIdentity { realPath: string; dev: string; ino: string; size: number; mtimeMs: number }

const identityOf = (realPath: string, value: Stats): FileIdentity => ({
  realPath, dev: String(value.dev), ino: String(value.ino), size: value.size, mtimeMs: value.mtimeMs,
});
const matches = (actual: FileIdentity, expected: FileIdentity, directory: boolean): boolean =>
  actual.realPath === expected.realPath && actual.dev === expected.dev && actual.ino === expected.ino
  && (directory || actual.size === expected.size && actual.mtimeMs === expected.mtimeMs);

export function inspectRemoteInputPath(filePath: string, directory = false, writable = false): Promise<FileIdentity> {
  return remoteWorkspaceProbe.check(async () => {
    const realPath = await fs.realpath(filePath);
    const stat = await fs.stat(realPath);
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('Remote input path changed');
    if (writable) await fs.access(realPath, constants.R_OK | constants.W_OK);
    if (await fs.realpath(filePath) !== realPath) throw new Error('Remote input path changed');
    return identityOf(realPath, stat);
  });
}

export async function remoteInputPathMatches(filePath: string, expected: FileIdentity, directory = false): Promise<boolean> {
  try { return matches(await inspectRemoteInputPath(filePath, directory), expected, directory); }
  catch { return false; }
}

/** Bind the bytes to the validated descriptor, including when a path is swapped during a read. */
export function readRemoteInputFile<T>(filePath: string, expected: FileIdentity, check: () => void,
  consume: (handle: fs.FileHandle) => Promise<T>): Promise<T> {
  return remoteWorkspaceProbe.check(async () => {
    check();
    const realPath = await fs.realpath(filePath);
    if (realPath !== expected.realPath) throw new Error('Remote input path changed');
    const handle = await fs.open(realPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const before = await handle.stat(); check();
      if (!before.isFile() || !matches(identityOf(realPath, before), expected, false)) throw new Error('Remote input file changed');
      const result = await consume(handle);
      const after = await handle.stat(), latest = await fs.realpath(filePath), atPath = await fs.stat(latest);
      check();
      if (!matches(identityOf(realPath, after), expected, false) || !matches(identityOf(latest, atPath), expected, false)) throw new Error('Remote input file changed');
      return result;
    } finally { await handle.close(); }
  }, 30_000);
}
