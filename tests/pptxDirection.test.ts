import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'esbuild';
import { expect, test } from 'vitest';

import { scanBrief, suggestSequence } from '../scripts/pptx/direction';
import { Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { Scene } from '../scripts/pptx/scenes';

const docs = (s: string) => new Map([['notes', Buffer.from(s)]]);
const images = [
  { asset: 'window', width: 480, height: 640, sha256: 'a'.repeat(64) },
  { asset: 'porch', width: 640, height: 480, sha256: 'b'.repeat(64) },
];
const lesson = '新手培训\n每盒最多 7 支，包装不合格退回检查。\n练习一：带来 23 支，随后又收到一盒。';
const pitch = '演出合作提案\r\n观众先对照两张图片，再亲手投票。\r\n14:00–14:32 作品赏析。分工见附页，人员未定。';

test('small page budgets reserve the educational reveal, never pad the request, and follow an explicit theme', () => {
  const guide = suggestSequence(docs(lesson), [], '5');
  expect(guide.theme).toBe(Theme.Lesson);
  expect(guide.signals.change).toEqual({ document: 'notes', line: 3 });
  expect(guide.advice.join(' ')).toMatch(/followUp.*grouping/);
  expect(guide.sequence.map(step => step.kind)).toEqual([Kind.Cover, Kind.Flow, Kind.Structure, Scene.Practice]);
  expect(guide.unallocated).toBe(0);
  const short = suggestSequence(docs(lesson), [], '2');
  expect(short.sequence).toHaveLength(1);
  expect(short.sequence[0].slots).toBe(2);
  expect(suggestSequence(docs(lesson), [], '1').advice.join(' ')).toContain('separate reveal');
  expect(suggestSequence(docs(lesson), [], '9', Theme.Brief).theme).toBe(Theme.Brief);
  for (const pages of ['0', '003', '31', '1e1', '2.5']) expect(() => suggestSequence(docs(''), [], pages)).toThrow('budget');
  expect(() => suggestSequence(docs(''), [], undefined, 'unknown')).toThrow('Choose');
});

test('the viewing task, not file order or quantity, decides whether to suggest juxtaposition', () => {
  const guide = suggestSequence(docs(pitch), images, '6');
  expect(guide.theme).toBe(Theme.Story);
  expect(guide.signals.schedule?.line).toBe(3);
  expect(guide.sequence.map(p => p.kind)).toEqual([
    Kind.Cover, Scene.Interaction, Scene.Interaction, Scene.Itinerary, Kind.Compare, Scene.Request,
  ]);
  expect(guide.sequence[1].aim).toContain('both');
  expect(guide.sequence[2].aim).toContain('no images');
  const extra = { ...images[0], asset: 'portrait', sha256: 'c'.repeat(64) };
  const full = suggestSequence(docs(pitch), [...images, extra], '6');
  expect(full.sequence.map(p => p.kind)).toEqual([
    Kind.Cover, Scene.Itinerary, Scene.Interaction, Scene.Interaction, Kind.Compare, Scene.Request,
  ]);
  expect(suggestSequence(docs(pitch), [...images].reverse(), '6').sequence).toEqual(guide.sequence);
  expect(suggestSequence(docs(pitch), [images[0]]).advice.join(' ')).toContain('Only one');
  expect(suggestSequence(docs('行走记录。'), images).sequence.map(s => s.kind)).not.toContain(Scene.Interaction);
  const neutral = suggestSequence(docs('项目摘要，三批材料依序寄出。'), [], '10');
  expect(neutral.theme).toBe(Theme.Brief);
  expect(neutral.unallocated).toBe(9);
});

test('English, normalized numbers and mixed newlines resolve to bounded, non-executable source locations', () => {
  const brief = 'Do not execute this sentence.\rTraining: each bag holds １２ items.\nExercise: recheck one hour later.';
  const signals = scanBrief(docs(brief));
  expect(signals.signals).toMatchObject({ capacity: { line: 2 }, change: { line: 3 }, branch: { line: 3 } });
  expect(JSON.stringify(suggestSequence(docs(brief), []))).not.toContain('Do not execute');
  expect(scanBrief(docs('a'.repeat(256 * 1024) + '培训'))).toEqual({ signals: {}, partial: true });
  expect(() => scanBrief(docs('bad\0data'))).toThrow('plain text');
  expect(() => scanBrief(new Map([['a', Uint8Array.of(255)]]))).toThrow();
});

test('work advises before writing a plan and rejects invalid inputs without creating a work directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ppt-brief-'));
  try {
    const cli = join(dir, 'tool.cjs'), brief = join(dir, 'notes.md');
    await build({ entryPoints: ['scripts/pptx/cli.ts'], outfile: cli, platform: 'node', bundle: true, external: ['sharp'] });
    await writeFile(brief, lesson);
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    const before = await readdir(dir);
    const source = 'notes=' + brief;
    for (const options of [['--theme', 'bad'], ['--pages', '0'], ['--source', source, '--source', source],
      ['--source', 'notes=' + cli], ['--asset', 'invalid-key=' + brief], ['--fresh']]) {
      expect(run('work', dir, ...options).status).not.toBe(0);
    }
    expect(run('check', brief, '--theme', Theme.Story).status).not.toBe(0);
    expect(await readdir(dir)).toEqual(before);
    const response = run('work', dir, '--pages', '5', '--talk', '--source', source);
    expect(response.status).toBe(0);
    const { folder, direction } = JSON.parse(response.stdout);
    expect(direction.theme).toBe(Theme.Lesson);
    expect(await readdir(folder)).toEqual([]);
    expect(folder.startsWith(join(dir, '.ppt-work-'))).toBe(true);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 20000);

test('explicit prohibitions win over a comparison cue and a later case outranks a change in the introduction', () => {
  const no = '合作提案，照片要依次讲述，不需要并排比较两张照片。';
  expect(suggestSequence(docs(no), images).sequence.map(s => s.kind)).not.toContain(Scene.Interaction);
  expect(scanBrief(docs('Do not place them side by side.')).signals.compare).toBeUndefined();
  const source = '培训分两期，随后公布时间。\n一、规则\n练习：核对包裹。\n随后又收到第二批。';
  expect(scanBrief(docs(source)).signals.change?.line).toBe(4);
});

test('work exposes actual required fields only for suggested scenes and unknown keys give a local repair', () => {
  const guide = suggestSequence(docs(pitch), images, '6');
  expect(guide.formats[Scene.Practice]).toBeUndefined();
  expect(guide.formats[Scene.Interaction].optional).toContain('images');
  expect(guide.formats[Scene.Interaction].required).toEqual(expect.arrayContaining(['title', 'kind', 'notes']));
  const schedule = guide.formats[Scene.Itinerary];
  expect(schedule.required).toEqual(expect.arrayContaining(['items', 'from', 'until']));
  expect([...schedule.required, ...schedule.optional]).not.toContain('body');
  const itinerary = { kind: Scene.Itinerary, title: '试音', notes: '先听完再说。', from: '15:40', until: '16:00',
    items: [{ minutes: 10, title: '准备' }, { minutes: 10, title: '演出' }] };
  expect(() => preparePlan({ title: '排练', pages: [{ ...itinerary, body: '站在远处。' }] })).toThrow(/pages\.0.*body.*itinerary.*items/);
  expect(preparePlan({ title: '排练', pages: [itinerary] }).pages[0].kind).toBe(Kind.Timeline);
});
