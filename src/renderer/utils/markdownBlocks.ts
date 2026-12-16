export const MARKDOWN_CHUNK_TARGET_BLOCKS = 16;
export const MARKDOWN_CHUNK_TARGET_CHARS = 8 * 1024;
export const MARKDOWN_STREAMING_CHUNK_BLOCKS = 16;
export const MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD = 80 * 1024;
export const MARKDOWN_IDLE_HYDRATION_CHAR_LIMIT = 300 * 1024;
export const MARKDOWN_DEFERRED_INITIAL_CHUNKS = 4;
export const MARKDOWN_DEFERRED_STEP_CHUNKS = 4;
export const LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD = 32 * 1024;
export const LARGE_MARKDOWN_SINGLE_BLOCK_CHUNK_SIZE = 8 * 1024;

const ATX_HEADING_LINE_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const ESTIMATED_CHARS_PER_VISUAL_LINE = 56;
const ESTIMATED_LINE_HEIGHT_PX = 24;
const ESTIMATED_COMPACT_LINE_HEIGHT_PX = 20;
const ESTIMATED_BLOCK_GAP_PX = 12;
const ESTIMATED_COMPACT_BLOCK_GAP_PX = 4;
const MIN_CHUNK_INTRINSIC_HEIGHT_PX = 80;
const MAX_CHUNK_INTRINSIC_HEIGHT_PX = 3200;

const INCREMENTAL_TAIL_BLOCK_COUNT = 2;

const BlockKind = {
  None: 'none',
  UnorderedList: 'unordered-list',
  OrderedList: 'ordered-list',
  IndentedCode: 'indented-code',
  Other: 'other',
} as const;
type BlockKind = typeof BlockKind[keyof typeof BlockKind];

interface ActiveFence {
  marker: '`' | '~';
  length: number;
}

export interface MarkdownBlock {
  /** Stable key anchored to the block's start offset in the source document. */
  key: string;
  start: number;
  end: number;
  content: string;
}

export interface MarkdownChunk {
  /** Stable key anchored to the first block's start offset in the document. */
  key: string;
  blocks: readonly MarkdownBlock[];
  content: string;
  charCount: number;
  /** Initial height estimate (px) for CSS `contain-intrinsic-block-size`. */
  estimatedHeight: number;
}

export interface StreamingMarkdownChunk {
  /** Stable key anchored to chunk slot and first block start offset. */
  key: string;
  blocks: readonly MarkdownBlock[];
  /** Initial height estimate (px) for CSS `contain-intrinsic-block-size`. */
  estimatedHeight: number;
}

export interface MarkdownMetadataSummary {
  /** Collected Markdown link reference definitions (`[id]: url`), empty if none. */
  referenceDefinitions: string;
  /** Whether the document contains GFM footnote definitions (`[^id]: ...`). */
  hasFootnotes: boolean;
}

const UNORDERED_LIST_LINE_RE = /^ {0,3}[-*+](?:[ \t]+|$)/;
const ORDERED_LIST_LINE_RE = /^ {0,3}\d{1,9}[.)](?:[ \t]+|$)/;
const INDENTED_CODE_LINE_RE = /^(?: {4}|\t)/;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/;
const DETAILS_TAG_RE = /<(\/?)details\b[^>]*>/gi;
const LINK_REF_DEF_LINE_RE = /^ {0,3}\[(?!\^)([^\]\r\n]+)\]:[ \t]*\S/;
const FOOTNOTE_DEF_LINE_RE = /^ {0,3}\[\^[^\]\s]+\]:/;

/**
 * Strip inline backtick code spans from a single line so delimiters inside
 * inline code (e.g. `` `$$` `` or `` `<details>` ``) do not affect block state.
 */
const stripInlineCodeFromLine = (line: string): string => {
  if (!line.includes('`')) return line;
  let result = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      result += line[i];
      i += 1;
      continue;
    }
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j -= 1) {
      backslashes += 1;
    }
    let runEnd = i;
    while (runEnd < line.length && line[runEnd] === '`') runEnd += 1;
    const runLen = runEnd - i;
    if (backslashes % 2 === 1) {
      result += line.slice(i, runEnd);
      i = runEnd;
      continue;
    }
    const closing = findMatchingBacktickRun(line, runEnd, runLen);
    if (closing === -1) {
      result += line.slice(i, runEnd);
      i = runEnd;
    } else {
      i = closing + runLen;
    }
  }
  return result;
};

