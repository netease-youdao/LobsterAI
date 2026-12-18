import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { layoutPage } from '../scripts/pptx/layout';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, Kind, preparePlan } from '../scripts/pptx/plan';
import { proofStage, reflowPlan } from '../scripts/pptx/reflow';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const title = '让孩子自己挑一本书';
const decision = { kind: Kind.Decision, title: '本月达标', focus: '404', caption: '合计',
  body: '累计目标 410 万单，实际低于目标 6 万单。' };
const overflow = { slide: 2, overflow: ['5'], placeholders: [], charts: 0, images: 0, tables: 0 };

test('prefers a single-line heading over a last line with one glyph and never inserts breaks in source text', () => {
  const page = { kind: Kind.Photo, title, image: { asset: 'book', alt: '共读' }, arrangement: Arrangement.Side };
  const plan = preparePlan({ title, pages: [page] });
  const frame = layoutPage(plan, 0, new Map([['book', { width: 300, height: 240, png: Buffer.alloc(0) }]]));
  expect(frame.text.find(e => e.name === 'title')).toMatchObject({ value: title, size: 34 });
  expect(() => layoutPage(preparePlan({ title, pages: [{ kind: Kind.Cover, title: '甲\n乙\n丙' }] }), 0, new Map())).toThrow('title');
});

test('deduplicates font variants, retries only the overflowing slide and exhausts its ranked alternatives', async () => {
  const plan = preparePlan({ title, pages: [{ ...decision }, { ...decision }] });
  const start = await createPresentation(plan);
  const next = reflowPlan(plan, new Map(), start);
  expect(await next([{ ...overflow, placeholders: ['1'] }])).toBeUndefined();
  expect(await next([{ ...overflow, overflow: [] }])).toBeUndefined();
  const after = await next([overflow, overflow]);
  expect(after?.replaced).toEqual([2]);
  expect(after?.layouts[0]).toEqual(start.layouts[0]);
  expect(after?.layouts[1]).toEqual({ slide: 2, attempts: 2, arrangement: Arrangement.Stack });
  const summary = (file: Uint8Array) => readSlides(openPresentation(file)).slides;
  expect(summary(after!.bytes)[0]).toEqual(summary(start.bytes)[0]);
  expect(summary(after!.bytes)[1].shapes.find(s => s.name === 'body')?.text).toEqual(decision.body);
  expect(await next([overflow])).toBeUndefined();
});

test('a single locked failure blocks partial retries, including with a clean alternative on another page', async () => {
  const plan = preparePlan({ title, pages: [{ ...decision, arrangement: Arrangement.Side }, decision] });
  const next = reflowPlan(plan, new Map(), await createPresentation(plan));
  expect(await next([overflow, { ...overflow, slide: 1 }])).toBeUndefined();
  expect((await next([overflow]))?.replaced).toEqual([2]);
});

test('retires discarded attempts privately, never adopts a preexisting folder, and keeps the final preview', async () => {
  const folder = join(await mkdtemp(join(tmpdir(), 'ppt-reflow-')), 'reading');
  const stage = await proofStage(folder);
  const save = async (body: string) => {
    await mkdir(stage.folder!);
    await writeFile(join(stage.folder!, '01.png'), body);
  };
  try {
    await save('discard');
    await stage.clear!();
    await save('ready');
    await writeFile(join(stage.folder!, 'index.html'), 'ready');
    await stage.publish!();
    await expect(stage.publish!()).rejects.toMatchObject({ code: 'EEXIST' });
  } finally { await stage.dispose!(); }
  expect(await readFile(join(folder, '01.png'), 'utf8')).toBe('ready');
});

test('rolls back an uncommitted reading copy and preserves user replacements and manual edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ppt-revision-'));
  const folder = join(root, 'reading');
  const stage = await proofStage(folder);
  try {
    await mkdir(stage.folder!);
    for (const name of ['01.png', '02.png', '03.png', 'index.html']) await writeFile(join(stage.folder!, name), 'draft');
    await expect(stage.publish(async () => { throw new Error('source changed'); })).rejects.toThrow('source changed');
    await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stage.publish(async () => {
      await writeFile(join(folder, '01.png'), 'hand edited');
      await writeFile(join(root, 'new.png'), 'other');
      await rename(join(root, 'new.png'), join(folder, '02.png'));
      await writeFile(join(folder, 'notes.txt'), 'my annotations');
      throw new Error('output already exists');
    })).rejects.toThrow('output already exists');
    expect((await readdir(folder)).sort()).toEqual(['01.png', '02.png', 'notes.txt']);
    expect(await readFile(join(folder, '01.png'), 'utf8')).toBe('hand edited');
    expect(await readFile(join(folder, '02.png'), 'utf8')).toBe('other');
    const noFiles = await proofStage(undefined);
    await expect(noFiles.publish(async () => { throw new Error('no output'); })).rejects.toThrow('no output');
  } finally {
    await stage.dispose?.();
    await rm(root, { recursive: true, force: true });
  }
});
