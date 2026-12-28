import { describe, expect, test } from 'vitest';

import {
  buildPdfCitationHref,
  formatDarklineQuads,
  formatReadingNotesMarkdown,
  normalizeDarklineBox,
  parsePdfCitationHref,
  sanitizeNormalizedRects,
} from './citation';
import { PdfAnnotationAuthor, PdfHighlightColor, PdfNavigateSource } from './constants';

describe('shared pdf citation and geometry helpers', () => {
  test('normalizes Darkline [x0, y0, x1, y1] point boxes into [0, 1] rects', () => {
    const rect = normalizeDarklineBox([306, 198, 459, 237.6], 612, 792);
    expect(rect).toEqual({ x: 0.5, y: 0.25, width: 0.25, height: 0.05 });
    expect(normalizeDarklineBox([10, 10, 10, 20], 612, 792)).toBeNull();
    expect(normalizeDarklineBox([0, 0, 10, 10], 0, 792)).toBeNull();
  });

  test('formats normalized rects into Darkline --quads page points', () => {
    const quads = formatDarklineQuads(
      [{ x: 0.1, y: 0.2, width: 0.5, height: 0.05 }],
      600,
      800,
    );
    expect(quads).toBe('60.00,160.00,300.00,40.00');
  });

  test('round-trips clickable #pdf-ref citation hrefs', () => {
    const href = buildPdfCitationHref({
      page: 7,
      rects: [{ x: 0.431, y: 0.28, width: 0.125, height: 0.02 }],
      label: 'Table 2',
      quote: '93.2 F1 on SQuAD 1.1',
    });
    expect(href.startsWith('#pdf-ref?')).toBe(true);
    const parsed = parsePdfCitationHref(href);
    expect(parsed).toEqual({
      page: 7,
      rects: [{ x: 0.431, y: 0.28, width: 0.125, height: 0.02 }],
      label: 'Table 2',
      quote: '93.2 F1 on SQuAD 1.1',
      source: PdfNavigateSource.Citation,
    });
    expect(parsePdfCitationHref('https://example.com')).toBeNull();
    expect(parsePdfCitationHref('#pdf-ref?page=0')).toBeNull();
  });

  test('sanitizes normalized rects and clamps out-of-range coordinates', () => {
    expect(sanitizeNormalizedRects([
      { x: -0.2, y: 0.9, width: 0.5, height: 0.5 },
      { x: 0.1, y: 0.1, width: 0, height: 0.1 },
    ])).toEqual([{ x: 0, y: 0.9, width: 0.5, height: 0.1 }]);
  });

  test('formats reading notes into portable Markdown sorted by page', () => {
    const md = formatReadingNotesMarkdown({
      title: 'Attention Is All You Need',
      fileName: '1706.03762.pdf',
      annotations: [
        {
          id: 'a2',
          page: 8,
          color: PdfHighlightColor.Green,
          quote: '28.4 BLEU on WMT 2014',
          note: 'Key benchmark score',
          rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.03 }],
          author: PdfAnnotationAuthor.Agent,
          createdAt: 200,
          updatedAt: 200,
        },
        {
          id: 'a1',
          page: 1,
          color: PdfHighlightColor.Yellow,
          quote: 'The dominant sequence transduction models',
          rects: [],
          author: PdfAnnotationAuthor.User,
          createdAt: 100,
          updatedAt: 100,
        },
      ],
    });
    expect(md).toContain('# Attention Is All You Need');
    expect(md.indexOf('## Page 1')).toBeLessThan(md.indexOf('## Page 8'));
    expect(md).toContain('### [P.8](#pdf-ref?page=8');
    expect(md).toContain('· AI');
    expect(md).toContain('Key benchmark score');
  });
});
