import { describe, expect, test } from 'vitest';

import {
  hasUnclosedDisplayMath,
  IncrementalMarkdownBlockSplitter,
  LARGE_MARKDOWN_PROGRESSIVE_BLOCK_THRESHOLD,
  LARGE_MARKDOWN_PROGRESSIVE_CHAR_THRESHOLD,
  LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD,
  scanMarkdownDocumentMetadata,
  shouldUseProgressiveMarkdown,
  splitMarkdownIntoBlocks,
  splitOversizedPlainBlocks,
} from './markdownBlocks';

describe('splitMarkdownIntoBlocks', () => {
  test('splits prose and headings on blank lines with stable offset keys', () => {
    const content = '# Title\n\nFirst paragraph.\n\nSecond paragraph.';
    const blocks = splitMarkdownIntoBlocks(content);

    expect(blocks.map(b => b.content)).toEqual([
      '# Title',
      'First paragraph.',
      'Second paragraph.',
    ]);
    expect(blocks.map(b => b.key)).toEqual(['block-0', 'block-9', 'block-27']);
  });

  test('keeps fenced code blocks with internal blank lines atomic', () => {
    const content = [
      'Before',
      '',
      '```ts',
      'const a = 1;',
      '',
      'const b = 2;',
      '```',
      '',
      'After',
    ].join('\n');

    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(3);
    expect(blocks[1].content).toBe('```ts\nconst a = 1;\n\nconst b = 2;\n```');
  });

  test('keeps display math blocks ($$ and \\[...\\]) with blank lines atomic', () => {
    const content = [
      'Intro',
      '',
      '$$',
      'a + b',
      '',
      '= c',
      '$$',
      '',
      '\\[',
      'x = 1',
      '',
      'y = 2',
      '\\]',
      '',
      'Outro',
    ].join('\n');

    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(4);
    expect(blocks[1].content).toContain('a + b\n\n= c');
    expect(blocks[2].content).toContain('x = 1\n\ny = 2');
  });

  test('keeps nested <details> blocks atomic across blank lines', () => {
    const content = [
      '<details>',
      '<summary>Outer</summary>',
      '',
      '<details><summary>Inner</summary>',
      '',
      'Body text',
      '</details>',
      '',
      '</details>',
      '',
      'After details',
    ].join('\n');

    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].content).toContain('Body text');
    expect(blocks[1].content).toBe('After details');
  });

  test('keeps loose lists and indented list continuations together', () => {
    const content = [
      '1. First item',
      '',
      '   ```ts',
      '   const x = 1;',
      '',
      '   const y = 2;',
      '   ```',
      '',
      '2. Second item',
      '',
      'Trailing paragraph',
    ].join('\n');

    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].content).toContain('2. Second item');
    expect(blocks[1].content).toBe('Trailing paragraph');
  });

  test('ignores delimiters inside inline code spans', () => {
    const content = 'Use `$$` and `<details>` inline.\n\nNext paragraph.';
    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(2);
    expect(blocks[1].content).toBe('Next paragraph.');
  });
});

describe('IncrementalMarkdownBlockSplitter', () => {
  test('preserves frozen block object references and keys as tokens stream in', () => {
    const splitter = new IncrementalMarkdownBlockSplitter();
    const frame1 = splitter.update('# Heading\n\nPara 1\n\nPara 2\n\nPara 3');
    expect(frame1).toHaveLength(4);
    const frozenHeading = frame1[0];
    const frozenPara1 = frame1[1];

    const frame2 = splitter.update('# Heading\n\nPara 1\n\nPara 2\n\nPara 3 more text');
    expect(frame2[0]).toBe(frozenHeading);
    expect(frame2[1]).toBe(frozenPara1);
    expect(frame2[3].key).toBe(frame1[3].key);
    expect(frame2[3].content).toBe('Para 3 more text');

    const frame3 = splitter.update('# Heading\n\nPara 1\n\nPara 2\n\nPara 3 more text\n\nPara 4');
    expect(frame3[0]).toBe(frozenHeading);
    expect(frame3[1]).toBe(frozenPara1);
    expect(frame3[2].key).toBe(frame1[2].key);
    expect(frame3).toHaveLength(5);
  });

  test('handles loose list continuation appended across streaming frames', () => {
    const splitter = new IncrementalMarkdownBlockSplitter();
    const frame1 = splitter.update('Intro\n\n- Item 1\n\n');
    expect(frame1).toHaveLength(2);

    const frame2 = splitter.update('Intro\n\n- Item 1\n\n  continued detail\n\n- Item 2');
    expect(frame2).toHaveLength(2);
    expect(frame2[1].content).toBe('- Item 1\n\n  continued detail\n\n- Item 2');
  });

  test('resets cleanly when content is replaced instead of appended', () => {
    const splitter = new IncrementalMarkdownBlockSplitter();
    splitter.update('Block A\n\nBlock B\n\nBlock C\n\nBlock D');
    const replaced = splitter.update('Fresh 1\n\nFresh 2');
    expect(replaced.map(b => b.content)).toEqual(['Fresh 1', 'Fresh 2']);
    expect(replaced[0].key).toBe('block-0');
  });
});

