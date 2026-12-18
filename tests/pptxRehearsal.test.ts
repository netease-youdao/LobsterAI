import { expect, test } from 'vitest';

import { PageRole } from '../scripts/pptx/narrative';
import { Kind, Mode, preparePlan, Theme } from '../scripts/pptx/plan';
import { asksForPair, rehearse } from '../scripts/pptx/rehearsal';
import { Scene } from '../scripts/pptx/scenes';

const doc = (s: string) => new Map([['brief', Buffer.from(s)]]);
const text = '合作提案\n希望预留舞台和安排试音，最后两排座椅待定。\n剧组负责检查道具。';
const asks = ['预留舞台', '安排试音'];
const list = { document: 'brief', visible: ['检查道具'], pending: ['座椅'], asks };
const open = { kind: Kind.Cover, title: '演出合作', notes: '能否先预留舞台，再安排试音？' };
const items = [{ title: asks[0], body: '给周六的演出留出位置。' }, { title: '试音', body: '请安排试音。' }];
const close = { kind: Scene.Request, title: '能否试演一晚？', notes: '这两件事，哪一件还需要沟通？', items,
  next: { title: '接下来', body: '剧组负责检查道具。' }, pending: { title: '待定', body: '最后两排座椅' } };
const proposal = (pages: unknown[], checklist = list, source = text) =>
  preparePlan({ title: '剧场', theme: Theme.Story, pages, checklist }, new Map(), undefined, doc(source));

test('each explicit ask needs a source, an audible opening and its own decision on the final page', () => {
  const p = proposal([open, close]);
  expect(p.reminders).toEqual([]);
  expect(p.coverage.verified?.phrases.filter(a => a.openingNotes)).toEqual(asks.map(value =>
    ({ text: value, line: 2, slides: [2], pending: false, openingNotes: true })));
  expect(() => proposal([{ ...open, title: asks.join('、'), notes: '请预留舞台。' }, close])).toThrow('opening notes');
  expect(() => proposal([open, { ...close, items: [...items].reverse() }])).toThrow('in order');
  expect(() => proposal([open, close, open])).toThrow('closing request');
  expect(() => proposal([close])).toThrow('closing request');
  expect(() => proposal([open, close], list, text.replace(asks[0], '场地'))).toThrow('source phrase');
  expect(() => proposal([open, close], { ...list, asks: [asks[0]] })).toThrow('in order');
  expect(() => proposal([open, close], { ...list, asks: [asks[0], asks[0]] })).toThrow('distinct');
  expect(() => proposal([open, close], { ...list, pending: [asks[1]] })).toThrow('distinct');
  expect(() => proposal([open, close], { ...list, pending: ['安排 试音'] })).toThrow('distinct');
  expect(() => proposal([open, close], { ...list, asks: ['预留舞台', '预留 舞台'] })).toThrow('distinct');
  expect(() => proposal([open, { ...close, items: [items[0], close.next], next: items[1] }])).toThrow('in order');
});

const demo = { kind: Scene.Interaction, title: '声音从哪边来？', body: '闭上眼睛听十秒。', notes: '哪件乐器最先响起？' };
const roles = { kind: Kind.Compare, title: '双方分工', notes: '这一组交给谁？', items: [
  { title: '剧组', body: '负责检查道具。' }, { title: '校方', body: '负责夜间接送。' },
] };

test('rehearsal locates the first demonstration and flags new duties without altering the source or blocking', () => {
  const p = proposal([open, roles, demo, close]);
  expect(p.reminders).toHaveLength(2);
  expect(p.reminders.join(' ')).toMatch(/2:Responsibilities.*slide 3.*2:Check any assigned duties/);
  expect(p.pages[1]).toMatchObject(roles);
  expect(proposal([open, demo, roles, close], list, text + '校方负责夜间接送。').reminders).toEqual([]);
  expect(rehearse({ ...p, mode: Mode.Read }, doc(text), s => s)).toEqual([]);
  expect(rehearse(p, doc(text + 'x'.repeat(262144)), s => s)).toHaveLength(1);
  const sentence = '演出结束后请在侧门等候工作人员带队出场。';
  const repeated = { ...demo, body: sentence, notes: sentence };
  expect(proposal([open, ...Array(12).fill(repeated), close]).reminders).toHaveLength(8);
  expect(proposal([open, repeated, close]).reminders[0]).toMatch(/^2:.*repeat projected/);
});

