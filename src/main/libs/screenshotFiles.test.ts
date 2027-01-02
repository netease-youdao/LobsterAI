import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { createCoworkTempJanitor, getCoworkTempDirPath } from './coworkTempJanitor';
import { saveWorkspaceScreenshot } from './screenshotFiles';

let cwd: string;
beforeEach(async () => { cwd = await mkdtemp(path.join(tmpdir(), 'lobster-shot-')); });
afterEach(async () => { await rm(cwd, { recursive: true, force: true }); });

describe('workspace screenshots', () => {
  test('retains separate originals until the user cleans this workspace', async () => {
    const data = Buffer.from('test pixels');
    const files = await Promise.all([saveWorkspaceScreenshot(cwd, data), saveWorkspaceScreenshot(cwd, data)]);
    expect(files[0]).not.toBe(files[1]);
    expect(path.basename(files[0])).toMatch(/^screenshot-.*\.png$/);
    expect(path.basename(path.dirname(files[0]))).toBe('screenshots');
    const janitor = createCoworkTempJanitor({ listAllCwds: () => [cwd], listActiveCwds: () => [] });
    const preview = await janitor.preview();
    expect(preview.cleanableFiles).toBe(2);
    expect(preview.dirs[0].screenshots).toEqual({ count: 2, bytes: 2 * data.length });
    expect(await readFile(files[0])).toEqual(data);
    expect((await janitor.clean([cwd])).deletedFiles).toBe(2);
    await expect(readFile(files[0])).rejects.toThrow();
  });

  test.each([false, true])('rejects a redirected screenshot path (subdirectory %s)', async subdir => {
    const target = path.join(cwd, 'elsewhere');
    await mkdir(target);
    const root = getCoworkTempDirPath(cwd);
    if (subdir) await mkdir(root);
    await symlink(target, subdir ? path.join(root, 'screenshots') : root, 'junction');
    await expect(saveWorkspaceScreenshot(cwd, Buffer.from('pixels'))).rejects.toThrow();
    expect(await readdir(target)).toEqual([]);
  });

  test('pre-session cleanup leaves older workspace data, unrelated PNGs and ignore rules intact', async () => {
    const root = getCoworkTempDirPath(cwd);
    await mkdir(root);
    await writeFile(path.join(root, '.gitignore'), 'old rules');
    await writeFile(path.join(root, 'old.tmp'), 'legacy');
    const file = await saveWorkspaceScreenshot(cwd, Buffer.from('shot'));
    const other = path.join(path.dirname(file), 'user.png');
    await writeFile(other, 'unrelated');
    const janitor = createCoworkTempJanitor({
      listAllCwds: () => [], listScreenshotCwds: () => [cwd, cwd], listActiveCwds: () => [],
    });
    expect(await janitor.preview()).toMatchObject({ cleanableFiles: 1, cleanableBytes: 4 });
    expect((await janitor.clean([cwd])).deletedFiles).toBe(1);
    expect(await readFile(path.join(root, '.gitignore'), 'utf8')).toBe('old rules');
    expect(await readFile(path.join(root, 'old.tmp'), 'utf8')).toBe('legacy');
    expect(await readFile(other, 'utf8')).toBe('unrelated');
    await expect(readFile(file)).rejects.toThrow();
  });

  test('never falls back to process.cwd()', async () => {
    await expect(saveWorkspaceScreenshot('', Buffer.from('test'))).rejects.toThrow();
  });
});
