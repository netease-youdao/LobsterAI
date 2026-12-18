import { beforeAll, expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { moveSlide } from '../src/renderer/services/office/slides/slidesDeck';
import {
  FeedbackField as F, feedbackSnapshot, proposeFeedback, reviewFeedback,
} from '../src/renderer/services/office/slides/slidesFeedback';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';
import { RevisionStatus } from '../src/shared/pptCreation/revision';

let bytes: Uint8Array;
beforeAll(async () => {
  const pages = Array.from({ length: 7 }, (_, i) => ({ kind: Kind.Section, title: '章节标题 ' + (i + 1) }));
  bytes = (await createPresentation(preparePlan({ title: '选段修订', pages: [
    ...pages.slice(0, 3), { kind: Kind.Section, title: '如何安排下一期活动的场地' }, ...pages.slice(4, 6),
    { kind: Kind.Table, title: '场地对照', rows: [['位置', '数量'], ['展柜', '5']] },
  ] }))).bytes;
});

function prepare() {
  const pkg = openPresentation(bytes);
  const old = feedbackSnapshot(pkg, 1);
  const title = old.pages[3].shapes.find(s => s.name === 'title')!;
  const table = old.pages[6].shapes.find(s => s.table)!;
  const first = proposeFeedback(old, { slideId: old.pages[3].id, shape: title.id, field: F.Range, find: '如何安排下一期活动的' }, '下期');
  const second = proposeFeedback(old, { slideId: old.pages[6].id, shape: table.id, field: F.X }, '62');
  return { old, pkg, first, second, title, table };
}

test('a selected title passage and a table movement undo as one batch, without rewriting the cell data', () => {
  const { old, pkg, first, second, title, table } = prepare();
  const original = readSlides(pkg);
  const { edits } = reviewFeedback(old, [first, second], []);
  const { change } = pkg.transaction(() => applySlidesEdits(pkg, edits));
  const updated = readSlides(openPresentation(pkg.toBytes()));
  expect(updated.slides[3].shapes.find(s => s.id === title.id)).toMatchObject({ x: title.x, y: title.y, text: '下期场地' });
  expect(updated.slides[6].shapes.find(s => s.id === table.id)).toMatchObject({ x: 62, y: table.y, table: table.table });
  pkg.undo(change);
  expect(readSlides(pkg)).toEqual(original);
});

test('a hand edit blocks the batch, and splitting it requires explicit intent', () => {
  const { pkg, first, second, title } = prepare();
  pkg.transaction(() => {
    applySlidesEdits(pkg, [{ type: Edit.SetText, slide: 4, shape: title.id, text: '地点已确定' }]);
    moveSlide(pkg, 3, 1);
  });
  const fresh = feedbackSnapshot(pkg, 2);
  const pending = reviewFeedback(fresh, [first, second], []);
  expect(pending.rows[0]).toMatchObject({ slide: 2, status: RevisionStatus.Conflict, current: '地点已确定' });
  expect(pending.edits).toHaveLength(0);
  expect(reviewFeedback(fresh, [first, second], [second.slideId], true).edits).toHaveLength(0);
  const split = reviewFeedback(fresh, [first, second], [], true);
  expect(split.edits).toHaveLength(1);
  pkg.transaction(() => applySlidesEdits(pkg, split.edits));
  expect(readSlides(pkg).slides[1].shapes.find(s => s.id === title.id)?.text).toBe('地点已确定');
});

test('does not accept duplicate requests, missing passages or a position outside the canvas', () => {
  const { first, second, old } = prepare();
  expect(() => reviewFeedback(old, [first, first], [])).toThrow();
  expect(() => proposeFeedback(old, { ...first, find: '未选中' }, '替换')).toThrow();
  expect(() => proposeFeedback(old, second, '1900')).toThrow();
});