const findMatchingBacktickRun = (line: string, start: number, runLen: number): number => {
  let i = start;
  while (i < line.length) {
    if (line[i] !== '`') {
      i += 1;
      continue;
    }
    const runStart = i;
    while (i < line.length && line[i] === '`') i += 1;
    if (i - runStart === runLen) {
      return runStart;
    }
  }
  return -1;
};

const matchFenceOpening = (line: string, blockKind: BlockKind): ActiveFence | null => {
  const allowArbitraryIndent = blockKind === BlockKind.UnorderedList
    || blockKind === BlockKind.OrderedList;
  const pattern = allowArbitraryIndent
    ? /^(?:[ \t]*>[ \t]*|[ \t]*)(`{3,}|~{3,})(.*)$/
    : /^(?: {0,3}| {0,3}(?:>[ \t]*)+)(`{3,}|~{3,})(.*)$/;
  const match = pattern.exec(line);
  if (!match) return null;
  const run = match[1];
  const marker = run[0] as '`' | '~';
  // CommonMark backtick fences cannot contain backticks in their info string.
  if (marker === '`' && match[2].includes('`')) return null;
  return { marker, length: run.length };
};

const isFenceClosing = (line: string, fence: ActiveFence): boolean => {
  const stripped = line.replace(/^[ \t]*(?:>[ \t]*)*/, '');
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(stripped);
  if (!match) return false;
  return match[1][0] === fence.marker && match[1].length >= fence.length;
};

const countUnescapedDoubleDollars = (line: string): number => {
  let count = 0;
  let i = 0;
  while (i < line.length - 1) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === '$' && line[i + 1] === '$') {
      count += 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  return count;
};

const updateBracketMathState = (line: string, inBracketMath: boolean): boolean => {
  if (!line.includes('\\[') && !line.includes('\\]')) return inBracketMath;
  let state = inBracketMath;
  let i = 0;
  while (i < line.length - 1) {
    if (line[i] !== '\\') {
      i += 1;
      continue;
    }
    // Count consecutive backslashes: an odd run escapes the following char.
    let runEnd = i;
    while (runEnd < line.length && line[runEnd] === '\\') runEnd += 1;
    const backslashCount = runEnd - i;
    const nextChar = line[runEnd];
    if (backslashCount % 2 === 1) {
      if (!state && nextChar === '[') {
        state = true;
      } else if (state && nextChar === ']') {
        state = false;
      }
      i = runEnd + 1;
    } else {
      i = runEnd;
    }
  }
  return state;
};

const updateDetailsDepth = (line: string, depth: number): number => {
  if (!line.includes('<') || !/details\b/i.test(line)) return depth;
  let next = depth;
  DETAILS_TAG_RE.lastIndex = 0;
  let match = DETAILS_TAG_RE.exec(line);
  while (match !== null) {
    next = match[1] ? Math.max(0, next - 1) : next + 1;
    match = DETAILS_TAG_RE.exec(line);
  }
  return next;
};

const classifyBlockStart = (line: string): BlockKind => {
  if (UNORDERED_LIST_LINE_RE.test(line)) return BlockKind.UnorderedList;
  if (ORDERED_LIST_LINE_RE.test(line)) return BlockKind.OrderedList;
  if (INDENTED_CODE_LINE_RE.test(line)) return BlockKind.IndentedCode;
  return BlockKind.Other;
};

const continuesPreviousBlock = (blockKind: BlockKind, line: string): boolean => {
  if (blockKind === BlockKind.UnorderedList) {
    return UNORDERED_LIST_LINE_RE.test(line) || INDENTED_CONTINUATION_RE.test(line);
  }
  if (blockKind === BlockKind.OrderedList) {
    return ORDERED_LIST_LINE_RE.test(line) || INDENTED_CONTINUATION_RE.test(line);
  }
  if (blockKind === BlockKind.IndentedCode) {
    return INDENTED_CODE_LINE_RE.test(line);
  }
  return false;
};

