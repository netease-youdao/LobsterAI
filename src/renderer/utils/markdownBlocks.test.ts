import { describe, expect, test } from 'vitest';

import {
  estimateMarkdownBlocksHeight,
  groupMarkdownBlocksIntoChunks,
  groupStreamingBlocksIntoChunks,
  hasUnclosedDisplayMath,
  IncrementalMarkdownBlockSplitter,
  LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD,
  MARKDOWN_CHUNK_TARGET_BLOCKS,
  MARKDOWN_CHUNK_TARGET_CHARS,
  MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD,
  MARKDOWN_DEFERRED_INITIAL_CHUNKS,
  MARKDOWN_STREAMING_CHUNK_BLOCKS,
  scanMarkdownDocumentMetadata,
  shouldDeferMarkdownChunks,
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

describe('chunk batching, intrinsic height estimation, and deferred hydration thresholds', () => {
  test('batches many short paragraphs (e.g. 6 KB / 126 blocks) into chunks without triggering deferred hydration', () => {
    const content = Array.from({ length: 126 }, (_, i) => (
      i % 4 === 0
        ? `### ${i / 4 + 1}. 心理效应标题`
        : `第 ${i + 1} 段简短正文内容，包含**加粗**提示。`
    )).join('\n\n');
    expect(content.length).toBeLessThan(8 * 1024);

    const blocks = splitMarkdownIntoBlocks(content);
    expect(blocks).toHaveLength(126);

    const chunks = groupMarkdownBlocksIntoChunks(blocks);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThanOrEqual(Math.ceil(126 / MARKDOWN_CHUNK_TARGET_BLOCKS) + 1);
    expect(chunks.map(c => c.content).join('\n\n')).toBe(content);
    expect(shouldDeferMarkdownChunks(content.length, chunks.length)).toBe(false);
  });

  test('keeps a trailing heading paired with its following paragraph when chunk boundary hits a heading', () => {
    const blocks = Array.from({ length: MARKDOWN_CHUNK_TARGET_BLOCKS + 2 }, (_, i) => {
      const content = i === MARKDOWN_CHUNK_TARGET_BLOCKS - 1
        ? '### Heading at boundary'
        : `Paragraph ${i + 1}`;
      return { key: `block-${i * 30}`, start: i * 30, end: i * 30 + content.length, content };
    });

    const chunks = groupMarkdownBlocksIntoChunks(blocks);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].blocks).toHaveLength(MARKDOWN_CHUNK_TARGET_BLOCKS + 1);
    expect(chunks[0].content).toContain('### Heading at boundary\n\nParagraph');
  });

  test('splits settled chunks once char target is exceeded even with few blocks', () => {
    const longPara = 'a'.repeat(Math.floor(MARKDOWN_CHUNK_TARGET_CHARS * 0.7));
    const blocks = splitMarkdownIntoBlocks(`${longPara}\n\n${longPara}\n\n${longPara}`);
    const chunks = groupMarkdownBlocksIntoChunks(blocks);
    expect(chunks).toHaveLength(3);
  });

  test('groups streaming blocks in fixed-stride slots so earlier chunk keys stay stable as blocks append', () => {
    const baseBlocks = splitMarkdownIntoBlocks(
      Array.from({ length: MARKDOWN_STREAMING_CHUNK_BLOCKS + 2 }, (_, i) => `Para ${i + 1}`).join('\n\n'),
    );
    const frame1 = groupStreamingBlocksIntoChunks(baseBlocks);
    const frame2 = groupStreamingBlocksIntoChunks([
      ...baseBlocks,
      { key: 'block-tail', start: 9999, end: 10010, content: 'Para tail' },
    ]);

    expect(frame1).toHaveLength(2);
    expect(frame2).toHaveLength(2);
    expect(frame2[0].key).toBe(frame1[0].key);
    expect(frame2[0].blocks).toHaveLength(MARKDOWN_STREAMING_CHUNK_BLOCKS);
    expect(frame2[1].key).toBe(frame1[1].key);
  });

  test('only defers chunk hydration for genuinely giant settled documents exceeding both char and chunk thresholds', () => {
    expect(shouldDeferMarkdownChunks(14 * 1024, 10)).toBe(false);
    expect(shouldDeferMarkdownChunks(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD, 20)).toBe(false);
    expect(
      shouldDeferMarkdownChunks(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD + 1, MARKDOWN_DEFERRED_INITIAL_CHUNKS),
    ).toBe(false);
    expect(
      shouldDeferMarkdownChunks(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD + 1, MARKDOWN_DEFERRED_INITIAL_CHUNKS + 1),
    ).toBe(true);
  });

  test('estimates bounded chunk intrinsic heights for normal and compact spacing', () => {
    const blocks = splitMarkdownIntoBlocks('Short\n\nSecond paragraph\n\nThird paragraph');
    const normalHeight = estimateMarkdownBlocksHeight(blocks, false);
    const compactHeight = estimateMarkdownBlocksHeight(blocks, true);
    expect(normalHeight).toBeGreaterThanOrEqual(80);
    expect(normalHeight).toBeGreaterThanOrEqual(compactHeight);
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

describe('oversized atomic blocks in settled Markdown documents', () => {
  const createCodeBody = (indent: string, newline = '\n'): string => {
    const line = `${indent}const message = 'keep the complete code block';`;
    const lineCount = Math.ceil(
      (LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD + 8192) / (line.length + newline.length),
    );
    return Array.from({ length: lineCount }, () => line).join(newline);
  };

  const expectAtomicChunk = (structured: string, newline = '\n'): string => {
    const document = ['Before.', structured, 'Following prose. '.repeat(3000)].join(`${newline}${newline}`);
    expect(document.length).toBeGreaterThan(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD);
    expect(structured.length).toBeGreaterThan(LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD);

    const originalBlocks = splitMarkdownIntoBlocks(document);
    expect(originalBlocks).toHaveLength(3);
    const atomicBlock = originalBlocks[1];
    expect(atomicBlock.content).toContain(structured);

    const splitBlocks = splitOversizedPlainBlocks(originalBlocks);
    const structuredBlocks = splitBlocks.filter(block => (
      block.start >= atomicBlock.start && block.start < atomicBlock.end
    ));
    // The complete content, offsets and stable key must reach the same parser.
    expect(structuredBlocks).toEqual([atomicBlock]);

    const chunks = groupMarkdownBlocksIntoChunks(splitBlocks);
    const structuredChunks = chunks.filter(chunk => (
      chunk.blocks.some(block => block.start === atomicBlock.start)
    ));
    expect(structuredChunks).toHaveLength(1);
    expect(structuredChunks[0].blocks).toEqual([atomicBlock]);
    expect(structuredChunks[0].content).toBe(atomicBlock.content);
    return structuredChunks[0].content;
  };

  test.each([
    ['ordered list', '1.', '2.', '   ', '\n'],
    ['unordered list', '-', '-', '  ', '\n'],
    ['unordered list with CRLF', '-', '-', '  ', '\r\n'],
  ])('keeps a large %s and its nested fence in one chunk', (_name, first, second, indent, newline) => {
    const opening = `${indent}\`\`\`ts`;
    const closing = `${indent}\`\`\``;
    const secondItem = `${second} Second item`;
    const structured = [
      `${first} First item`,
      '',
      opening,
      createCodeBody(indent, newline),
      closing,
      '',
      secondItem,
    ].join(newline);

    const chunk = expectAtomicChunk(structured, newline);
    const lines = chunk.split(/\r?\n/).map(line => line.replace(/\r$/, ''));
    expect(lines.filter(line => line === opening)).toHaveLength(1);
    expect(lines.filter(line => line === closing)).toHaveLength(1);
    expect(lines[lines.length - 2]).toBe('');
    expect(lines[lines.length - 1]).toBe(secondItem);
  });

  test.each([
    ['four spaces', '    '],
    ['a tab', '\t'],
  ])('keeps a large code block indented with %s in one chunk', (_name, indent) => {
    expectAtomicChunk(createCodeBody(indent));
  });

  test('continues splitting a large plain paragraph with an indented continuation', () => {
    const line = 'Ordinary prose keeps its existing plain-wall splitting behavior.\n';
    const content = [
      'Plain paragraph starts here.',
      line.repeat(700).trimEnd(),
      '    An indented continuation does not start a new block here.',
      line.repeat(700).trimEnd(),
    ].join('\n');
    const originalBlocks = splitMarkdownIntoBlocks(content);
    expect(content.length).toBeGreaterThan(MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD);
    expect(originalBlocks).toHaveLength(1);

    const splitBlocks = splitOversizedPlainBlocks(originalBlocks);
    expect(splitBlocks.length).toBeGreaterThan(3);
    expect(splitBlocks.map(block => block.content).join('\n')).toBe(content);
    expect(groupMarkdownBlocksIntoChunks(splitBlocks).length).toBeGreaterThan(1);
  });

  test('preserves an ordinary short loose list', () => {
    const content = '- First item\n\n  Continued text\n\n- Second item';
    const originalBlocks = splitMarkdownIntoBlocks(content);
    expect(originalBlocks).toHaveLength(1);
    expect(splitOversizedPlainBlocks(originalBlocks)).toEqual(originalBlocks);
  });

  test('continues preserving large top-level tilde fences', () => {
    const content = `~~~ts\n${createCodeBody('')}\n~~~`;
    expectAtomicChunk(content);
  });
});
