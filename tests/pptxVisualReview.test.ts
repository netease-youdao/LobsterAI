import PptxGenJS from 'pptxgenjs';
import { expect, test } from 'vitest';

import { applyBrand } from '../scripts/pptx/brand';
import { inspectDelivery, requireDelivery } from '../scripts/pptx/delivery';
import { suggestSequence } from '../scripts/pptx/direction';
import { galleryEdge, imageBudget } from '../scripts/pptx/files';
import { type Box, layoutOptions } from '../scripts/pptx/layout';
import { layoutSequence } from '../scripts/pptx/layoutSequence';
import { PageRole } from '../scripts/pptx/narrative';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, Kind, Mode, preparePlan, Theme } from '../scripts/pptx/plan';
import { previewFailures } from '../scripts/pptx/preview';
import { bindTemplate } from '../scripts/pptx/template';
import { templateBrief } from '../scripts/pptx/templateBrief';
import { testNativeEdits } from '../scripts/pptx/verify';
import { visualReminders } from '../scripts/pptx/visualReview';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { SlidesShapeKind } from '../src/shared/office/slides/slidesAgent';

const image = { asset: 'seed', alt: '种子的横截面' };
const picture = { width: 8, height: 6, png: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGPod5bCihgGUgIADgksQTLKuc0AAAAASUVORK5CYII=', 'base64') };
const assets = new Map([[image.asset, picture]]);
const items = [{ title: '吸水', body: '种子逐渐膨胀' }, { title: '萌发', body: '胚根伸出种皮' }, { title: '生长', body: '真叶展开' }];
const page = { title: '从种子到幼苗', kind: Kind.Timeline, items };
const story = (...pages: unknown[]) => preparePlan({ title: '一株豆苗', mode: Mode.Talk, theme: Theme.Story, pages });
const separate = (a: Box, b: Box) => a.x + a.w <= b.x || a.y + a.h <= b.y || b.x + b.w <= a.x || b.y + b.h <= a.y;

test('open stories prompt research without adding facts to supplied briefs', () => {
  const advice = (theme: Theme, docs = new Map<string, Buffer>()) => suggestSequence(docs, [], '8', theme).advice.join(' ');
  expect(advice(Theme.Story)).toContain('visual.md');
  expect(advice(Theme.Story, new Map([['brief', Buffer.from('只用这些材料')]]))).not.toContain('visual.md');
  expect(advice(Theme.Brief)).not.toContain('visual.md');
  expect(advice(Theme.Lesson)).not.toContain('visual.md');
});

test('illustrated lists retain editable labels, explanations and an uncropped picture in both column widths', async () => {
  const kinds = [Kind.Structure, Kind.Timeline, Kind.Process, Kind.Compare];
  const plan = story(...kinds.map(kind => ({ ...page, kind, image, kicker: '观察', source: '课程材料', notes: '用户提供，记录你的发现。' })));
  expect(plan.assets).toEqual(new Set([image.asset]));
  for (const [i] of kinds.entries()) {
    const options = layoutOptions(plan, i, assets);
    expect(options).toHaveLength(2);
    for (const { candidate } of options) {
      const box = candidate.photo!.box;
      expect(box.w / box.h).toBeCloseTo(picture.width / picture.height);
      for (const [j, text] of candidate.text.entries()) {
        expect(separate(box, text)).toBe(true);
        expect(candidate.text.slice(j + 1).every(other => separate(text, other))).toBe(true);
      }
    }
  }
  const { bytes } = await createPresentation(plan, assets);
  const audit = requireDelivery(bytes, { visual: true });
  expect(audit.readback.pages.every(p => p.picture === 1)).toBe(true);
  expect(audit.reminders.join(' ')).not.toContain('credits');
  expect(testNativeEdits(bytes)).toMatchObject({ text: 4, picture: 4 });
  for (const slide of readSlides(openPresentation(bytes)).slides) {
    expect(slide.shapes.map(s => s.text)).toEqual(expect.arrayContaining(items.flatMap(item => [item.title, item.body])));
  }
});

test('short timelines use editable nodes and an explicit stack still wins', async () => {
  const plan = story(page, { ...page, arrangement: Arrangement.Stack });
  const lesson = preparePlan({ title: page.title, theme: Theme.Lesson, pages: [page] });
  expect(layoutSequence(lesson, new Map())[0].marks).toHaveLength(items.length + 1);
  const [track, list] = layoutSequence(plan, new Map());
  expect(track.marks).toHaveLength(items.length + 1);
  expect(track.text.filter(t => t.name.startsWith('choice-')).map(t => t.value)).toEqual(items.map(i => i.title));
  expect(list.arrangement).toBe(Arrangement.Stack);
  expect(list.text.filter(t => t.name.startsWith('item-'))).toHaveLength(3);
  const [template] = layoutOptions(plan, 0, new Map(), true);
  expect(template.candidate.text.filter(t => t.name.startsWith('item-'))).toHaveLength(3);
  expect(template.candidate.marks).toBeUndefined();
  expect(requireDelivery((await createPresentation(plan)).bytes).blocked).toBe(false);
  expect(() => story({ ...page, image, role: PageRole.Schedule })).toThrow('separate illustration');
  expect(() => story({ ...page, image, kind: Kind.Process, connections: [{ from: 1, to: 2 }] })).toThrow('separate illustration');
  expect(() => layoutSequence(story({ ...page, image }), new Map())).toThrow('authorized local image');
});

test('template inspection exposes picture geometry without leaking notes or assuming image rights', async () => {
  const { bytes } = await createPresentation(story(
    { kind: Kind.Cover, title: 'Private sample', image, notes: 'Unpublished notes' }, page,
  ), assets);
  const brief = templateBrief(bytes);
  expect(brief.slots[0].images).toHaveLength(1);
  const [slot] = brief.slots[0].images;
  expect(slot.token).toBe('S1/' + slot.id);
  expect(slot.ratio).toBeCloseTo(picture.width / picture.height);
  expect(slot.box).toHaveLength(4);
  expect(brief.slots[1].images).toEqual([]);
  expect(JSON.stringify(brief)).not.toMatch(/Private sample|Unpublished notes|种子的横截面/);
});

test('a dashed picture placeholder requires an explicit unused frame and keeps its label private', async () => {
  const fixture = async (obstructed = false) => {
    const deck = new PptxGenJS();
    const slide = deck.addSlide();
    slide.addText('Old title', { x: 1, y: 0.2, w: 7, h: 1, fontSize: 32 });
    slide.addShape(deck.ShapeType.roundRect, { x: 1, y: 2, w: 4, h: 3, line: { dashType: 'dash' } });
    slide.addText('Private sample label', { x: 1.5, y: 3, w: 3, h: 1, align: 'center' });
    if (obstructed) slide.addText('Required credit', { x: 1, y: 4, w: 2, h: 0.5 });
    return await deck.write({ outputType: 'uint8array' }) as Uint8Array;
  };
  const bytes = await fixture();
  const brief = templateBrief(bytes);
  expect(JSON.stringify(brief)).not.toContain('Private sample label');
  expect(brief.slots[0].images).toEqual([]);
  expect(brief.slots[0].frames).toHaveLength(1);
  const [frame] = brief.slots[0].frames;
  const label = brief.slots[0].text.find(s => s.id === frame.label)!;
  const section = { kind: Kind.Section, templatePage: 1, title: '植物观察', image: { ...image, frame: frame.id } };
  const fill = async (pages: unknown[], keep: string[] = []) => {
    const { plan, template } = bindTemplate(bytes, {
      title: section.title, pages, template: { sha256: brief.sha256, reviewed: true, decorations: true, keep },
    });
    const native = await createPresentation(preparePlan(plan, new Map(), template.capacity), assets, template.transform);
    return (await applyBrand(native.bytes, template)).bytes;
  };
  const result = await fill([section, section]);
  const slides = readSlides(openPresentation(result)).slides;
  expect(slides).toHaveLength(2);
  for (const slide of slides) {
    expect(slide.shapes.filter(s => s.kind === SlidesShapeKind.Picture)).toMatchObject([{ x: 72, y: 144, width: 288, height: 216 }]);
    expect(slide.shapes.map(s => s.text)).not.toContain('Private sample label');
  }
  await expect(fill([{ ...section, image }])).rejects.toThrow('missing image slot');
  await expect(fill([section], [frame.token])).rejects.toThrow('protected');
  await expect(fill([section], [label.token])).rejects.toThrow('protected');
  await expect(fill([{ ...section, fields: { [label.id]: 'duplicate' } }])).rejects.toThrow('occupied');
  expect(templateBrief(await fixture(true)).slots[0].frames).toEqual([]);
  expect(() => story(section)).toThrow('reviewed template');
});

test('full bleed is opt-in for story openers and retains separate native text on the shaded side', () => {
  const cover = { kind: Kind.Cover, title: '幼苗', kicker: '自然课堂', body: '长出第一片真叶。', image: { ...image, bleed: true } };
  const plan = story(cover, { ...cover, kind: Kind.Closing, image });
  const [opener, closing] = layoutSequence(plan, assets);
  expect(opener.photo).toMatchObject({ bleed: true, box: { x: 0, y: 0, w: 960, h: 540 } });
  expect(opener.text.map(t => t.value)).toEqual([cover.kicker, cover.title, cover.body]);
  expect(opener.text.every(t => t.x + t.w < 504 && t.y + t.h <= 540)).toBe(true);
  expect(closing.photo?.bleed).toBeUndefined();
  expect(closing.photo!.box.h).toBeLessThan(540);
  expect(() => preparePlan({ title: '幼苗', theme: Theme.Brief, pages: [cover] })).toThrow('full-bleed');
  expect(() => preparePlan({ title: '幼苗', theme: Theme.Story, pages: [cover] }, new Map(), () => 4)).toThrow('full-bleed');
  expect(() => story({ ...page, image: cover.image })).toThrow();
});

test('multi-photo galleries budget the decoded images without reducing small sets', () => {
  expect(galleryEdge(1)).toBe(1920);
  expect(galleryEdge(10)).toBeGreaterThan(1200);
  expect(galleryEdge(15)).toBeGreaterThan(960);
  for (const length of [4, 8, 10, 15, 20]) expect(galleryEdge(length) ** 2 * 3 * length).toBeLessThan(imageBudget);
});

test('preview diagnostics identify overflowing copy only on full drafts', async () => {
  const { bytes } = await createPresentation(story(page));
  const title = readSlides(openPresentation(bytes)).slides[0].shapes.find(s => s.text === page.title)!;
  const result = { slide: 1, overflow: [title.id], placeholders: [], images: 0, charts: 0, tables: 0,
    textBounds: [{ id: title.id, outsidePt: { top: 10 } }] };
  expect(previewFailures(bytes, [result], false)).toEqual([result]);
  expect(previewFailures(bytes, [result], true)).toMatchObject([{ boxes: [
    { id: title.id, text: page.title, widthPt: title.width, heightPt: title.height, outsidePt: { top: 10 } },
  ] }]);
});

test.each([SlidesShapeKind.Chart, SlidesShapeKind.Table])('a native %s can illustrate a report without decorative photos', kind => {
  const slides = [1, 2, 3].map(slide => ({
    slide, hidden: false, layout: '', shapes: [{ id: '1', name: 'Evidence', kind, text: '92.5%' }],
  }));
  const notes = visualReminders({ slideWidth: 960, slideHeight: 540, slideCount: 3, layouts: [], slides }).join(' ');
  expect(notes).not.toContain('No picture objects');
  expect(notes).toContain('Check quantitative sources');
});

test('independent numeric columns need enough clearance even when neither label overflows', () => {
  const value = { id: '1', name: 'first', kind: SlidesShapeKind.Text, x: 70, y: 135, width: 130, height: 48, text: '约 5 天' };
  const next = { ...value, id: '2', name: 'second', text: '100 组' };
  const review = (x: number, y: number) => visualReminders({
    slideWidth: 960, slideHeight: 540, slideCount: 1, layouts: [],
    slides: [{ slide: 1, hidden: false, layout: '', shapes: [{ ...next, x, y }, value] }],
  });
  expect(review(196, 137).join(' ')).toContain('numeric boxes on slides 1');
  expect(review(222, 135)).toEqual([]);
  expect(review(70, 196)).toEqual([]);
});

test('readback detects repeated saved geometry and missing credits without rejecting intentional repetition', async () => {
  const common = { ...page, kind: Kind.Structure, image, arrangement: Arrangement.Side };
  const { bytes } = await createPresentation(preparePlan({ title: '植物观察', pages: [common, { ...common, title: '温度记录' }, common] }), assets);
  const pkg = openPresentation(bytes);
  expect(inspectDelivery(pkg).reminders).toEqual([]);
  const checked = inspectDelivery(pkg, { visual: true });
  expect(checked.blocked).toBe(false);
  expect(checked.reminders.join(' ')).toMatch(/repeat the same composition/);
  expect(checked.reminders.join(' ')).toMatch(/credits.*1, 2, 3/);
  const textOnly = await createPresentation(story({ ...page, kind: Kind.Structure },
    { ...page, arrangement: Arrangement.Stack, items: [...items, { title: '开花', body: '看到花朵' }] },
    { ...page, kind: Kind.Process, arrangement: Arrangement.Stack }));
  const review = requireDelivery(textOnly.bytes, { visual: true });
  expect(review.reminders.join(' ')).toContain('No picture objects');
  expect(review.reminders.join(' ')).toContain('repeat the same composition');
});