/**
 * Splits Markdown into independent top-level blocks in a single linear pass.
 * Preserves atomic multi-line constructs (fenced code, display math, `<details>`,
 * loose lists, and indented code blocks) so every block can be parsed and
 * memoized independently without changing rendered Markdown semantics.
 */
export const splitMarkdownIntoBlocks = (
  content: string,
  baseOffset = 0,
): MarkdownBlock[] => {
  if (!content) return [];

  const blocks: MarkdownBlock[] = [];
  let fence: ActiveFence | null = null;
  let inDollarMath = false;
  let inBracketMath = false;
  let detailsDepth = 0;

  let blockStart = -1;
  let lastNonBlankEnd = -1;
  let blockKind: BlockKind = BlockKind.None;
  let hasPendingBlank = false;

  let cursor = 0;
  while (cursor < content.length) {
    const lineStart = cursor;
    const newlineIdx = content.indexOf('\n', cursor);
    const lineEnd = newlineIdx === -1 ? content.length : newlineIdx;
    cursor = newlineIdx === -1 ? content.length : newlineIdx + 1;

    const rawLine = lineEnd > lineStart && content[lineEnd - 1] === '\r'
      ? content.slice(lineStart, lineEnd - 1)
      : content.slice(lineStart, lineEnd);
    const isBlank = rawLine.trim().length === 0;

    if (isBlank) {
      if (
        blockStart !== -1
        && fence === null
        && !inDollarMath
        && !inBracketMath
        && detailsDepth === 0
      ) {
        hasPendingBlank = true;
      }
      continue;
    }

    if (blockStart === -1) {
      blockStart = lineStart;
      blockKind = classifyBlockStart(rawLine);
    } else if (hasPendingBlank) {
      if (continuesPreviousBlock(blockKind, rawLine)) {
        hasPendingBlank = false;
      } else {
        blocks.push({
          key: `block-${baseOffset + blockStart}`,
          start: baseOffset + blockStart,
          end: baseOffset + lastNonBlankEnd,
          content: content.slice(blockStart, lastNonBlankEnd),
        });
        blockStart = lineStart;
        blockKind = classifyBlockStart(rawLine);
        hasPendingBlank = false;
      }
    }

    lastNonBlankEnd = lineEnd;

    if (fence !== null) {
      if (isFenceClosing(rawLine, fence)) {
        fence = null;
      }
      continue;
    }

    if (!inDollarMath && !inBracketMath) {
      const opening = matchFenceOpening(rawLine, blockKind);
      if (opening) {
        fence = opening;
        continue;
      }
    }

    const proseLine = stripInlineCodeFromLine(rawLine);

    if (proseLine.includes('$$')) {
      const dollarPairs = countUnescapedDoubleDollars(proseLine);
      if (dollarPairs % 2 === 1) {
        inDollarMath = !inDollarMath;
      }
    }

    if (!inDollarMath) {
      inBracketMath = updateBracketMathState(proseLine, inBracketMath);
    }

    if (!inDollarMath && !inBracketMath) {
      detailsDepth = updateDetailsDepth(proseLine, detailsDepth);
    }
  }

  if (blockStart !== -1 && lastNonBlankEnd >= blockStart) {
    blocks.push({
      key: `block-${baseOffset + blockStart}`,
      start: baseOffset + blockStart,
      end: baseOffset + lastNonBlankEnd,
      content: content.slice(blockStart, lastNonBlankEnd),
    });
  }

  return blocks;
};

/**
 * Stateful streaming splitter modeled after DSH's frozen-prefix + active-tail
 * strategy. When new tokens append to the end of `content`, previously settled
 * blocks keep identical object references and keys, and only the last 2 blocks
 * are re-scanned (`O(1)` per streaming frame).
 */
export class IncrementalMarkdownBlockSplitter {
  private prevContent = '';
  private frozenBlocks: MarkdownBlock[] = [];
  private tailStart = 0;
  private cachedBlocks: MarkdownBlock[] = [];

