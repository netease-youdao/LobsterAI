import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { JobInputs, pageFingerprint, prepareJob } from '../scripts/pptx/jobs';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { applySlidesEdits } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';

async function setup() {
  const tmp = await mkdtemp(join(tmpdir(), 'ppt-jobs-'));
  const input = join(tmp, 'source.txt'), original = Buffer.from('确认过的资料');
  await writeFile(input, original);
  const inputs = new JobInputs();
  await inputs.read(input);
  const output = join(tmp, 'result.pptx');
  const folder = join(tmp, 'private');
  const begin = (preview?: string) => prepareJob(folder, output, inputs, {}, preview);
  return { input, inputs, original, output, folder, begin };
}
const generate = async () => (await createPresentation(preparePlan({ title: '讲座', pages: [
  { kind: Kind.Cover, title: '气象入门' }, { kind: Kind.Closing, title: '如何判断是否下雨' },
] }))).bytes;

test('handles interruption, race and lost response without double publication and refuses a later unrelated file', async () => {
  const { begin, input, original, output } = await setup();
  const job = await begin();
  expect(await job.recovered()).toBeUndefined();
  const bytes = await generate();
  const race = await Promise.all([job.publish(bytes), (await begin()).publish(bytes)]);
  expect(race.filter(r => !r.recovered)).toHaveLength(1);
  expect(await (await begin()).recovered()).toMatchObject({ request: job.request, recovered: true });
  expect(await readFile(input)).toEqual(original);
  expect(await readFile(output)).toEqual(Buffer.from(bytes));
  await writeFile(output, '后来手改的版本');
  await expect((await begin()).recovered()).rejects.toThrow('does not match');
  expect(await readFile(output, 'utf8')).toBe('后来手改的版本');
});

test('requires a fresh preview after an input changes between read and publication', async () => {
  const { begin, input, output } = await setup();
  const job = await begin();
  await writeFile(input, '第二版资料');
  await expect(job.publish(Buffer.of(42))).rejects.toThrow('Source changed');
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('resumes a completed preview before document publication and checks the whole receipt on later runs', async () => {
  const { begin, inputs, output } = await setup();
  const dest = output + '.preview', bytes = await generate();
  const stage = async (pdf: string) => {
    const job = await begin(dest);
    await mkdir(job.stage!);
    await writeFile(join(job.stage!, '01.png'), 'page');
    await writeFile(join(job.stage!, 'index.html'), 'index');
    await writeFile(join(job.stage!, 'reading.pdf'), pdf);
    return job;
  };
  const first = await stage('first-pdf');
  const checks = vi.spyOn(inputs, 'recheck').mockResolvedValueOnce().mockRejectedValueOnce(new Error('interrupted'));
  await expect(first.publish(bytes)).rejects.toThrow('interrupted');
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  await first.cleanup();
  checks.mockRestore();
  const retry = await stage('new-pdf-time');
  await retry.publish(bytes);
  await retry.cleanup();
  expect(await readFile(join(dest, 'reading.pdf'), 'utf8')).toBe('first-pdf');
  expect(await (await begin(dest)).recovered()).toMatchObject({ recovered: true });
  await writeFile(join(dest, '01.png'), 'manual');
  await expect((await begin(dest)).recovered()).rejects.toThrow('previews changed');
  expect(await readFile(join(dest, '01.png'), 'utf8')).toBe('manual');
});

test('never takes over an unrelated preview folder, including an empty one', async () => {
  const { begin, output } = await setup();
  const dest = output + '.preview';
  await mkdir(dest);
  const job = await begin(dest);
  await expect(job.publish(Buffer.of(42))).rejects.toThrow('new preview directory');
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('reuses an unchanged raster across restarts, but never a page whose layout or measurements changed', async () => {
  const { begin } = await setup();
  const job = await begin();
  const pkg = openPresentation(await generate());
  const cover = pageFingerprint(pkg, 0, 'v1'), body = pageFingerprint(pkg, 1, 'v1');
  const check = { slide: 1, charts: 0, images: 0, tables: 0, overflow: [], placeholders: [] };
  const content = Buffer.of(1, 2, 3);
  await job.storePreview(cover, check, content);
  const later = await begin();
  expect(await later.readPreview(cover, check)).toEqual(content);
  expect(await later.readPreview(cover, { ...check, images: 1 })).toBeUndefined();
  expect(await later.readPreview(pageFingerprint(pkg, 0, 'v2'), check)).toBeUndefined();
  pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetNotes, slide: 1, text: '新的开场提示' },
    { type: Edit.SetText, slide: 2, shape: '2', text: '观察记录' },
  ]));
  expect(pageFingerprint(pkg, 0, 'v1')).toBe(cover);
  expect(pageFingerprint(pkg, 1, 'v1')).not.toBe(body);
});
