import { expect, test } from 'vitest';

import { DarklineOperation } from '../../shared/darkline/constants';
import { type Artifact, ArtifactTypeValue } from '../types/artifact';
import { createDarklineResult } from './darklineResult';

const source: Artifact = {
  id: 'pdf', messageId: 'reply', sessionId: 'session', title: 'Report.pdf',
  type: ArtifactTypeValue.Document, filePath: '/Report.pdf', content: '', createdAt: 1,
};
const t = (key: string) => ({
  darklineMatchPage: 'Page {page}', darklineMatches: 'Matches {count}',
  darklineEmptyText: 'Try OCR', darklineEmptyOcr: 'No OCR text',
} as Record<string, string>)[key] ?? key;

test('OCR produces a separate preview with the original message and page numbers', () => {
  const result = createDarklineResult(source, DarklineOperation.Ocr, [
    { page: 1, text: '灰度发布' }, { page: 2, text: '' },
  ], t);
  expect(result).toMatchObject({
    sessionId: source.sessionId, messageId: source.messageId, type: ArtifactTypeValue.Markdown,
    fileName: 'Report.pdf.ocr.md', content: '## Page 1\n\n灰度发布\n\n## Page 2\n\nNo OCR text',
  });
  expect(result.filePath).toBeUndefined();
});

test('empty image pages offer OCR and single-page text stays literal', () => {
  expect(createDarklineResult(source, DarklineOperation.Text, { text: '' }, t).content).toContain('Try OCR');
  const result = createDarklineResult(source, DarklineOperation.Text, { text: '![x](a)' }, t);
  expect(result.content).not.toContain('![x](a)');
});

test('search previews group matches by page and omit raw coordinates', () => {
  const hits = [1, 1, 3].map(page => ({ page, before: '按', text: '灰度', after: '发布', rects: [] }));
  const { content } = createDarklineResult(source, DarklineOperation.Search, { hits, query: '灰度' }, t);
  expect(content.match(/## Page/g)).toHaveLength(2);
  expect(content).toContain('Matches 3');
  expect(content).toContain('按**灰度**发布');
  expect(content).not.toContain('rects');
  expect(createDarklineResult(source, DarklineOperation.Search, { hits: [] }, t).content).toContain('Matches 0');
});