  update(content: string): MarkdownBlock[] {
    if (content === this.prevContent) return this.cachedBlocks;
    if (!content) {
      this.reset();
      return this.cachedBlocks;
    }

    if (!this.prevContent || !content.startsWith(this.prevContent)) {
      this.reset();
    }

    const tailBlocks = splitMarkdownIntoBlocks(content.slice(this.tailStart), this.tailStart);
    const freezeCount = Math.max(0, tailBlocks.length - INCREMENTAL_TAIL_BLOCK_COUNT);
    if (freezeCount > 0) {
      for (let i = 0; i < freezeCount; i += 1) {
        this.frozenBlocks.push(tailBlocks[i]);
      }
      this.tailStart = tailBlocks[freezeCount].start;
    }

    const activeTail = freezeCount > 0 ? tailBlocks.slice(freezeCount) : tailBlocks;
    this.prevContent = content;
    this.cachedBlocks = this.frozenBlocks.length === 0
      ? activeTail
      : [...this.frozenBlocks, ...activeTail];
    return this.cachedBlocks;
  }

  reset(): void {
    this.prevContent = '';
    this.frozenBlocks = [];
    this.tailStart = 0;
    this.cachedBlocks = [];
  }
}

/**
 * Detects whether a block (typically the live streaming tail) ends inside an
 * unclosed `$$` or `\[` display math construct so KaTeX can defer until closed.
 */
export const hasUnclosedDisplayMath = (blockContent: string): boolean => {
  if (!blockContent.includes('$$') && !blockContent.includes('\\[')) return false;

  let fence: ActiveFence | null = null;
  let inDollarMath = false;
  let inBracketMath = false;
  let cursor = 0;

  while (cursor < blockContent.length) {
    const lineStart = cursor;
    const newlineIdx = blockContent.indexOf('\n', cursor);
    const lineEnd = newlineIdx === -1 ? blockContent.length : newlineIdx;
    cursor = newlineIdx === -1 ? blockContent.length : newlineIdx + 1;

    const rawLine = lineEnd > lineStart && blockContent[lineEnd - 1] === '\r'
      ? blockContent.slice(lineStart, lineEnd - 1)
      : blockContent.slice(lineStart, lineEnd);

    if (fence !== null) {
      if (isFenceClosing(rawLine, fence)) fence = null;
      continue;
    }

    if (!inDollarMath && !inBracketMath) {
      const opening = matchFenceOpening(rawLine, BlockKind.UnorderedList);
      if (opening) {
        fence = opening;
        continue;
      }
    }

    const proseLine = stripInlineCodeFromLine(rawLine);
    if (proseLine.includes('$$')) {
      if (countUnescapedDoubleDollars(proseLine) % 2 === 1) {
        inDollarMath = !inDollarMath;
      }
    }
    if (!inDollarMath) {
      inBracketMath = updateBracketMathState(proseLine, inBracketMath);
    }
  }

  return inDollarMath || inBracketMath;
};

/**
 * Extracts document-level link reference definitions (`[id]: url`) and detects
 * GFM footnote definitions (`[^id]: ...`) outside fenced code blocks.
 */
export const scanMarkdownDocumentMetadata = (content: string): MarkdownMetadataSummary => {
  if (!content.includes(']:')) {
    return { referenceDefinitions: '', hasFootnotes: false };
  }

  const refDefs: string[] = [];
  let hasFootnotes = false;
  let fence: ActiveFence | null = null;
  let cursor = 0;

  while (cursor < content.length) {
    const lineStart = cursor;
    const newlineIdx = content.indexOf('\n', cursor);
    const lineEnd = newlineIdx === -1 ? content.length : newlineIdx;
    cursor = newlineIdx === -1 ? content.length : newlineIdx + 1;

    const rawLine = lineEnd > lineStart && content[lineEnd - 1] === '\r'
      ? content.slice(lineStart, lineEnd - 1)
      : content.slice(lineStart, lineEnd);

    if (fence !== null) {
      if (isFenceClosing(rawLine, fence)) fence = null;
      continue;
    }

    const opening = matchFenceOpening(rawLine, BlockKind.Other);
    if (opening) {
      fence = opening;
      continue;
    }

    if (FOOTNOTE_DEF_LINE_RE.test(rawLine)) {
      hasFootnotes = true;
    } else if (LINK_REF_DEF_LINE_RE.test(rawLine)) {
      refDefs.push(rawLine);
    }
  }

  return {
    referenceDefinitions: refDefs.join('\n'),
    hasFootnotes,
  };
};

