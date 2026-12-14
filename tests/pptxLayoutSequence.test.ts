import { readFile } from 'node:fs/promises';

import { expect, test } from 'vitest';

import { requireDelivery } from '../scripts/pptx/delivery';
import { type Box, layoutOptions, layoutPage } from '../scripts/pptx/layout';
import { layoutSequence } from '../scripts/pptx/layoutSequence';
import { PageRole } from '../scripts/pptx/narrative';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { Scene, showGrouping } from '../scripts/pptx/scenes';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const grouping = { total: 23, capacity: 7, unit: '箱' };
const tools = { title: '装箱', prompt: '２３ 件工具要怎么装？', action: '补领一个纸箱', reason: '零头也需要装进箱子。', grouping };
const list = { title: '交接', prompt: '箱单缺一页，可以发走吗？', action: '先等补印', reason: '箱单还不完整。' };
const practice = { kind: Scene.Practice, kicker: '出库', title: '两批物品分别怎么处理？', notes: '请说明理由。',
  reveal: '先装箱，再核对箱单', answerNotes: '最后一个箱子里有多少件？' };
const plan = (first: unknown = tools) => preparePlan({ title: '仓库培训', theme: Theme.Lesson,
  pages: [{ ...practice, cases: [first, list] }] });
const other = (a: Box, b: Box) => a.x + a.w <= b.x || a.y + a.h <= b.y || b.x + b.w <= a.x || b.y + b.h <= a.y;
const validate = (boxes: Box[]) => {
  for (const [i, a] of boxes.entries()) {
    expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= 960 && a.y + a.h <= 540).toBe(true);
    for (const b of boxes.slice(i + 1)) expect(other(a, b), JSON.stringify([a, b])).toBe(true);
  }
};

test('a two-case reveal keeps each number in position and places the editable calculation only in the answer', async () => {
  const p = plan(), [q, a] = layoutSequence(p, new Map());
  expect(q.arrangement).toBe(Arrangement.Side);
  expect(a.arrangement).toBe(q.arrangement);
  const numbers = (frame: typeof q) => frame.text.filter(t => t.name.startsWith('step-')).map(t => [t.value, t.x, t.y]);
  expect(numbers(a)).toEqual(numbers(q));
  expect(numbers(q)[0][1]).not.toBe(numbers(q)[1][1]);
  for (const frame of [q, a]) validate(frame.text);
  const { bytes } = await createPresentation(p);
  const [question, answer] = readSlides(openPresentation(bytes)).slides;
  const step = '7 + 7 + 7 + 2 → 4 箱';
  expect(JSON.stringify(question)).not.toContain(step);
  expect(answer.shapes.map(s => s.text)).toContain(step);
  expect(answer.notes).toBe(practice.answerNotes);
  expect(requireDelivery(bytes, { pages: '2', notes: '2' }).blocked).toBe(false);
});

test('only positive whole quantities explicitly present in the corresponding question may be grouped', () => {
  for (const prompt of ['123 件', '23.5 件', '-23 件', '23%', '23,456 件', '其他批次有多少？']) {
    expect(() => plan({ ...tools, prompt })).toThrow('exact number');
  }
  for (const invalid of [{ total: 0 }, { capacity: 0 }, { capacity: 4.5 }, { capacity: 10000 }, { unit: '12箱' }]) {
    expect(() => plan({ ...tools, grouping: { ...grouping, ...invalid } })).toThrow();
  }
  expect(plan({ ...tools, prompt: '1,023 件如何装运？', grouping: { ...grouping, total: 1023 } }).pages).toHaveLength(2);
  expect(() => preparePlan({ title: '补单', pages: [{ title: '检查', kind: Kind.Compare, items: [
    { title: '入库', grouping }, { title: '出库' },
  ] }] })).toThrow('only in a practice answer');
  expect(showGrouping({ ...grouping, total: 5 })).toBe('5 → 1 箱');
  expect(showGrouping({ ...grouping, total: 14 })).toBe('7 + 7 → 2 箱');
  expect(showGrouping({ ...grouping, total: 59 })).toBe('7 × 8 + 3 → 9 箱');
});

