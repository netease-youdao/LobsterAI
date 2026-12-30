import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export interface OfficeOriginalBackupOptions {
  draftDirectory: string;
  filePath: string;
  extension: string;
  bytes: Uint8Array;
  version: string;
  beforeReplace?: () => Promise<void> | void;
}

export function officeOriginalCopyPath(draftDirectory: string, filePath: string, extension: string): string {
  return path.join(draftDirectory, 'originals', `${hash(filePath)}${extension}`);
}

/** Write an immutable, verified copy before replacing an Office document. */
export async function retainOfficeOriginalCopy(options: OfficeOriginalBackupOptions): Promise<string> {
  const originalCopyPath = officeOriginalCopyPath(options.draftDirectory, options.filePath, options.extension);
  await fs.mkdir(path.dirname(originalCopyPath), { recursive: true, mode: 0o700 });
  try {
    const existing = await fs.readFile(originalCopyPath);
    if (hash(existing) === options.version) {
      await options.beforeReplace?.();
      return originalCopyPath;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const temporary = path.join(path.dirname(originalCopyPath), `.${path.basename(originalCopyPath)}.${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(options.bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await options.beforeReplace?.();
    await fs.rename(temporary, originalCopyPath);
    const verified = await fs.readFile(originalCopyPath);
    if (hash(verified) !== options.version) throw new Error('Original backup verification failed.');
    return originalCopyPath;
  } finally {
    await fs.unlink(temporary).catch((): void => undefined);
  }
}