const isAtomicSpecialBlock = (blockContent: string): boolean => {
  // Preserve the indentation that distinguishes code blocks from prose.
  const firstLine = blockContent.split('\n', 1)[0];
  const trimmed = blockContent.trimStart();
  return classifyBlockStart(firstLine) !== BlockKind.Other
    || trimmed.startsWith('```')
    || trimmed.startsWith('~~~')
    || trimmed.startsWith('$$')
    || trimmed.startsWith('\\[')
    || trimmed.startsWith('|')
    || /^<details\b/i.test(trimmed);
};

/**
 * For extreme single-block plain-text walls (>32 KB without blank lines) inside
 * an oversized document, splits the block on safe newline boundaries so
 * progressive rich-Markdown loading never stalls on a giant monolithic block.
 */
export const splitOversizedPlainBlocks = (blocks: MarkdownBlock[]): MarkdownBlock[] => {
  const result: MarkdownBlock[] = [];
  for (const block of blocks) {
    if (
      block.content.length <= LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD
      || isAtomicSpecialBlock(block.content)
      || !block.content.includes('\n')
    ) {
      result.push(block);
      continue;
    }

    let chunkStart = 0;
    let chunkIndex = 0;
    while (chunkStart < block.content.length) {
      if (block.content.length - chunkStart <= LARGE_MARKDOWN_SINGLE_BLOCK_CHUNK_SIZE) {
        result.push({
          key: `${block.key}-chunk-${chunkIndex}`,
          start: block.start + chunkStart,
          end: block.end,
          content: block.content.slice(chunkStart),
        });
        break;
      }
      const targetEnd = chunkStart + LARGE_MARKDOWN_SINGLE_BLOCK_CHUNK_SIZE;
      let splitAt = block.content.indexOf('\n', targetEnd);
      if (splitAt === -1 || splitAt - chunkStart > LARGE_MARKDOWN_SINGLE_BLOCK_SPLIT_THRESHOLD) {
        splitAt = block.content.lastIndexOf('\n', targetEnd);
      }
      if (splitAt <= chunkStart) {
        result.push({
          key: `${block.key}-chunk-${chunkIndex}`,
          start: block.start + chunkStart,
          end: block.end,
          content: block.content.slice(chunkStart),
        });
        break;
      }
      result.push({
        key: `${block.key}-chunk-${chunkIndex}`,
        start: block.start + chunkStart,
        end: block.start + splitAt,
        content: block.content.slice(chunkStart, splitAt),
      });
      chunkStart = splitAt + 1;
      chunkIndex += 1;
    }
  }
  return result;
};

const isSingleHeadingBlock = (blockContent: string): boolean => (
  !blockContent.includes('\n') && ATX_HEADING_LINE_RE.test(blockContent)
);

/**
 * Estimates the vertical pixel footprint of a batch of Markdown blocks so
 * `content-visibility: auto` chunks reserve a realistic scrollbar height before
 * first paint (`contain-intrinsic-block-size: auto <px>` replaces it with the
 * measured height once laid out).
 */
export const estimateMarkdownBlocksHeight = (
  blocks: readonly MarkdownBlock[],
  compact = false,
): number => {
  if (blocks.length === 0) return MIN_CHUNK_INTRINSIC_HEIGHT_PX;

  const lineHeight = compact ? ESTIMATED_COMPACT_LINE_HEIGHT_PX : ESTIMATED_LINE_HEIGHT_PX;
  const blockGap = compact ? ESTIMATED_COMPACT_BLOCK_GAP_PX : ESTIMATED_BLOCK_GAP_PX;
  let visualLines = 0;

  for (const block of blocks) {
    const text = block.content;
    let lineStart = 0;
    while (lineStart <= text.length) {
      const nl = text.indexOf('\n', lineStart);
      const lineEnd = nl === -1 ? text.length : nl;
      const lineLen = lineEnd - lineStart;
      visualLines += Math.max(1, Math.ceil(lineLen / ESTIMATED_CHARS_PER_VISUAL_LINE));
      if (nl === -1) break;
      lineStart = nl + 1;
    }
  }

  const rawHeight = visualLines * lineHeight + Math.max(0, blocks.length - 1) * blockGap;
  return Math.max(
    MIN_CHUNK_INTRINSIC_HEIGHT_PX,
    Math.min(MAX_CHUNK_INTRINSIC_HEIGHT_PX, rawHeight),
  );
};