describe('hasUnclosedDisplayMath', () => {
  test('detects unclosed $$ and \\[ blocks while ignoring closed math and code fences', () => {
    expect(hasUnclosedDisplayMath('$$\n\\frac{a')).toBe(true);
    expect(hasUnclosedDisplayMath('\\[\n\\sum_{i=1}^n')).toBe(true);
    expect(hasUnclosedDisplayMath('$$\nE = mc^2\n$$')).toBe(false);
    expect(hasUnclosedDisplayMath('\\[\nE = mc^2\n\\]')).toBe(false);
    expect(hasUnclosedDisplayMath('Inline $$a+b$$ text')).toBe(false);
    expect(hasUnclosedDisplayMath('```tex\n$$\n\\frac{a\n```')).toBe(false);
    expect(hasUnclosedDisplayMath('Use `$$` as a delimiter')).toBe(false);
    expect(hasUnclosedDisplayMath('a \\\\[4pt] b')).toBe(false);
  });
});

describe('scanMarkdownDocumentMetadata', () => {
  test('collects link reference definitions outside fenced code and detects footnotes', () => {
    const doc = [
      'See [spec][ref-1] and note[^1].',
      '',
      '```md',
      '[ignored]: https://ignored.example.com',
      '```',
      '',
      '[ref-1]: https://example.com "Spec"',
      '[^1]: Footnote body',
    ].join('\n');

    const meta = scanMarkdownDocumentMetadata(doc);
    expect(meta.referenceDefinitions).toBe('[ref-1]: https://example.com "Spec"');
    expect(meta.hasFootnotes).toBe(true);
  });
});

describe('progressive markdown thresholds and plain-block chunking', () => {
  test('does not trigger progressive truncation for normal 14 KB or 150 KB replies', () => {
    expect(shouldUseProgressiveMarkdown('a'.repeat(14 * 1024))).toBe(false);
    expect(shouldUseProgressiveMarkdown('a'.repeat(LARGE_MARKDOWN_PROGRESSIVE_CHAR_THRESHOLD))).toBe(false);
    expect(shouldUseProgressiveMarkdown('a'.repeat(LARGE_MARKDOWN_PROGRESSIVE_CHAR_THRESHOLD + 1))).toBe(true);

    const manyBlocks = Array.from(
      { length: LARGE_MARKDOWN_PROGRESSIVE_BLOCK_THRESHOLD + 1 },
      (_, i) => ({ key: `block-${i}`, start: i, end: i + 1, content: 'p' }),
    );
    expect(shouldUseProgressiveMarkdown('short', manyBlocks)).toBe(true);
  });

  test('splits giant single-block plain text walls while preserving fenced code blocks', () => {
    const line = `${'x'.repeat(100)}\n`;
    const bigPlain = line.repeat(Math.ceil((LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD + 4096) / line.length));
    const bigFence = `\`\`\`txt\n${bigPlain}\`\`\``;

    const splitPlain = splitOversizedPlainBlocks([{ key: 'block-0', start: 0, end: bigPlain.length, content: bigPlain }]);
    expect(splitPlain.length).toBeGreaterThan(3);
    expect(splitPlain.map(b => b.content).join('\n')).toBe(bigPlain);

    const splitFence = splitOversizedPlainBlocks([{ key: 'block-0', start: 0, end: bigFence.length, content: bigFence }]);
    expect(splitFence).toHaveLength(1);
  });
});
