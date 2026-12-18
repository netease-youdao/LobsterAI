import { expect, test, vi } from 'vitest';

import { SlidesEditType } from '../../../../shared/office/slides/slidesAgent';
import { SlidesNumericReviewError } from './slidesNumericReview';
import { applyReviewedBatch, recordMetricPreview } from './slidesReviewedBatch';

test('confirmation is restricted to one live document, revision and original edit batch', () => {
  const ops = [{ type: SlidesEditType.SetChartValue, slide: 3, point: 6, value: 1600 }];
  const session = { applyAgentEdits: vi.fn().mockImplementationOnce(() => { throw new SlidesNumericReviewError('old value'); }) };
  let reviewId = '';
  try {
    applyReviewedBatch(session, { edits: ops, keepReferences: ['already-reviewed'], preserveLayout: true }, 7);
  } catch (error) {
    reviewId = /"reviewId":"([^"]+)"/.exec(String(error))?.[1] ?? '';
  }
  expect(reviewId).not.toBe('');
  const confirmation = { reviewId, type: SlidesEditType.ConfirmNumericReview };
  const args = { edits: [confirmation], expectedRevision: 7, keepReferences: ['1/2/900'] };
  expect(() => applyReviewedBatch({ applyAgentEdits: vi.fn() }, args, 7)).toThrow('exact reviewId');
  expect(() => applyReviewedBatch(session, args, 8)).toThrow('expectedRevision');
  expect(() => applyReviewedBatch(session, { ...args, edits: [confirmation, ...ops] }, 7)).toThrow('one pending review');
  expect(session.applyAgentEdits).toHaveBeenCalledTimes(1);
  expect(() => applyReviewedBatch(session, { ...args, reviewId }, 7)).toThrow('independently');
  applyReviewedBatch(session, { reviewId, expectedRevision: 7, keepReferences: args.keepReferences }, 7);
  expect(session.applyAgentEdits).toHaveBeenLastCalledWith(ops, 7, ['already-reviewed', ...args.keepReferences], true);
  expect(() => applyReviewedBatch(session, args, 7)).toThrow('exact reviewId');
});

test('layout protection is the default for each batch and structural edits can explicitly opt out', () => {
  const session = { applyAgentEdits: vi.fn() };
  const edits = [{ type: SlidesEditType.SetBounds, slide: 1, shape: 2, x: 40 }];
  applyReviewedBatch(session, { edits }, 1);
  expect(session.applyAgentEdits).toHaveBeenLastCalledWith(edits, 1, [], true);
  applyReviewedBatch(session, { edits, preserveLayout: false }, 1);
  expect(session.applyAgentEdits).toHaveBeenLastCalledWith(edits, 1, [], false);
  applyReviewedBatch(session, { edits }, 2);
  expect(session.applyAgentEdits).toHaveBeenLastCalledWith(edits, 2, [], true);
});

test('a confirmation can echo its exact original edits, but cannot replace or reorder them', () => {
  const edits = [{ type: SlidesEditType.SetChartValue, value: 40 }, { type: SlidesEditType.SetNotes, text: 'updated' }];
  const session = { applyAgentEdits: vi.fn().mockImplementationOnce(() => { throw new SlidesNumericReviewError('old value'); }) };
  let reviewId = '';
  try {
    applyReviewedBatch(session, { edits }, 7);
  } catch (error) {
    reviewId = /"reviewId":"([^"]+)"/.exec(String(error))?.[1] ?? '';
  }
  const confirm = { reviewId, expectedRevision: 7, keepReferences: ['7/2/39'] };
  expect(() => applyReviewedBatch(session, { ...confirm, edits: [...edits].reverse() }, 7)).toThrow('differ');
  expect(() => applyReviewedBatch(session, { ...confirm, edits: [{ ...edits[0], value: 41 }, edits[1]] }, 7)).toThrow('differ');
  applyReviewedBatch(session, { ...confirm, edits: [{ value: 40, type: SlidesEditType.SetChartValue }, edits[1]] }, 7);
  expect(session.applyAgentEdits).toHaveBeenLastCalledWith(edits, 7, confirm.keepReferences, true);
});

test('a linked update consumes an exact preview for one session and revision', () => {
  const session = { applyAgentEdits: vi.fn() };
  const update = { key: 'sales', value: 112, expectedValue: 128 };
  const edit = { type: SlidesEditType.SetMetric, metricKey: update.key, value: update.value, expectedValue: update.expectedValue };
  const args = { edits: [edit], expectedRevision: 8 };
  expect(() => applyReviewedBatch(session, args, 8)).toThrow('previewMetric');
  recordMetricPreview(session, 8, update);
  expect(() => applyReviewedBatch({ applyAgentEdits: vi.fn() }, args, 8)).toThrow('previewMetric');
  expect(() => applyReviewedBatch(session, args, 9)).toThrow('previewMetric');
  expect(() => applyReviewedBatch(session, { edits: args.edits }, 8)).toThrow('previewMetric');
  expect(() => applyReviewedBatch(session, { ...args, edits: [{ ...edit, value: 111 }] }, 8)).toThrow('previewMetric');
  expect(session.applyAgentEdits).not.toHaveBeenCalled();
  applyReviewedBatch(session, args, 8);
  expect(session.applyAgentEdits).toHaveBeenCalledTimes(1);
  expect(() => applyReviewedBatch(session, args, 8)).toThrow('previewMetric');
});
