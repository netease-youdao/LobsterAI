import fs from 'fs';
import JSZip from 'jszip';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  HtmlShareErrorCode,
  HtmlShareFailureKind,
} from '../../../shared/htmlShare/constants';
import { packageHtmlFile } from './htmlSharePackager';

const tempRoots: string[] = [];
const archiveRoots: string[] = [];

async function createTempRoot(): Promise<string> {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lobster-html-share-packager-test-'));
  tempRoots.push(root);
  return root;
}

async function writeFile(filePath: string, content: string | Buffer): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, content);
}

async function getArchiveEntries(archivePath: string): Promise<string[]> {
  archiveRoots.push(path.dirname(archivePath));
  const data = await fs.promises.readFile(archivePath);
  const zip = await JSZip.loadAsync(data);
  return Object.values(zip.files)
    .filter(file => !file.dir)
    .map(file => file.name)
    .sort((a, b) => a.localeCompare(b));
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([
    ...tempRoots.splice(0).map(root => fs.promises.rm(root, { recursive: true, force: true })),
    ...archiveRoots.splice(0).map(root => fs.promises.rm(root, { recursive: true, force: true })),
  ]);
});

describe('htmlSharePackager', () => {
  test('rejects a hidden local entry before reading it', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'private.html');
    await writeFile(entry, '<p>Private</p>');
    const readFile = vi.spyOn(fs.promises, 'readFile');
    await expect(packageHtmlFile(entry, () => { throw new Error('Not found'); })).rejects.toThrow('Not found');
    expect(readFile).not.toHaveBeenCalled();
  });

  test('rejects hidden assets reached through nested CSS references', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'index.html');
    await writeFile(entry, '<link rel="stylesheet" href="style.css">');
    await writeFile(path.join(root, 'style.css'), 'body { background: url(private.png); }');
    await writeFile(path.join(root, 'private.png'), Buffer.from([1, 2, 3]));
    await expect(packageHtmlFile(entry, filePath => {
      if (path.basename(filePath) === 'private.png') throw new Error('Not found');
    })).rejects.toThrow('Not found');
  });

  test('rejects account changes during dependency reads', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'index.html');
    await writeFile(entry, '<p>Private</p>');
    let allowed = true;
    const originalReadFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, 'readFile').mockImplementationOnce(async (...args) => {
      const content = await originalReadFile(...args);
      allowed = false;
      return content;
    });
    await expect(packageHtmlFile(entry, () => {
      if (!allowed) throw new Error('Not found');
    })).rejects.toThrow('Not found');
  });

  test('cleans the archive when a referenced asset becomes hidden during compression', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'index.html');
    await writeFile(entry, '<img src="private.png">');
    await writeFile(path.join(root, 'private.png'), Buffer.from([1, 2, 3]));
    let allowed = true;
    let archiveRoot: string | undefined;
    const originalReadFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async (...args) => {
      const content = await originalReadFile(...args);
      if (String(args[0]).endsWith('share.zip')) {
        archiveRoot = path.dirname(String(args[0]));
        allowed = false;
      }
      return content;
    });
    await expect(packageHtmlFile(entry, filePath => {
      if (!allowed && path.basename(filePath) === 'private.png') throw new Error('Not found');
    })).rejects.toThrow('Not found');
    expect(archiveRoot).toBeDefined();
    expect(fs.existsSync(archiveRoot!)).toBe(false);
  });

  test('keeps missing-resource warnings when access checks are enabled', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'index.html');
    await writeFile(entry, '<img src="missing.png">');
    const packaged = await packageHtmlFile(entry, filePath => { fs.realpathSync(filePath); });
    expect(await getArchiveEntries(packaged.archivePath)).toEqual(['index.html']);
    expect(packaged.warnings).toContain('Missing referenced resource: missing.png');
  });

  test('packages only the dependency closure for an HTML file', async () => {
    const root = await createTempRoot();
    await writeFile(
      path.join(root, 'pond.html'),
      [
        '<!doctype html>',
        '<link rel="stylesheet" href="pond.css">',
        '<img src="frog.png">',
        '<script src="pond.js"></script>',
      ].join('\n'),
    );
    await writeFile(path.join(root, 'pond.css'), 'body { color: green; }');
    await writeFile(path.join(root, 'pond.js'), 'console.log("pond");');
    await writeFile(path.join(root, 'frog.png'), Buffer.from([1, 2, 3]));
    await writeFile(path.join(root, 'unrelated.md'), 'do not include');
    await writeFile(path.join(root, 'other.html'), '<p>do not include</p>');

    const packaged = await packageHtmlFile(path.join(root, 'pond.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(packaged.entryFile).toBe('pond.html');
    expect(entries).toEqual(['frog.png', 'pond.css', 'pond.html', 'pond.js']);
    expect(packaged.warnings).toEqual([]);
  });

  test('distinguishes escaped quotes in CSS text from real asset references', async () => {
    const root = await createTempRoot();
    const entry = path.join(root, 'index.html');
    await writeFile(entry, '<link rel="stylesheet" href="site.css">');
    await writeFile(path.join(root, 'site.css'), String.raw`
      p::before { content: "\"url(unused.png)\""; }
      h1::before { content: "\""; }
      body { background: url(logo.png); }
      h1::after { content: "end"; }
    `);
    await writeFile(path.join(root, 'logo.png'), Buffer.from([1]));
    await writeFile(path.join(root, 'unused.png'), Buffer.from([2]));

    const packaged = await packageHtmlFile(entry);
    expect(await getArchiveEntries(packaged.archivePath)).toEqual(['index.html', 'logo.png', 'site.css']);
  });

  test('recursively includes CSS imports and url dependencies', async () => {
    const root = await createTempRoot();
    await writeFile(
      path.join(root, 'index.html'),
      '<!doctype html><link rel="stylesheet" href="styles/main.css">',
    );
    await writeFile(
      path.join(root, 'styles/main.css'),
      '@import "./theme.css"; body { background: url("../assets/bg.png?v=1"); }',
    );
    await writeFile(
      path.join(root, 'styles/theme.css'),
      '@font-face { src: url("../assets/font.woff2#font"); }',
    );
    await writeFile(path.join(root, 'assets/bg.png'), Buffer.from([1]));
    await writeFile(path.join(root, 'assets/font.woff2'), Buffer.from([2]));

    const packaged = await packageHtmlFile(path.join(root, 'index.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(entries).toEqual([
      'assets/bg.png',
      'assets/font.woff2',
      'index.html',
      'styles/main.css',
      'styles/theme.css',
    ]);
  });

  test('supports referenced assets outside the HTML directory within the project boundary', async () => {
    const root = await createTempRoot();
    await writeFile(path.join(root, 'package.json'), '{"name":"fixture"}');
    await writeFile(
      path.join(root, 'pages/pond.html'),
      [
        '<!doctype html>',
        '<link rel="stylesheet" href="../assets/pond.css">',
        '<img src="../assets/fish.jpeg">',
      ].join('\n'),
    );
    await writeFile(path.join(root, 'assets/pond.css'), 'body { color: blue; }');
    await writeFile(path.join(root, 'assets/fish.jpeg'), Buffer.from([3]));
    await writeFile(path.join(root, 'notes.md'), 'do not include');

    const packaged = await packageHtmlFile(path.join(root, 'pages/pond.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(packaged.entryFile).toBe('pages/pond.html');
    expect(entries).toEqual(['assets/fish.jpeg', 'assets/pond.css', 'pages/pond.html']);
  });

  test('packages HTML files from cowork temp attachments without requiring referenced assets', async () => {
    const root = await createTempRoot();
    await writeFile(path.join(root, 'package.json'), '{"name":"fixture"}');
    const attachmentDir = path.join(root, '.cowork-temp/attachments/manual');
    await writeFile(
      path.join(attachmentDir, 'plan.html'),
      '<!doctype html><title>Plan</title><main>ready</main>',
    );

    const packaged = await packageHtmlFile(path.join(attachmentDir, 'plan.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(packaged.rootDir).toBe(attachmentDir);
    expect(packaged.entryFile).toBe('plan.html');
    expect(entries).toEqual(['plan.html']);
    expect(packaged.warnings).toEqual([]);
  });

  test('keeps cowork temp attachment shares scoped to the HTML directory', async () => {
    const root = await createTempRoot();
    await writeFile(path.join(root, 'package.json'), '{"name":"fixture"}');
    const attachmentDir = path.join(root, '.cowork-temp/attachments/manual');
    await writeFile(
      path.join(attachmentDir, 'plan.html'),
      [
        '<!doctype html>',
        '<link rel="stylesheet" href="plan.css">',
        '<a href="../../secret.md">secret</a>',
      ].join('\n'),
    );
    await writeFile(path.join(attachmentDir, 'plan.css'), 'body { color: #111; }');
    await writeFile(path.join(root, '.cowork-temp/secret.md'), 'private');

    const packaged = await packageHtmlFile(path.join(attachmentDir, 'plan.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(entries).toEqual(['plan.css', 'plan.html']);
    expect(packaged.warnings).toEqual([
      'Blocked referenced resource: ../../secret.md',
    ]);
  });

  test('blocks sensitive workspace directories even when referenced', async () => {
    const root = await createTempRoot();
    await writeFile(
      path.join(root, 'index.html'),
      [
        '<!doctype html>',
        '<a href="memory/day.md">memory</a>',
        '<script src=".openclaw/state.js"></script>',
        '<script src=".dsh/config.json"></script>',
      ].join('\n'),
    );
    await writeFile(path.join(root, 'memory/day.md'), 'private');
    await writeFile(path.join(root, '.openclaw/state.js'), 'console.log("private");');
    await writeFile(path.join(root, '.dsh/config.json'), '{"secret":"token"}');

    const packaged = await packageHtmlFile(path.join(root, 'index.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(entries).toEqual(['index.html']);
    expect(packaged.warnings).toEqual([
      'Blocked referenced resource: .dsh/config.json',
      'Blocked referenced resource: .openclaw/state.js',
      'Blocked referenced resource: memory/day.md',
    ]);
  });

  test('treats .dsh as a share boundary marker without leaking .dsh or parent files', async () => {
    const outerRoot = await createTempRoot();
    const projectRoot = path.join(outerRoot, 'workspace');
    await writeFile(path.join(outerRoot, 'outside.css'), 'body { color: red; }');
    await writeFile(path.join(projectRoot, '.dsh/profile.json'), '{"token":"secret"}');
    await writeFile(path.join(projectRoot, 'assets/theme.css'), 'body { color: teal; }');
    await writeFile(
      path.join(projectRoot, 'pages/demo.html'),
      [
        '<!doctype html>',
        '<link rel="stylesheet" href="../assets/theme.css">',
        '<link rel="stylesheet" href="../../outside.css">',
        '<a href="../.dsh/profile.json">profile</a>',
      ].join('\n'),
    );

    const packaged = await packageHtmlFile(path.join(projectRoot, 'pages/demo.html'));
    const entries = await getArchiveEntries(packaged.archivePath);

    expect(packaged.entryFile).toBe('pages/demo.html');
    expect(entries).toEqual(['assets/theme.css', 'pages/demo.html']);
    expect(packaged.warnings).toEqual([
      'Blocked referenced resource: ../../outside.css',
      'Blocked referenced resource: .dsh/profile.json',
    ]);
  });

  test('returns a structured failure when a referenced file exceeds the existing limit', async () => {
    const root = await createTempRoot();
    const assetPath = path.join(root, 'large.png');
    await writeFile(path.join(root, 'index.html'), '<img src="large.png">');
    await writeFile(assetPath, Buffer.from([0]));
    await fs.promises.truncate(assetPath, 10 * 1024 * 1024 + 1);

    await expect(packageHtmlFile(path.join(root, 'index.html'))).rejects.toMatchObject({
      code: HtmlShareErrorCode.TooLarge,
      failureKind: HtmlShareFailureKind.FileTooLarge,
      details: {
        fileName: 'large.png',
        limitBytes: 10 * 1024 * 1024,
        actualBytes: 10 * 1024 * 1024 + 1,
      },
    });
  });
});
