import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { describe, expect, test } from 'vitest';

import {
  canHighlightCode,
  CodeTokenKind,
  DiffLineKind,
  highlightCodeToSpans,
  parseUnifiedDiffLines,
  STATIC_HIGHLIGHT_CHAR_LIMIT,
  STATIC_HIGHLIGHT_LINE_LIMIT,
  STATIC_HIGHLIGHT_MAX_LINE_LENGTH,
} from './codeHighlight';

describe('canHighlightCode', () => {
  test('accepts typical snippets and rejects empty, huge, or minified inputs', () => {
    expect(canHighlightCode('')).toBe(false);
    expect(canHighlightCode('const x = 1;\nconsole.log(x);')).toBe(true);
    expect(canHighlightCode('a'.repeat(STATIC_HIGHLIGHT_MAX_LINE_LENGTH))).toBe(true);
    expect(canHighlightCode('a'.repeat(STATIC_HIGHLIGHT_MAX_LINE_LENGTH + 1))).toBe(false);
    expect(canHighlightCode('x\n'.repeat(STATIC_HIGHLIGHT_LINE_LIMIT))).toBe(false);
    expect(canHighlightCode(`${'a'.repeat(100)}\n`.repeat(Math.ceil(STATIC_HIGHLIGHT_CHAR_LIMIT / 101) + 5))).toBe(false);
  });
});

describe('highlightCodeToSpans', () => {
  test('produces lossless syntax-highlighted spans for TypeScript and StreamLanguage grammars', async () => {
    const tsDesc = LanguageDescription.matchLanguageName(languages, 'typescript', true);
    expect(tsDesc).not.toBeNull();
    const tsSupport = await tsDesc!.load();
    const tsCode = 'export const count: number = 42; // total\nconst label = "ok";';
    const tsSpans = highlightCodeToSpans(tsCode, tsSupport.language.parser);

    expect(tsSpans.map(s => s.text).join('')).toBe(tsCode);
    expect(tsSpans.some(s => s.kind === CodeTokenKind.Keyword && s.text.includes('const'))).toBe(true);
    expect(tsSpans.some(s => s.kind === CodeTokenKind.Comment && s.text.includes('// total'))).toBe(true);
    expect(tsSpans.some(s => s.kind === CodeTokenKind.String && s.text.includes('"ok"'))).toBe(true);

    const shDesc = LanguageDescription.matchLanguageName(languages, 'shell', true);
    expect(shDesc).not.toBeNull();
    const shSupport = await shDesc!.load();
    const shCode = '#!/bin/bash\necho "hello"';
    const shSpans = highlightCodeToSpans(shCode, shSupport.language.parser);
    expect(shSpans.map(s => s.text).join('')).toBe(shCode);
    expect(shSpans.some(s => s.kind !== undefined)).toBe(true);
  });

  test('falls back cleanly to a single plain span when parser is missing or input exceeds limits', () => {
    expect(highlightCodeToSpans('plain text', null)).toEqual([{ text: 'plain text' }]);
    const minified = 'x'.repeat(STATIC_HIGHLIGHT_MAX_LINE_LENGTH + 10);
    expect(highlightCodeToSpans(minified, null)).toEqual([{ text: minified }]);
  });
});

describe('parseUnifiedDiffLines', () => {
  test('classifies unified diff hunks, headers, additions, deletions, and context', () => {
    const diff = [
      '--- a/app.ts',
      '+++ b/app.ts',
      '@@ -1,3 +1,3 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
    ].join('\n');

    const lines = parseUnifiedDiffLines(diff);
    expect(lines).not.toBeNull();
    expect(lines!.map(l => l.kind)).toEqual([
      DiffLineKind.Meta,
      DiffLineKind.Meta,
      DiffLineKind.Hunk,
      DiffLineKind.Context,
      DiffLineKind.Del,
      DiffLineKind.Add,
    ]);
    expect(lines!.map(l => l.raw).join('\n')).toBe(diff);
  });

  test('does not misclassify ordinary Markdown bullet lists as diffs', () => {
    expect(parseUnifiedDiffLines('- item one\n- item two\n- item three')).toBeNull();
  });
});
