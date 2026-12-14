import { expect, test } from 'vitest';

import { inspectDelivery, requireDelivery } from '../scripts/pptx/delivery';
import { PageRole } from '../scripts/pptx/narrative';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { descendants, remove } from '../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';

const branch = {
  kind: Kind.Flow, title: '外箱封好后再检查',
  nodes: [{ row: 1, col: 2, title: '地址完整？', emphasis: true }, { row: 1, col: 1, title: '退回补充' },
    { row: 2, col: 2, title: '检查外箱' }, { row: 3, col: 2, title: '包装合格？', emphasis: true },
    { row: 4, col: 2, title: '称重发运' }, { row: 3, col: 3, title: '暂扣' }, { row: 2, col: 3, title: '重新封箱' }],
  connections: [{ from: 1, to: 2, when: '否' }, { from: 1, to: 3, when: '是' }, { from: 3, to: 4 },
    { from: 4, to: 5, when: '是' }, { from: 4, to: 6, when: '否' }, { from: 6, to: 7 }, { from: 7, to: 3, when: '再查' }],
};
const plan = (pages: unknown[]) => preparePlan({ title: '包装课', theme: Theme.Lesson, pages });

test('a return branch in a seven-step process remains attached and movable after saving', async () => {
  const deck = await createPresentation(plan([branch]));
  const pkg = openPresentation(deck.bytes);
  expect(requireDelivery(deck.bytes, { expect: ['1:flow:7'] }).blocked).toBe(false);
  const before = readSlides(pkg).slides[0].shapes;
  const checkpoint = before.find(s => s.name === 'node-3')!;
  pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetText, slide: 1, shape: checkpoint.id, text: '逐件检查外箱' },
    { type: Edit.SetBounds, slide: 1, shape: checkpoint.id, x: checkpoint.x! - 6 },
  ]));
  const reopened = openPresentation(pkg.toBytes());
  const after = readSlides(reopened).slides[0].shapes;
  const changed = after.filter((s, i) => JSON.stringify(s) !== JSON.stringify(before[i]));
  expect(changed.filter(s => s.name.startsWith('flow-link-'))).toHaveLength(3);
  expect(inspectDelivery(reopened).blocked).toBe(false);
  const xml = reopened.edit(slideRefs(reopened)[0].part);
  const connectors = descendants(xml, 'p:cxnSp');
  const dashed = connectors.filter(node => descendants(node, 'a:prstDash').some(d => d.getAttribute('val') === 'dash'));
  expect(dashed).toHaveLength(1);
  expect(descendants(dashed[0], 'a:tailEnd')[0].getAttribute('type')).toBe('triangle');
  expect(descendants(dashed[0], 'a:endCxn')[0].getAttribute('id')).toBe(String(checkpoint.id));
  remove(descendants(xml, 'a:endCxn')[0]);
  expect(inspectDelivery(reopened, { expect: ['1:flow:7'] })).toMatchObject({ missing: ['1:flow:7'], blocked: true });
});

test('rejects colliding nodes, diagonal links, ambiguous branching and unreachable recheck steps', () => {
  const check = (change: object) => plan([{ ...branch, ...change }]);
  expect(() => check({ nodes: [...branch.nodes, branch.nodes[0]] })).toThrow('same cell');
  expect(() => check({ connections: [{ from: 1, to: 7 }] })).toThrow('adjacent');
  expect(() => check({ connections: branch.connections.map(c => ({ ...c, when: '是' })) })).toThrow('condition');
  expect(() => check({ connections: branch.connections.slice(0, 5) })).toThrow('reached');
});

test('the first recommendation must be early and a classroom example must not give away the next exercise', () => {
  const cover = { kind: Kind.Cover, title: '复习' };
  const example = { kind: Kind.Section, role: PageRole.Example, title: '看一个例子', body: '装 18 件货' };
  const question = { kind: Kind.Section, role: PageRole.Question, title: '装 １８ 件货该选哪种箱子？' };
  const answer = { kind: Kind.Section, role: PageRole.Answer, title: '大号箱' };
  const suggestion = { kind: Kind.Section, role: PageRole.Recommendation, title: '采用大号箱' };
  expect(() => plan([cover, cover, suggestion])).toThrow('slide 1 or 2');
  expect(() => plan([cover, example, question, answer])).toThrow('different');
  expect(() => plan([cover, answer, question])).toThrow('Ask before');
  expect(() => plan([cover, question, cover, answer])).toThrow('next slide');
  expect(plan([cover, { ...example, body: '装 10 件货' }, question, answer]).pages).toHaveLength(4);
});
