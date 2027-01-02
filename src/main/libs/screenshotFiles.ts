import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { COWORK_SCREENSHOTS_DIR_NAME } from '../../shared/cowork/constants';
import { ensureCoworkTempGitignore, getCoworkTempDirPath } from './coworkTempJanitor';

export function screenshotFilename(): string {
  return `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.png`;
}

async function ensureDirectory(directory: string): Promise<void> {
  try {
    await fs.mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('Invalid screenshot folder');
}

/** Only the confirmed, flattened selection is retained. The workspace janitor owns manual cleanup. */
export async function saveWorkspaceScreenshot(workspace: string, png: Uint8Array): Promise<string> {
  if (!path.isAbsolute(workspace)) throw new Error('Missing screenshot workspace');
  const root = getCoworkTempDirPath(await fs.realpath(workspace));
  await ensureDirectory(root);
  ensureCoworkTempGitignore(root);
  const directory = path.join(root, COWORK_SCREENSHOTS_DIR_NAME);
  await ensureDirectory(directory);
  if (await fs.realpath(directory) !== directory) throw new Error('Screenshot folder changed');
  const target = path.join(directory, screenshotFilename());
  const file = await fs.open(target, 'wx', 0o600);
  try {
    try {
      await file.writeFile(png);
    } finally {
      await file.close();
    }
  } catch (error) {
    await fs.unlink(target).catch((): void => {});
    throw error;
  }
  return target;
}
