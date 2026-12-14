import { expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { ReviewCode, reviewSlides } from '../src/renderer/services/office/slides/slidesReview';
import { descendants, el, remove } from '../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';

const flow = { kind: Kind.Process, title: '雨量记录复核流程', items: ['观察', '记录', '核对', '重新读数'].map(title => ({ title })),
  connections: [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 4, when: '读数异常' }, { from: 4, to: 1, when: '重新观察' }] };
const draft = { title: '气象课', theme: Theme.Lesson, pages: [flow] };

test('connected steps have two real endpoints and update both incident paths on move', async () => {
  const { bytes } = await createPresentation(preparePlan(draft));
  const pkg = openPresentation(bytes);
  const before = readSlides(pkg).slides[0];
  const target = before.shapes.find(s => s.name === 'node-2')!;
  const part = slideRefs(pkg)[0].part;
  const lines = descendants(pkg.xml(part), 'p:cxnSp');
  expect(lines.length).toBe(4);
  for (const line of lines) {
    for (const tag of ['a:stCxn', 'a:endCxn']) expect(before.shapes.some(s => s.id === descendants(line, tag)[0].getAttribute('id'))).toBe(true);
    expect(el(line, 'p:spPr', 'a:ln', 'a:tailEnd')?.getAttribute('type')).toBe('triangle');
  }
  const { change } = pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetText, slide: 1, shape: target.id, text: '记录数值' },
    { type: Edit.SetBounds, slide: 1, shape: target.id, x: target.x! - 10, y: target.y! + 6 },
  ]));
  const saved = openPresentation(pkg.toBytes());
  expect(reviewSlides(saved).issues.some(issue => issue.code === ReviewCode.DetachedFlow)).toBe(false);
  const after = readSlides(saved).slides[0];
  const changed = after.shapes.filter((s, i) => JSON.stringify(s) !== JSON.stringify(before.shapes[i]));
  expect(changed.filter(s => s.name.startsWith('flow-link-'))).toHaveLength(2);
  expect(changed).toHaveLength(3);
  expect(after.shapes.find(s => s.id === target.id)!.text).toBe('记录数值');
  pkg.undo(change);
  expect(readSlides(pkg).slides[0]).toEqual(before);
});

test('a disconnected, ambiguous or crossing flow cannot silently omit a step', () => {
  const check = (from: number, to: number) => preparePlan({ ...draft, pages: [{ ...flow, connections: [{ from, to }] }] });
  expect(() => check(1, 3)).toThrow('diagonal');
  expect(() => check(1, 2)).toThrow('reached');
  expect(() => check(1, 1)).toThrow('flow');
});

test('leaves visually similar imported connectors without our attachment marker untouched', async () => {
  const pkg = openPresentation((await createPresentation(preparePlan(draft))).bytes);
  const part = slideRefs(pkg)[0].part;
  for (const line of descendants(pkg.edit(part), 'p:cxnSp')) remove(el(line, 'p:nvCxnSpPr', 'p:cNvPr', 'a:extLst')!);
  expect(reviewSlides(pkg).issues).toContainEqual(expect.objectContaining({ slide: 1, code: ReviewCode.DetachedFlow }));
  const before = readSlides(pkg).slides[0];
  const target = before.shapes.find(s => s.name === 'node-2')!;
  pkg.transaction(() => applySlidesEdits(pkg, [{ type: Edit.SetBounds, slide: 1, shape: target.id, x: target.x! - 8 }]));
  expect(readSlides(pkg).slides[0].shapes.filter(s => s.id !== target.id)).toEqual(before.shapes.filter(s => s.id !== target.id));
});
