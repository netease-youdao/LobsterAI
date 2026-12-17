import { expect, test } from 'vitest';

import { SlidesEditType } from '../../../../shared/office/slides/slidesAgent';
import { ReviewCode, ReviewStatus } from './slidesReview';
import { metricSegments, presentFindings } from './slidesReviewPresentation';

test('only the changed spans are highlighted, even when a different fact has the same value', () => {
  const edit = { type: SlidesEditType.SetText, slide: 2, shape: '6', text: '128 家，112 万单，低于目标' };
  const change = { type: SlidesEditType.SetText, slide: 2, before: '128 家，128 万单，超过目标', after: edit.text, edit,
    ranges: [{ start: 6, end: 9, text: '112' }, { start: 13, end: 15, text: '低于' }] };
  const parts = metricSegments(change);
  expect(parts.map(p => p.before).join('')).toBe(change.before);
  expect(parts.map(p => p.after).join('')).toBe(change.after);
  expect(parts.filter(p => p.changed).map(p => p.before)).toEqual(['128', '超过']);
  expect(metricSegments({ ...change, ranges: [] })).toHaveLength(1);
  expect(metricSegments({ ...change, after: '变更' })[0].after).toBe('变更');
});

test('collapses only repeated unchecked objects on the same slide while keeping every id and original finding', () => {
  const finding = { slide: 5, code: ReviewCode.LayoutSkipped, shape: '13', status: ReviewStatus.Unchecked };
  const list = [finding, { ...finding, shape: '14' }, { ...finding, slide: 6 },
    { ...finding, code: ReviewCode.DetachedFlow, status: ReviewStatus.Review }];
  const groups = presentFindings(list);
  expect(groups).toHaveLength(3);
  expect(groups[0].shapes).toEqual(['13', '14']);
  expect(groups[1].slide).toBe(6);
  expect(groups[2].status).toBe(ReviewStatus.Review);
  expect(finding).not.toHaveProperty('shapes');
});