test('instructions to compare pictures refer to actual objects together on a slide', () => {
  const left = { asset: 'west', alt: '西厅' }, right = { asset: 'east', alt: '东厅' };
  const rooms = { kind: Scene.Interaction, title: '光线有何不同？', notes: '看看窗户。' };
  const single = [left, right].map(image => ({ ...rooms, images: [image] }));
  const source = text + '\n请对照两幅照片。';
  expect(proposal([open, ...single, close], list, source).reminders[0]).toMatch(/^2:.*brief line 4/);
  expect(proposal([open, { ...rooms, images: [left, right] }, close], list, source).reminders).toEqual([]);
  for (const cue of ['请把两张并排看。', '把两张照片放在一起。', '看左图，再看右图。', 'Let’s look side by side.']) {
    expect(asksForPair(cue)).toBe(true);
  }
  for (const cue of ['无需并排看，翻页再说。', '把两件衣服带来。', '前后两张依次看。']) expect(asksForPair(cue)).toBe(false);
});

test('a second condition in the source or solution belongs to the corresponding visible question', () => {
  const source = doc('操作练习\n缺少标签，随后送来补印的标签。');
  const first = { title: '交货', prompt: '少了一张标签。', action: '先等补印', reason: '单据不全。' };
  const other = { title: '验货', prompt: '清单齐全。', action: '核对数量', reason: '需要当场点清。' };
  const plan = (a: unknown, b: unknown) => preparePlan({ title: '课堂', theme: Theme.Lesson, pages: [
    { kind: Scene.Practice, cases: [a, b], title: '现在怎么做？', notes: '分两组讨论。', reveal: '逐项说明', answerNotes: '为什么要先等？' },
  ] });
  const initial = plan(first, other);
  expect(initial.pages[0].role).toBe(PageRole.Question);
  expect(rehearse(initial, source, s => s)[0]).toMatch(/^1:.*brief line 2/);
  expect(rehearse(initial, doc('后来下雨了。\n\n\n练习：验货。'), s => s)).toEqual([]);
  const later = { ...other, then: '随后又有一批货到，要逐批验收。' };
  const one = { ...first, followUp: '后来补齐了，接下来呢？', then: '核对货号。' };
  expect(plan(one, later).reminders[0]).toMatch(/^1:Case 2/);
  expect(rehearse(plan(one, { ...later, followUp: '又来一批货呢？' }), source, s => s)).toEqual([]);
});

test('concrete operating instructions, transfers and waivers point to individual fields, never echo the source', () => {
  const show = { kind: Scene.Itinerary, title: '听写接龙', from: '09:00', until: '09:30',
    items: [{ title: '开场', minutes: 10, body: '关闭通道。' }, { title: '演练', minutes: 12, body: '把纸条交给主持人。' },
      { title: '收尾', minutes: 8, body: '上台试音。' }], notes: '主办方不必承担场租。' };
  const initial = proposal([open, show, close]);
  expect(initial.reminders).toHaveLength(1);
  expect(initial.reminders[0]).toMatch(/^2:.*item 1, item 2, notes/);
  expect(initial.reminders[0]).not.toContain('通道');
  const supplied = text + '\n开场关闭通道。把纸条交给主持人。主办方不必承担场租。';
  expect(proposal([open, show, close], list, supplied).reminders).toEqual([]);
  const table = { kind: Kind.Table, title: '剧组分工', rows: [['项目', '处理'], ['场务', '发放号码牌。']],
    notes: '能否改由舞台监督负责？建议先交由主持人保管。' };
  expect(proposal([open, table, close]).reminders[0]).toMatch(/^2:.*row 2 against/);
});

