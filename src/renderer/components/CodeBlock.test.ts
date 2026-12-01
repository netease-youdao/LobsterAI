import { describe, expect, test } from 'vitest';

import { buildCodeMirrorDocChange } from './CodeBlock';

describe('buildCodeMirrorDocChange', () => {
  test('returns null when document content and length are unchanged', () => {
    expect(buildCodeMirrorDocChange('const x = 1;', 'const x = 1;', 12)).toBeNull();
  });

  test('appends streaming deltas incrementally without replacing existing text', () => {
    expect(buildCodeMirrorDocChange('', 'line 1', 0)).toEqual({
      from: 0,
      insert: 'line 1',
    });
    expect(buildCodeMirrorDocChange('line 1', 'line 1\nline 2', 6)).toEqual({
      from: 6,
      insert: '\nline 2',
    });
  });

  test('falls back to full replacement when document shrinks or edits earlier text', () => {
    expect(buildCodeMirrorDocChange('abcdef', 'abc', 6)).toEqual({
      from: 0,
      to: 6,
      insert: 'abc',
    });
    expect(buildCodeMirrorDocChange('const x = 1;', 'const y = 1;', 12)).toEqual({
      from: 0,
      to: 12,
      insert: 'const y = 1;',
    });
  });

  test('falls back to full replacement when editor length diverges from tracked doc', () => {
    expect(buildCodeMirrorDocChange('abc', 'abcdef', 2)).toEqual({
      from: 0,
      to: 2,
      insert: 'abcdef',
    });
    expect(buildCodeMirrorDocChange('abc', 'abc', 2)).toEqual({
      from: 0,
      to: 2,
      insert: 'abc',
    });
  });
});
