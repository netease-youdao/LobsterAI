import { beforeAll, expect, test } from 'vitest';

import { applyBrand } from '../scripts/pptx/brand';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { prepareTemplate } from '../scripts/pptx/template';
import { digest, inspectTemplate } from '../scripts/pptx/templateInventory';
import { testNativeEdits } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { layoutOf, masterOf, slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { findShape, slideTree } from '../src/renderer/services/office/slides/slidesShapes';
import { descendants } from '../src/renderer/services/office/slides/slidesXml';
import { reviewPlan } from './fixtures/pptNativePilot';

const old = '样例客户王某';
const title = '展位安排';
const rows = [['位置', '数量', '期限', '交付'], ...Array.from({ length: 9 }, (_, i) => ['开架区' + (i + 1), String(i + 1), '全天', '展柜'])];
const table = { kind: Kind.Table, title, rows };
const short = { ...table, title: old, rows: rows.slice(0, 7), notes: '内部备注' + old, source: '自有品牌' };
const long = { ...short, rows };
let donor: Uint8Array;
let inventory: ReturnType<typeof inspectTemplate>['inventory'];
const mapping = (slide: number) => {
  const { slots } = inventory.pages[slide - 1];
  const id = (role: string) => slots.find(s => s.role === role)!.id;
  return { kind: Kind.Table, from: slide, slots: { title: id('title'), table: id('table') } };
};
function template(pages: number[], keep: string[] = []) {
  return prepareTemplate(donor, { sha256: inventory.sha256, reviewed: true, allowDefaults: true, keep, layouts: pages.map(mapping) });
}

beforeAll(async () => {
  const pilot = reviewPlan();
  const plan = preparePlan({ ...pilot, pagination: { allowSplit: false, maxRows: 9 }, pages: [short, long, ...pilot.pages] });
  const original = openPresentation((await createPresentation(plan)).bytes);
  const refs = slideRefs(original);
  original.edit(refs[2].part).documentElement.setAttribute('show', '0');
  const shape = descendants(original.edit(refs[0].part), 'p:cNvPr')[1];
  shape.setAttribute('descr', old);
  const master = masterOf(original, layoutOf(original, refs[0].part)!)!;
  const doc = original.edit(master);
  const logo = doc.importNode(findShape(slideTree(original.xml(refs[0].part)), '3'), true) as Element;
  const tag = descendants(logo, 'p:cNvPr')[0];
  tag.setAttribute('id', '113');
  tag.setAttribute('name', old);
  tag.setAttribute('descr', old);
  descendants(logo, 'a:t')[0].textContent = '品牌字样';
  slideTree(doc).appendChild(logo);
  original.put('ppt/comments/comment1.xml', '<comments>' + old + '</comments>', 'application/xml');
  original.put('docProps/custom.xml', '<metadata>' + old + '</metadata>', 'application/xml');
  original.put('ppt/media/unrelated.png', Buffer.from(old), 'image/png');
  donor = original.toBytes();
  inventory = inspectTemplate(donor).inventory;
});

test('reports real capacity, font and protected content without leaking the sample into the reuse record', () => {
  expect(JSON.stringify(inventory)).not.toContain(old);
  expect(inventory.pages[0].slots.find(s => s.role === 'table')).toMatchObject({ rows: 6, columns: 4 });
  expect(inventory.pages[0].slots.find(s => s.role === 'title')!.style!.size).toBeGreaterThan(20);
  expect(inventory.audit).toMatchObject({ workbooks: 2, media: 1, hidden: 1, comments: 1 });
  expect(inventory.audit.fixed[0]).toMatch(/^M\d+\/113$/);
});

test('tries the larger authorized page first and keeps only the approved master decoration', async () => {
  const original = Buffer.from(donor);
  const donorTemplate = template([1, 2], inventory.audit.fixed);
  const plan = preparePlan({ title, pages: [table], pagination: { allowSplit: true, exactPages: 1 } }, new Map(), donorTemplate.capacity);
  const native = await createPresentation(plan, new Map(), donorTemplate.transform);
  const styled = await applyBrand(native.bytes, donorTemplate);
  expect(styled.brand.template?.pages).toEqual([{ slide: 1, from: 2 }]);
  const pkg = openPresentation(styled.bytes);
  const types = new TextDecoder().decode(pkg.bytes('[Content_Types].xml'));
  expect(types).toContain('<Override PartName="/ppt/slideMasters/slideMaster2.xml"');
  expect(types).not.toContain('<ct:Override');
  expect(new TextDecoder().decode(pkg.bytes('ppt/slideMasters/_rels/slideMaster2.xml.rels'))).not.toContain('<rel:Relationship');
  const text = pkg.parts.map(part => new TextDecoder().decode(pkg.bytes(part))).join(' ');
  expect(text).toContain('品牌字样');
  for (const sensitive of [old, '内部备注', '门店订单', '自有品牌']) expect(text).not.toContain(sensitive);
  expect(pkg.parts.filter(p => /(?:embeddings|comments|charts|unrelated)/.test(p))).toEqual([]);
  expect(readSlides(pkg).slides[0].shapes.find(s => s.table)!.table).toEqual(rows);
  expect(testNativeEdits(styled.bytes).table).toBe(1);
  expect(Buffer.from(donor)).toEqual(original);
});

test('splits nine rows across two six-row slots, repeats headings and fails closed with exact page count', async () => {
  const source = template([1]);
  const input = { title, pages: [table], pagination: { allowSplit: true } };
  const plan = preparePlan(input, new Map(), source.capacity);
  expect(plan.splits).toEqual([{ page: 1, rows: 9, capacity: 6, parts: 2 }]);
  const deck = await applyBrand((await createPresentation(plan, new Map(), source.transform)).bytes, source);
  const pages = readSlides(openPresentation(deck.bytes)).slides.map(p => p.shapes.find(s => s.table)!.table!);
  for (const grid of pages) expect(grid[0]).toEqual(rows[0]);
  expect(pages.flatMap(grid => grid.slice(1))).toEqual(rows.slice(1));
  expect(() => preparePlan({ ...input, pagination: { allowSplit: true, exactPages: 1 } }, new Map(), source.capacity)).toThrow('3 rows');
  expect(() => prepareTemplate(donor, { reviewed: true, layouts: [mapping(1)], sha256: 'a'.repeat(64) })).toThrow('changed');
  expect(() => prepareTemplate(donor, { reviewed: true, layouts: [{ ...mapping(1), from: 3 }], sha256: inventory.sha256 })).toThrow('visible');
  expect(() => template([1], ['S1/2'])).toThrow('protected');
});

test('a strict profile identifies the missing page number without revealing old text', async () => {
  const source = prepareTemplate(donor, { reviewed: true, sha256: inventory.sha256, layouts: [mapping(2)] });
  const plan = preparePlan({ title, pages: [table] }, new Map(), source.capacity);
  await expect(createPresentation(plan, new Map(), source.transform)).rejects.toThrow('template page 2 — missing text slot page-number');
});

test('an approved single-page cover retains the slide XML, image, and original speaker notes exactly once', async () => {
  const cover = await createPresentation(preparePlan({ title, pages: [{ kind: Kind.Cover, title,
    image: { asset: 'art', alt: '本地插画' }, notes: '确认过的开场白' }] }),
  new Map([['art', { width: 8, height: 6, png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGPod5bCihgGUgIADgksQTLKuc0AAAAASUVORK5CYII=', 'base64') }]]));
  const draft = await createPresentation(preparePlan({ title, pages: [{ kind: Kind.Cover, title }, { kind: Kind.Closing, title: '报名方式' }] }));
  const result = await applyBrand(draft.bytes, undefined, { bytes: cover.bytes, sha256: digest(cover.bytes) });
  const pkg = openPresentation(result.bytes);
  const read = readSlides(pkg);
  expect(read.slideCount).toBe(2);
  expect(read.slides[0].notes).toBe('确认过的开场白');
  expect(pkg.bytes(slideRefs(pkg)[0].part)).toEqual(openPresentation(cover.bytes).bytes('ppt/slides/slide1.xml'));
  expect(pkg.parts.filter(p => p.endsWith('.png'))).toHaveLength(1);
  await expect(applyBrand(draft.bytes, undefined, { bytes: cover.bytes, sha256: digest(draft.bytes) })).rejects.toThrow('changed');
});