/**
 * Batches settled top-level blocks into moderate chunks (~16 blocks / ~8 KB) so
 * long documents pay far fewer parser invocations and can skip offscreen layout
 * and paint via CSS `content-visibility: auto`.
 */
export const groupMarkdownBlocksIntoChunks = (
  blocks: readonly MarkdownBlock[],
  compact = false,
): MarkdownChunk[] => {
  if (blocks.length === 0) return [];

  const chunks: MarkdownChunk[] = [];
  let currentBlocks: MarkdownBlock[] = [];
  let currentChars = 0;

  const flushChunk = (): void => {
    if (currentBlocks.length === 0) return;
    const content = currentBlocks.length === 1
      ? currentBlocks[0].content
      : currentBlocks.map(block => block.content).join('\n\n');
    chunks.push({
      key: `chunk-${currentBlocks[0].start}`,
      blocks: currentBlocks,
      content,
      charCount: content.length,
      estimatedHeight: estimateMarkdownBlocksHeight(currentBlocks, compact),
    });
    currentBlocks = [];
    currentChars = 0;
  };

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const nextChars = currentChars + (currentBlocks.length > 0 ? 2 : 0) + block.content.length;
    const wouldExceedBlocks = currentBlocks.length >= MARKDOWN_CHUNK_TARGET_BLOCKS;
    const wouldExceedChars = nextChars > MARKDOWN_CHUNK_TARGET_CHARS;

    if (currentBlocks.length > 0 && (wouldExceedBlocks || wouldExceedChars)) {
      const lastBlock = currentBlocks[currentBlocks.length - 1];
      const keepHeadingWithBody = (
        isSingleHeadingBlock(lastBlock.content)
        && currentBlocks.length === MARKDOWN_CHUNK_TARGET_BLOCKS
        && nextChars <= MARKDOWN_CHUNK_TARGET_CHARS * 1.5
      );
      if (!keepHeadingWithBody) {
        flushChunk();
      }
    }

    currentBlocks.push(block);
    currentChars += (currentBlocks.length > 1 ? 2 : 0) + block.content.length;
  }

  flushChunk();
  return chunks;
};

/**
 * Groups live-streaming blocks into fixed-index slots of 16 blocks so earlier
 * frozen blocks never change container or remount as new blocks stream in.
 */
export const groupStreamingBlocksIntoChunks = (
  blocks: readonly MarkdownBlock[],
  compact = false,
): StreamingMarkdownChunk[] => {
  if (blocks.length === 0) return [];

  const chunks: StreamingMarkdownChunk[] = [];
  for (let i = 0; i < blocks.length; i += MARKDOWN_STREAMING_CHUNK_BLOCKS) {
    const slice = blocks.slice(i, i + MARKDOWN_STREAMING_CHUNK_BLOCKS);
    chunks.push({
      key: `stream-chunk-${i}-${slice[0].start}`,
      blocks: slice,
      estimatedHeight: estimateMarkdownBlocksHeight(slice, compact),
    });
  }
  return chunks;
};

/**
 * Whether a settled document is large enough to benefit from automatic
 * background/viewport chunk mounting so initial paint stays responsive.
 * Normal and long replies (including short-paragraph articles with 120+ blocks
 * but small byte size) mount all chunks immediately with zero truncation.
 */
export const shouldDeferMarkdownChunks = (
  contentLength: number,
  chunkCount: number,
): boolean => (
  contentLength > MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD
  && chunkCount > MARKDOWN_DEFERRED_INITIAL_CHUNKS
);
