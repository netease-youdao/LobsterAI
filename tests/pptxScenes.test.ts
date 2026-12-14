import { readFile } from 'node:fs/promises';

import { expect, test } from 'vitest';

import { requireDelivery } from '../scripts/pptx/delivery';
import { fits, layoutPage, palette, resolvePalette } from '../scripts/pptx/layout';
import { PageRole, returnEdges } from '../scripts/pptx/narrative';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { photoPalette, subjectHue } from '../scripts/pptx/photoPalette';
import { Arrangement, Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { Scene } from '../scripts/pptx/scenes';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const training = { kind: Scene.Practice, title: '两个包裹分别怎么做？', notes: '先讨论再作答。', reveal: '一件补地址，一件重新复检',
  answerNotes: '哪些情况下可以称重？', cases: [
    { title: '地址不全', prompt: '面单缺楼号，可以发吗？', action: '退回补充地址', reason: '发运前必须核全地址。' },
    { title: '包装有破损', prompt: '刚重封的包裹可以发吗？', action: '重新检查包装', reason: '重封后仍需复检。', then: '合格后称重发运。' },
  ] };
const plan = (page: unknown, total = 2) => preparePlan({
  title: '课堂', theme: Theme.Lesson, pagination: { allowSplit: false, exactPages: total }, pages: [page],
});

test('paired pages reserve two slots, keep prompts apart from the explanations and expose matching editable numbers', async () => {
  const p = plan(training);
  expect(p.pages.map(x => x.role)).toEqual([PageRole.Question, PageRole.Answer]);
  const q = layoutPage(p, 0, new Map()), a = layoutPage(p, 1, new Map());
  expect(a.background).not.toBe(q.background);
  for (const frame of [q, a]) expect(frame.text.filter(t => t.name.startsWith('step-')).map(t => t.value)).toEqual(['01', '02']);
  const { bytes } = await createPresentation(p);
  const [first, next] = readSlides(openPresentation(bytes)).slides;
  expect(first.notes).toBe(training.notes);
  expect(next.notes).toBe(training.answerNotes);
  const reveal = next.shapes.map(t => t.text).join(' ');
  for (const c of training.cases) {
    expect(first.shapes.map(t => t.text)).toContain(c.prompt);
    expect(JSON.stringify(first)).not.toContain(c.action);
    for (const line of [c.action, c.reason, c.then].filter(Boolean)) expect(reveal).toContain(line);
  }
  expect(requireDelivery(bytes, { pages: '2', notes: '2' }).blocked).toBe(false);
  expect(() => plan(training, 1)).toThrow('budget');
});

test('a third case stays aligned and malformed or pre-answered exercises cannot silently render', () => {
  const [a, b] = training.cases;
  const third = { ...a, title: '第三种', action: '核对邮编', prompt: '邮编缺失怎么办？' };
  const p = plan({ ...training, cases: [a, b, third] });
  expect(layoutPage(p, 1, new Map()).text.find(t => t.name === 'item-3')?.value).toBe(third.action);
  expect(() => plan({ ...training, cases: [a, a] })).toThrow('distinct');
  expect(() => plan({ ...training, cases: [a, { ...b, reason: '' }] })).toThrow('reason');
  expect(() => plan({ ...training, notes: a.reason })).toThrow('solution');
  expect(() => plan({ ...training, title: b.action })).toThrow('solution');
  expect(() => plan({ ...training, cases: [a] })).toThrow();
  expect(() => preparePlan({ title: '练习', pages: [{ ...p.pages[0] }, { ...p.pages[1], items: [a, b].map(c => ({ title: c.action })) }] }))
    .toThrow('Match every exercise');
});

test('a changed condition is visible in the prompt and the matching action stays on the next slide', async () => {
  const [a, b] = training.cases;
  const followUp = '后来对方补上了楼号，还需要做什么？';
  const then = '重新核对完整地址再发运。';
  const changed = { ...a, followUp, then };
  const p = plan({ ...training, cases: [changed, b] });
  const { bytes } = await createPresentation(p);
  const [question, answer] = readSlides(openPresentation(bytes)).slides.map(s => s.shapes.map(t => t.text).join(' '));
  expect(question).toContain(a.prompt + '\n' + followUp);
  expect(question).not.toContain(then);
  expect(answer).toContain(then);
  expect(() => plan({ ...training, cases: [{ ...a, followUp }, b] })).toThrow('follow-up');
  expect(() => plan({ ...training, cases: [{ ...changed, followUp: then }, b] })).toThrow('solution');
});

test('unqualified integer equalities in answers are checked, including on the notes page', () => {
  const [a, b] = training.cases;
  const explain = (reason: string) => plan({ ...training, cases: [{ ...a, reason }, b] });
  for (const statement of ['１３ 件 ÷ ５ 件 = ３ 箱。', '算一算：16÷5=4', '6÷0=0']) {
    expect(() => explain(statement)).toThrow('check division');
    expect(() => plan({ ...training, answerNotes: statement })).toThrow('check division');
  }
  for (const reason of ['12 件 ÷ 4 件 = 3 箱。', '13÷5=2.6，向上取整。', '13÷5=2 余 3。', '13÷5≈3', '9.5÷2=4.75', '20+10÷5=22']) {
    expect(explain(reason).pages).toHaveLength(2);
  }
});

test('a spoken rule count calls for review, while non-lesson plans and matching counts stay quiet', () => {
  const rule = { kind: Kind.Structure, title: '发货确认', items: [{ title: '地址' }, { title: '外箱' }], notes: '这三条要记住。' };
  expect(plan(rule, 1).reminders[0]).toContain('2 visible groups');
  expect(plan({ ...rule, notes: '这两条要记住。' }, 1).reminders).toEqual([]);
  expect(plan({ ...rule, notes: '这一组要原路退回。这三组包裹不能混装。' }, 1).reminders).toEqual([]);
  expect(preparePlan({ title: '例会', pages: [rule] }).reminders).toEqual([]);
});

test('a compact decision caption avoids a dangling unit without joining explicit lines', () => {
  const slide = { kind: Kind.Decision, arrangement: Arrangement.Side, title: '周末出货量', focus: '目标达成',
    caption: '本周实际 1121 箱，目标 1110 箱' };
  const p = preparePlan({ title: '周会', pages: [slide] });
  const caption = layoutPage(p, 0, new Map()).text.find(t => t.name === 'caption')!;
  expect(caption.value).toBe(slide.caption);
  expect(fits(caption.value, caption.size, caption.w, caption.size * 1.37)).toBe(true);
  expect(fits(caption.value, 26, caption.w, 26 * 1.37)).toBe(false);
});

const show = { kind: Scene.Itinerary, title: '听一听，找一找', notes: '请大家先闭上眼。', from: '09:55', until: '10:35',
  items: [{ title: '听录音', minutes: 10 }, { title: '找街道', minutes: 30, body: '观察路牌' }] };
test('durations fill one same-day interval across hour boundaries without an extra end event', () => {
  const p = plan(show, 1);
  expect(p.pages[0]).toMatchObject({ kind: Kind.Timeline, items: [
    { title: '09:55–10:05', body: '听录音' }, { title: '10:05–10:35', body: '找街道\n观察路牌' },
  ] });
  for (const until of ['10:34', '10:36', '00:35', '12:63']) expect(() => plan({ ...show, until }, 1)).toThrow();
  expect(() => plan({ ...show, items: [{ ...show.items[0], minutes: -1 }, show.items[1]] }, 1)).toThrow();
});

const request = { kind: Scene.Request, title: '能否试办一场？', notes: '今天先谈教室。', items: [{ title: '教室', body: '请预留一间教室。' }],
  next: { title: '交付', body: '课程组提交录音清单。' }, pending: { title: '待核实', body: '设备费用尚未确定。' } };
const list = { document: 'brief', visible: ['预留一间教室', '录音清单'], pending: ['设备费用'] };
const source = '请预留一间教室并安排试音。\n两天内提交录音清单。\n播放许可和设备费用待核。';
const proposal = (pages: unknown[], checklist: unknown = list) => preparePlan({ title: '试办', theme: Theme.Story, pages, checklist },
  new Map(), undefined, new Map([[list.document, Buffer.from(source)]]));

test('the opening request count excludes the next step and pending decisions', () => {
  const cover = { kind: Kind.Cover, title: '体验课', notes: '今天只请大家定一件事。' };
  expect(proposal([cover, request]).reminders).toEqual([]);
  const two = { ...request, items: [...request.items, { title: '音响', body: '请安排试音。' }] };
  expect(proposal([cover, two]).reminders[0]).toContain('slide 2 (2 requests)');
  expect(proposal([{ ...cover, notes: '请确认两件事。' }, two]).reminders).toEqual([]);
});

test('decision, follow-up and pending evidence survive generation and retain source locations', async () => {
  const p = proposal([show, request]);
  expect(p.coverage.verified?.phrases).toEqual([
    { text: '预留一间教室', line: 1, slides: [2], pending: false },
    { text: '录音清单', line: 2, slides: [2], pending: false },
    { text: '设备费用', line: 3, slides: [2], pending: true },
  ]);
  expect(layoutPage(p, 1, new Map()).text.map(t => t.value)).toContain(request.pending.body);
  const { bytes } = await createPresentation(p);
  const next = requireDelivery(bytes, { content: true }).readback.content?.slides?.[1];
  expect(next?.text).toContain(request.next.body);
  expect(next?.notes).toBe(request.notes);
});

test('unconfirmed facts cannot be dropped into notes, asserted as settled, or replaced by headings', () => {
  const credit = { kind: Kind.Cover, title: '试音', notes: '试音', source: '试音' };
  expect(() => proposal([credit, request], { ...list, visible: ['试音'] })).toThrow('visible');
  expect(() => proposal([request], { ...list, visible: ['影像许可'] })).toThrow('source');
  expect(() => proposal([{ ...request, pending: { ...request.pending, title: '已确认' } }])).toThrow('pending');
  expect(() => proposal([{ ...credit, body: '设备费用待核。' }, { ...request, pending: { ...request.pending, body: '另谈' } }])).toThrow('pending');
  for (const notes of ['设备费用已经敲定', '已确认设备费用', '设备费用为２８元', '设备 费用已定']) {
    expect(() => proposal([{ ...request, notes }])).toThrow('settled');
  }
});

test('guide examples expand, validate and deliver through the actual native writer', async () => {
  const doc = await readFile('SKILLs/pptx/field-guide.md', 'utf8');
  const [cases, agenda, decision, terms] = Array.from(doc.matchAll(/```json\s+([\s\S]+?)```/g), ([, raw]) => JSON.parse(raw));
  const p = proposal([agenda, decision], terms);
  for (const prepared of [plan(cases), p]) {
    const { bytes } = await createPresentation(prepared);
    expect(requireDelivery(bytes, { content: true, notes: '2' }).readback.content?.slides).toHaveLength(2);
  }
});

test('only edges returning to active ancestors close loops, including a backwards-looking merge', () => {
  const links = [{ from: 1, to: 2 }, { from: 2, to: 4 }, { from: 1, to: 3 }, { from: 3, to: 4 }];
  expect([...returnEdges(links)]).toEqual([]);
  expect([...returnEdges([...links, { from: 4, to: 1 }])]).toEqual([4]);
});

test('strong hues change the family, neutrals and opposing hues abstain and all hues satisfy contrast checks', () => {
  expect(subjectHue(Uint8Array.of(228, 0, 0, 25, 25, 25))).toBe(0);
  expect(subjectHue(Uint8Array.of(0, 255, 0))).toBe(120);
  expect(subjectHue(Uint8Array.of(42, 42, 42))).toBeUndefined();
  expect(subjectHue(Uint8Array.of(255, 0, 0, 0, 255, 255))).toBeUndefined();
  for (let i = 0; i < 360; i++) expect(photoPalette(i).ink).toMatch(/^[0-9A-F]{6}$/);
});

test('local picture hue is optional, the picture is contained, and explicit style wins', () => {
  const photo = (asset: string) => ({ kind: Kind.Photo, title: '光', image: { asset, alt: '清晨' }, source: '摄影课' });
  const input = { title: '景色', theme: Theme.Story, pages: [photo('one'), photo('two')] };
  const p = preparePlan(input);
  const picture = { width: 600, height: 800, png: Buffer.alloc(0) };
  const neutral = new Map([['one', picture], ['two', picture]]);
  expect(resolvePalette(p, neutral)).toEqual(palette[Theme.Story]);
  const assets = new Map([['one', { ...picture, hue: 120 }], ['two', { ...picture, hue: 80 }]]);
  const first = layoutPage(p, 0, assets), second = layoutPage(p, 1, assets, [first]);
  expect(first.background).toBe(photoPalette(120).ink);
  expect(second.background).toBe(photoPalette(120).paper);
  expect(first.photo?.box).toMatchObject({ x: 555, w: 405, h: 540 });
  expect(second.photo?.box).toMatchObject({ x: 0, w: 405, h: 540 });
  for (const frame of [first, second]) {
    const { x, w } = frame.photo!.box;
    expect(frame.text.every(t => t.x + t.w <= x || t.x >= x + w)).toBe(true);
  }
  const custom = { ...photoPalette(280), darkPhotos: false };
  expect(resolvePalette(preparePlan({ ...input, appearance: custom }), assets)).toEqual(custom);
});
