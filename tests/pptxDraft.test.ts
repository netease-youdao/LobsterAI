import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';
import { expect, test } from 'vitest';

import { inspectDelivery, requireDelivery } from '../scripts/pptx/delivery';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { sha256 } from '../scripts/pptx/revisions';

const page = { kind: Kind.Cover, title: '试讲', notes: '先介绍练习要求。' };

test('readback is optional, bounded and never returns a misleading partial summary', async () => {
  const plan = preparePlan({ title: page.title, pages: Array.from({ length: 8 }, () => ({ ...page, notes: '备课'.repeat(1550) })) });
  const { bytes } = await createPresentation(plan);
  const pkg = openPresentation(bytes);
  expect(inspectDelivery(pkg).readback.content).toBeUndefined();
  expect(inspectDelivery(pkg, { content: true }).readback.content?.slides).toBeUndefined();
  expect(inspectDelivery(pkg, { content: true }).readback.content?.omitted).toContain('64 KiB');
  expect(inspectDelivery(pkg, { readPage: '5' }).readback.page?.notes).toBe('备课'.repeat(1550));
  expect(() => requireDelivery(bytes, { content: true, readPage: '5' })).toThrow('either');
});

test('CLI binds publication to the reviewed bytes and rejects a changed candidate before opening a renderer', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'ppt-review-'));
  try {
    const cli = join(folder, 'presentation.cjs');
    await build({ entryPoints: ['scripts/pptx/cli.ts'], outfile: cli, platform: 'node', bundle: true, external: ['sharp'] });
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: folder,
      env: { ...process.env, NODE_PATH: resolve('node_modules') } });
    const { bytes } = await createPresentation(preparePlan({ title: page.title, pages: [page] }));
    const input = join(folder, 'reviewed.pptx'), output = join(folder, 'published.pptx');
    await writeFile(input, bytes);
    const result = run('check', input, '--content');
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ sha256: sha256(bytes), readback: { content: { slides: [{ notes: page.notes }] } } });
    for (const args of [['--sha256', 'a'.repeat(64)], ['--sha256', 'bad'], ['--fresh', '--sha256', sha256(bytes)], ['--sha256=']]) {
      const blocked = run('deliver', input, output, ...args);
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr + blocked.stdout).toMatch(/changed after review|sha256/);
    }
    expect(run('draft', input, folder, '--preview', join(folder, 'pages')).status).not.toBe(0);
    for (const flags of [['--template-copy'], ['--style', input], ['--asset', 'x=' + input], ['--sha256', sha256(bytes)]]) {
      const rejected = run('draft', input, folder, '--fresh', ...flags);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toMatch(/Use work|Use --sha256/);
    }
    expect(run('check', input, '--visual', '--read-page', '1').status).not.toBe(0);
    expect(run('check', input, '--visual').status).toBe(0);
    const visual = JSON.parse(run('work', folder, '--visual').stdout);
    expect(visual.research).toEqual(join(visual.folder, 'research'));
    expect(visual.images).toEqual(join(visual.folder, 'images'));
    expect(visual.checkpoint).toEqual(join(visual.folder, 'base.pptx'));
    expect(visual.guidance).toContain('official product visuals');
    expect(visual.guidance).toContain('without user consent');
    expect(visual.guidance).toContain('contact FOLDER images/a.jpg');
    expect((await readdir(visual.folder)).sort()).toEqual(['images', 'research']);
    const guide = await readFile('SKILLs/pptx/visual.md', 'utf8');
    const outline = guide.match(/\x60{3}json\n([^\x60]+)\x60{3}/)![1];
    await writeFile(visual.plan, outline);
    const saved = run('create', visual.plan, visual.checkpoint);
    expect(saved.status, saved.stderr).toBe(0);
    const checkpoint = await readFile(visual.checkpoint);
    expect(sha256(checkpoint)).toBe(JSON.parse(saved.stdout).sha256);
    expect(requireDelivery(checkpoint).readback.pages).toHaveLength(4);
    expect(await readdir(visual.folder)).not.toContain('draft.pptx');
    expect(run('work', folder, '--visual', '--template', input).status).not.toBe(0);
    expect(run('contact', visual.folder, ...Array(13).fill(input)).stderr).toContain('1–12');
    expect(await readdir(folder)).not.toContain('published.pptx');
    expect(sha256(await readFile(input))).toBe(sha256(bytes));
  } finally { await rm(folder, { force: true, recursive: true }); }
}, 30000);