test('a dense answer can change the preceding question layout, respecting explicit user locks', () => {
  const p = plan({ ...tools, reason: '零头不可散落，交接前应清点并分别封箱。'.repeat(4) + '清点完再补印封条。', then: '随后复核箱单。' });
  expect(layoutPage(p, 0, new Map()).arrangement).toBe(Arrangement.Side);
  expect(layoutOptions(p, 1, new Map()).map(o => o.candidate.arrangement)).toEqual([Arrangement.Stack]);
  const frames = layoutSequence(p, new Map());
  expect(frames.map(f => f.arrangement)).toEqual([Arrangement.Stack, Arrangement.Stack]);
  expect(frames[0].alternatives).toEqual([Arrangement.Side]);
  for (const f of frames) validate(f.text);
  p.pages[0].arrangement = Arrangement.Side;
  expect(layoutSequence(p, new Map()).map(f => f.arrangement)).toEqual([Arrangement.Side, Arrangement.Stack]);
  p.pages[1].arrangement = Arrangement.Side;
  expect(() => layoutSequence(p, new Map())).toThrow();
});

const question = { kind: Scene.Interaction, title: '你会站在哪儿？', notes: '请找一处可以落脚的地方。' };
const beach = { asset: 'shore', alt: '岸边', caption: '日出之前' };
const talk = (...pages: unknown[]) => preparePlan({ title: '看海', theme: Theme.Story, pages });
test('a single interaction chooses an editable prompt or independently captioned photographs', async () => {
  const guide = await readFile('SKILLs/pptx/field-guide.md', 'utf8');
  const [pair, prompt] = Array.from(guide.matchAll(/```json\n([^\x60]+)```/g), match => JSON.parse(match[1]))
    .filter(x => x.kind === Scene.Interaction);
  const single = { ...question, images: [beach] };
  const p = talk(pair, prompt, single);
  expect(p.pages.every(page => page.role === PageRole.Audience)).toBe(true);
  expect(p.pages[0]).toMatchObject({ kind: Kind.Photo, image: { asset: 'near' }, alongside: pair.images[1], source: pair.source });
  expect(p.pages[1]).toMatchObject({ kind: Kind.Section, body: prompt.body });
  expect(p.pages[2]).toMatchObject({ kind: Kind.Photo, caption: beach.caption });
  expect(p.assets).toEqual(new Set(['near', 'far', 'shore']));
  expect(() => talk(question)).toThrow('action or an image');
  expect(() => talk({ ...pair, images: [...pair.images, beach] })).toThrow('images');
  expect(() => talk({ ...pair, images: [beach, beach] })).toThrow('distinct');
  const { bytes } = await createPresentation(talk(prompt));
  const [slide] = readSlides(openPresentation(bytes)).slides;
  expect(slide.shapes.map(s => s.text)).toContain(prompt.body);
  expect(slide.notes).toBe(prompt.notes);
});

test('the sequence fits portrait, square and panoramic photographs without cropping or covering credits', () => {
  for (const width of [55, 76, 100, 148, 155, 180, 240, 320]) {
    const raw = { ...question, images: [beach], source: '摄影 陈宁', kicker: '潮汐', body: '一人选一个位置。' };
    const assets = new Map([['shore', { width, height: 100, png: Buffer.from('dimensions only') }]]);
    const p = talk(raw);
    const [frame] = layoutSequence(p, assets);
    const photo = frame.photo!.box;
    expect(photo.w / photo.h).toBeCloseTo(width / 100);
    expect(frame.text.map(t => t.value)).toEqual(expect.arrayContaining([raw.source, raw.kicker, raw.body, beach.caption]));
    validate([...frame.text, photo]);
    if (width >= 240) {
      expect(frame.arrangement).toBe(Arrangement.Stack);
      expect(photo.w).toBeGreaterThanOrEqual(800);
      expect(frame.text.every(t => t.y >= photo.y + photo.h)).toBe(true);
    }
    p.pages[0].arrangement = Arrangement.Side;
    const [locked] = layoutSequence(p, assets);
    expect(locked.arrangement).toBe(Arrangement.Side);
    expect(locked.alternatives).toEqual([]);
  }
});

test('a long series label can wrap without forcing a small photograph on the cover', () => {
  const p = talk({ kind: Kind.Cover, title: '山脚的第一扇窗', body: '看一眼第一束光落在哪里。', kicker: '城市影像小组和青年记者协会联合放映专场',
    image: { asset: 'hillside', alt: '山坡' } });
  const assets = new Map([['hillside', { width: 3, height: 2, png: Buffer.from('landscape') }]]);
  const [frame] = layoutSequence(p, assets);
  expect(frame.photo!.box.w).toBeGreaterThan(560);
  expect(frame.text.find(t => t.name === 'kicker')?.h).toBeGreaterThan(40);
  validate([...frame.text, frame.photo!.box]);
});
