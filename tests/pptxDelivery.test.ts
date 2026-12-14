import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { build } from 'esbuild';
import { expect, test } from 'vitest';

import { finalizeCandidate, inspectDelivery, requireDelivery, workDirectory } from '../scripts/pptx/delivery';
import { publishNew } from '../scripts/pptx/files';
import { layoutPage } from '../scripts/pptx/layout';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { expandRecipe } from '../scripts/pptx/recipes';
import { TableFormat } from '../scripts/pptx/sources';
import { reviseMetric } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import {
  blocksLinkedUpdate, checkTableTotals, ReviewCode, reviewSlides,
} from '../src/renderer/services/office/slides/slidesReview';
import { create, descendants, el } from '../src/renderer/services/office/slides/slidesXml';
import { DecisionRisk, sentenceCount } from '../src/shared/pptCreation/decision';
import { MetricOp } from '../src/shared/pptCreation/metrics';

const picture = { width: 6, height: 8, png: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAICAIAAABVpBlvAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVR4nGNgcFJBR4NBCACnoxMhLZe6GQAAAABJRU5ErkJggg==', 'base64') };
const slides = [{ kind: Kind.Photo, title: '风景中的人', body: '按比例展示。', source: '摄影课',
  image: { asset: 'photo', alt: '海边' }, notes: '海面在画面下方。' }];
const shot = new Map([['photo', picture]]);
const gallery = preparePlan({ title: '摄影课', theme: Theme.Story, pages: slides });

test('the agent can measure a slide before anyone opens the lazy file editor', async () => {
  const result = await build({
    entryPoints: ['src/renderer/services/office/slides/slidesAgent.ts'],
    outdir: 'out', bundle: true, format: 'esm', platform: 'browser', packages: 'external',
    splitting: true, write: false, metafile: true,
  });
  const entry = Object.values(result.metafile.outputs).find(file => file.entryPoint?.endsWith('/slidesAgent.ts'));
  const bundle = entry?.cssBundle && resolve(entry.cssBundle);
  expect(bundle).toBeTruthy();
  const css = result.outputFiles.find(file => file.path === bundle)?.text;
  expect(css).toMatch(/\.lobster-slide-shape\s*\{[^}]*position:\s*absolute/);
  expect(css).toMatch(/\.lobster-slide-text\s*\{[^}]*display:\s*flex/);
});

test('unique attempts coexist and cannot overwrite a user destination', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'slide-output-'));
  try {
    const dest = join(parent, 'final.pptx');
    await writeFile(dest, 'keep me');
    const jobs = await Promise.all(Array.from({ length: 4 }, () => workDirectory(parent)));
    expect(new Set(jobs.map(j => j.folder)).size).toBe(4);
    for (const job of jobs) {
      expect(job.guidance).toContain('check FILE');
      expect(dirname(job.preview)).toBe(job.folder);
      expect(await readdir(job.folder)).toEqual([]);
    }
    await expect(publishNew(dest, Buffer.from('candidate'))).rejects.toThrow();
    expect(await readFile(dest, 'utf8')).toBe('keep me');
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test('an unbound draft can be cleaned in memory without rewriting the source or losing image credit', async () => {
  const frame = layoutPage(gallery, 0, shot);
  expect(frame.photo?.box).toMatchObject({ w: 405, h: 540 });
  expect(frame.text.every(t => t.x + t.w <= frame.photo!.box.x)).toBe(true);
  const source = openPresentation((await createPresentation(gallery, shot)).bytes);
  const doc = source.edit(slideRefs(source)[0].part);
  const meta = el(descendants(doc, 'p:pic')[0], 'p:nvPicPr', 'p:cNvPr')!;
  meta.setAttribute('descr', 'file:///private/something/photo.jpg');
  meta.setAttribute('title', '海岸');
  const ids = descendants(doc, 'p:cNvPr');
  ids[2].setAttribute('id', ids[1].getAttribute('id')!);
  const original = source.toBytes();
  expect(finalizeCandidate(original).bytes).toBe(original);
  expect(inspectDelivery(openPresentation(original))).toMatchObject({ blocked: true });
  const corrected = finalizeCandidate(original, true);
  const clean = openPresentation(corrected.bytes);
  expect(inspectDelivery(clean, { expect: ['1:picture'], pages: '1', notes: '2' }).blocked).toBe(false);
  expect(corrected.removedPathCount).toBe(1);
  const after = descendants(clean.xml(slideRefs(clean)[0].part), 'p:cNvPr');
  expect(new Set(after.map(n => n.getAttribute('id'))).size).toBe(after.length);
  expect(after.some(n => n.getAttribute('title') === '海岸')).toBe(true);
  expect(readSlides(clean).slides[0].shapes.map(s => s.text)).toContain('摄影课');
  expect(inspectDelivery(openPresentation(original)).blocked).toBe(true);
  doc.documentElement.appendChild(create(doc, 'p:timing'));
  expect(() => finalizeCandidate(source.toBytes(), true)).toThrow('Ambiguous');
});

test('page and note requirements inspect actual slides and reject absent or wrong objects', async () => {
  const deck = await createPresentation(preparePlan({ title: '笔记', pages: [
    { kind: Kind.Section, title: '预习', notes: '先看第一幅。再看第二幅。最后请说理由。' },
    { kind: Kind.Section, title: '练习' },
  ] }));
  const result = inspectDelivery(openPresentation(deck.bytes), { pages: '3', notes: '2', expect: ['1:picture:2', '2:flow', '4:chart'] });
  expect(result.missing).toHaveLength(6);
  expect(result.readback).toMatchObject({
    widthPt: 960, heightPt: 540, embeddedXlsx: 0,
    pages: [{ slide: 1, notes: 3, picture: 0 }, { slide: 2, notes: 0, flow: 0 }],
  });
  expect(JSON.stringify(result.readback)).not.toContain('预习');
  const { readback } = inspectDelivery(openPresentation(deck.bytes), { readPage: '2' });
  expect(readback.page?.slide).toBe(2);
  expect(JSON.stringify(readback)).toContain('练习');
  expect(JSON.stringify(readback)).not.toContain('第二幅');
  for (const readPage of ['0', '1,2', '3']) expect(() => inspectDelivery(openPresentation(deck.bytes), { readPage })).toThrow('--read-page');
  expect(result.blocked).toBe(true);
  expect(() => requireDelivery(deck.bytes, { notes: '2' })).toThrow('Not published');
  expect(() => requireDelivery(deck.bytes, { expect: ['1:fake'] })).toThrow('expect');
  expect(() => requireDelivery(deck.bytes, { pages: '0' })).toThrow('positive integer');
  expect(sentenceCount('先判断“有没有货？”。取 3.2 千克。\n资料依据  表一 第3行')).toBe(2);
  expect(sentenceCount('First, check 8.4 tons. Then verify the order.')).toBe(2);
});

function linked(title: string, notes?: string) {
  return preparePlan({ title: '日目标', metrics: {
    produced: { value: 60, label: '产量' }, planned: { value: 55, label: '计划' },
    rate: { op: MetricOp.Share, inputs: ['produced', 'planned'], label: '达成率' },
  }, pages: [{ kind: Kind.Table, title, notes, rows: [['计划', '产量'], ['{{planned}}', '{{produced}}']] }] });
}
test('a fixed conclusion beside a changed rate pauses the entire revision, including text in notes', async () => {
  const { bytes } = await createPresentation(linked('完成 {{rate|rate}}，已经达标', '已达标，完成率 {{rate|rate}}。'));
  const change = { key: 'produced', expectedValue: 60, value: 40 };
  const report = reviewSlides(openPresentation(bytes), change);
  expect(blocksLinkedUpdate(report)).toBe(true);
  expect(report.metrics?.risks?.map(r => r.code)).toEqual([DecisionRisk.Target, DecisionRisk.Target]);
  expect(report.issues).toContainEqual(expect.objectContaining({ code: ReviewCode.FixedDecision, slide: 1 }));
  expect(() => reviseMetric(bytes, change)).toThrow('fixed conclusion');
  expect(() => finalizeCandidate(bytes, true)).toThrow('linked');
  expect(reviewSlides(openPresentation(bytes)).metrics!.inputs[0].value).toBe(55);
  const separate = await createPresentation(linked('完成 {{rate|rate}}。另一工序已达标'));
  expect(reviseMetric(separate.bytes, change).changes.length).toBeGreaterThan(1);
});

test('declared point-in-time figures are excluded, attainment is recomputed and missing data stays unchecked', () => {
  const rows = [['期间', '目标', '实际', '实际－目标', '达成率', '时点·在岗'],
    ['早', '0', '0', '0', '不可比', '5'], ['晚', '6', '4', '-2', '66.7%', '6'], ['合计', '6', '4', '-2', '66.7%', '—']];
  expect(checkTableTotals(rows)).toEqual({ skipped: 0, columns: 9, mismatches: [] });
  rows[2][4] = '75%';
  rows[1][3] = '+1';
  expect(checkTableTotals(rows).mismatches).toEqual([4, 5]);
  rows[2][2] = '待补';
  expect(checkTableTotals(rows).skipped).toBeGreaterThan(0);
});

test('checks each documented planning example against its own unrelated source and validates real objects', async () => {
  const guide = await readFile('SKILLs/pptx/briefs.md', 'utf8');
  const plans = [...guide.matchAll(/```json\n([\s\S]+?)\n```/g)].map(match => JSON.parse(match[1]));
  const memo = guide.match(/```text\n([\s\S]+?)\n```/)![1];
  const documents = new Map([['brief', Buffer.from(memo)]]);
  const csv = '仓库,月份,出库,计划,车数\n南仓,三月,560,540,20\n南仓,一月,300,340,17\n南仓,二月,400,390,18';
  const data = new Map([['data', { format: TableFormat.Csv, bytes: Buffer.from(csv) }]]);
  const cases = [
    preparePlan(expandRecipe(plans[0]), data), preparePlan(expandRecipe(plans[1], documents), undefined, undefined, documents),
    preparePlan({ title: '寄送', theme: Theme.Lesson, pages: [plans[2]] }),
  ];
  for (const [i, plan] of cases.entries()) {
    const { bytes } = await createPresentation(plan);
    const checked = requireDelivery(bytes, { notes: '2', expect: [['3:chart', '4:table'], ['2:table', '3:table'], ['1:flow:7']][i] });
    expect(checked.blocked).toBe(false);
    expect(checked.report.issueCount).toBe(0);
    expect(checked.readback.embeddedXlsx).toBe(i === 0 ? 1 : 0);
    if (i === 0) {
      const { readback } = inspectDelivery(openPresentation(bytes), { readPage: '3' });
      expect(readback.pages[2].chart).toBe(1);
      expect(readback.page?.shapes.some(shape => shape.chart?.some(series => series.points.some(p => p.value === 560)))).toBe(true);
    } else if (i === 1) {
      const { readback } = inspectDelivery(openPresentation(bytes), { readPage: '2' });
      expect(readback.page?.shapes.some(shape => shape.table?.flat().includes('11,500'))).toBe(true);
    } else expect(checked.readback.pages[0].flow).toBe(7);
  }
});