test('a real audience turn can replace duplicated open conditions without adding pages or overriding the author', () => {
  const two = { kind: Scene.Interaction, title: '两个剧场', notes: '先看灯光照向哪儿。',
    images: [{ asset: 'front', alt: '小剧场' }, { asset: 'back', alt: '大剧场' }] };
  const both = { ...list, pending: ['座椅', '隔音'] };
  const end = { ...close, pending: { title: '待定', body: '隔音与座椅' } };
  const table = { kind: Kind.Table, title: '讨论事项', rows: [['项目', '现状'], ['座椅', '待选'], ['隔音', '待测']] };
  const source = text + '\n请观众投票选择剧场。隔音未确定。';
  const long = { ...open, image: { asset: 'hall', alt: '入口' }, body: '这晚可以和朋友一起完成听音练习。'.repeat(4) };
  const first = proposal([long, two, table, { ...roles, notes: '今天先试音。' }, end], both, source);
  expect(first.pages).toHaveLength(5);
  expect(first.reminders.join(' ')).toMatch(/1:The cover.*2:Try.*brief line 4.*slide 3/);
  expect(first.reminders.join(' ')).not.toContain('slide 5');
  expect(proposal([open, two, demo, table, end], both, source).reminders).toEqual([]);
  expect(proposal([open, two, table, end], both, source).reminders).toEqual([]);
});

test('equipment changes and staffing waivers need review, a question and a verified assignment do not', () => {
  const terms = { ...demo, body: '把音量调低，换用便携音箱。', notes: '不用额外增加人手。' };
  const confirmed = text + '\n把音量调低，换用便携音箱。不用额外增加人手。';
  expect(proposal([open, terms, close]).reminders).toEqual([expect.stringMatching(/^2:.*body, notes/)]);
  expect(proposal([open, terms, close], list, confirmed).reminders).toEqual([]);
  const statement = { ...terms, body: '请听完再说。', notes: '谁负责哪一块，现在就清楚了。' };
  expect(proposal([open, statement, close]).reminders).toEqual([]);
  expect(proposal([open, { ...statement, notes: 'No additional staff are needed.' }, close]).reminders[0]).toMatch(/^2:.*notes/);
});

test('a speaking cue that relies on the preceding comparison should not be separated by the agenda', () => {
  const rooms = { kind: Scene.Interaction, title: '比较两间教室', notes: '请看窗户。',
    images: [{ asset: 'north', alt: '北边' }, { asset: 'south', alt: '南边' }] };
  const response = { ...demo, body: '刚才两张图，你喜欢哪一张？' };
  const agenda = { kind: Scene.Itinerary, title: '流程', from: '14:15', until: '14:45',
    items: [{ title: '讨论', minutes: 10 }, { title: '投票', minutes: 20 }], notes: '请留出半小时。' };
  const source = text + '\n给喜欢的教室投票。';
  expect(proposal([open, rooms, agenda, response, close], list, source).reminders[0]).toMatch(/^4:.*slide 2.*slide 3/);
  expect(proposal([open, agenda, rooms, response, close], list, source).reminders).toEqual([]);
});

test('reported numbers of decision-makers and routine volumes must be checked separately from decision counts', () => {
  const speech = { ...close, notes: '在座的三位可以定下这两件事吗？' };
  expect(proposal([open, speech]).reminders[0]).toMatch(/^2:.*audience count/);
  expect(proposal([open, speech], list, text + '三位评委到场。').reminders).toEqual([]);
  const volume = { ...open, notes: '我们每周要发出六批样品。' };
  const lesson = preparePlan({ title: '寄样', theme: Theme.Lesson, pages: [volume] });
  expect(rehearse(lesson, doc('寄样前检查外箱。'), s => s)[0]).toMatch(/^1:.*frequency/);
  expect(rehearse(lesson, doc(volume.notes), s => s)).toEqual([]);
  expect(lesson.reminders).toEqual([]);
});
