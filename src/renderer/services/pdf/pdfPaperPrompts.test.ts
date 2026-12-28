import { PdfQuickPromptAction } from '@shared/pdf/constants';
import { describe, expect, test } from 'vitest';

import { buildPdfQuickPrompt } from './pdfPaperPrompts';

describe('buildPdfQuickPrompt', () => {
  test('builds Chinese paper guide prompt referencing Darkline tools and citations', () => {
    const prompt = buildPdfQuickPrompt({
      action: PdfQuickPromptAction.PaperGuide,
      fileName: 'bert.pdf',
      filePath: '/tmp/bert.pdf',
      language: 'zh',
    });
    expect(prompt).toContain('bert.pdf');
    expect(prompt).toContain('pdf_search');
    expect(prompt).toContain('pdf_show');
  });

  test('builds English formula explanation prompt with page context', () => {
    const prompt = buildPdfQuickPrompt({
      action: PdfQuickPromptAction.ExplainFormula,
      fileName: 'transformer.pdf',
      page: 4,
      language: 'en',
    });
    expect(prompt).toContain('transformer.pdf');
    expect(prompt).toContain('page 4');
  });
});
