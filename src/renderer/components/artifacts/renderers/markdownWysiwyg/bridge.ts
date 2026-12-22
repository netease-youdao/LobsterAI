import type { Content, Definition, FootnoteDefinition, FootnoteReference, List, ListItem, PhrasingContent, Root, Table, TableCell, TableRow } from 'mdast';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { Fragment, type Mark, type Node as PmNode } from 'prosemirror-model';
// @ts-ignore remark-gfm plugin tuple typing differs across unified minor versions
import remarkGfm from 'remark-gfm';
// @ts-ignore remark-math plugin typing differs across unified minor versions
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { safeUrlTransform } from '@/components/MarkdownContent';
import { isMarkdownHtmlBreak } from '@/utils/remarkMarkdownLayout';
import { remarkPandocInlineMath } from '@/utils/remarkPandocInlineMath';

import { MarkdownMark, MarkdownNode, markdownWysiwygSchema, MathDelimiter, TableAlign } from './schema';

const schema = markdownWysiwygSchema;

const MARKDOWN_PARSER = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkMath)
  .use(remarkPandocInlineMath)
  .freeze();

const FRONTMATTER_RE = /^---\n[\s\S]*?\n(?:---|\.\.\.)(?=\n|$)/;
const DETAILS_OPEN_RE = /^\s*<details(?:\s[^>]*)?>/i;
const DETAILS_CLOSE_RE = /<\/details>\s*$/i;
const BLOCK_BRACKET_MATH_RE = /^\\\[([\s\S]+?)\\\]$/;
const INLINE_PAREN_MATH_RE = /(?<!\\)\\\((.+?)\\\)/g;
const COMMONMARK_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

interface LinkDefinitionEntry {
  url: string;
  title: string | null;
}

export interface OriginalBlockRecord {
  node: PmNode;
  raw: string;
  gapBefore: string;
  sourceFrom: number;
}

export interface ParsedMarkdownSnapshot {
  hasBom: boolean;
  lineEnding: string;
  leading: string;
  trailing: string;
  blocks: readonly OriginalBlockRecord[];
  wasEmpty: boolean;
}

export interface ParsedMarkdownDocument {
  doc: PmNode;
  snapshot: ParsedMarkdownSnapshot;
}

interface ParseContext {
  body: string;
  definitions: Map<string, LinkDefinitionEntry>;
}

interface MdastInlineMathNode {
  type: 'inlineMath';
  value: string;
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

interface MdastMathNode {
  type: 'math';
  value: string;
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

type ExtendedContent = Content | MdastInlineMathNode | MdastMathNode | FootnoteDefinition | FootnoteReference;

function normalizeAlign(align: string | null | undefined): TableAlign | null {
  if (align === TableAlign.Left || align === TableAlign.Center || align === TableAlign.Right) return align;
  return null;
}

function collectDefinitions(root: Root): Map<string, LinkDefinitionEntry> {
  const definitions = new Map<string, LinkDefinitionEntry>();
  const walk = (node: { children?: ExtendedContent[] }): void => {
    if (!node.children) return;
    for (const child of node.children) {
      if (child.type === 'definition') {
        const def = child as Definition;
        const id = normalizeIdentifier(def.identifier);
        if (id && !definitions.has(id)) {
          definitions.set(id, { url: def.url, title: def.title ?? null });
        }
      } else if ('children' in child && Array.isArray(child.children)) {
        walk(child as { children?: ExtendedContent[] });
      }
    }
  };
  walk(root as unknown as { children?: ExtendedContent[] });
  return definitions;
}

function splitLatexParenText(text: string, marks: readonly Mark[], rawSlice?: string): PmNode[] {
  if (!text) return [];
  const source = rawSlice && rawSlice.includes('\\(') ? rawSlice : null;
  if (!source) {
    return [schema.text(text, marks)];
  }
  const result: PmNode[] = [];
  let cursor = 0;
  let matchedAny = false;
  INLINE_PAREN_MATH_RE.lastIndex = 0;
  for (const match of source.matchAll(INLINE_PAREN_MATH_RE)) {
    const start = match.index ?? 0;
    const inner = match[1].trim();
    if (!inner) continue;
    matchedAny = true;
    if (start > cursor) {
      const plain = source.slice(cursor, start).replace(COMMONMARK_ESCAPE_RE, '$1');
      if (plain) result.push(schema.text(plain, marks));
    }
    result.push(schema.nodes[MarkdownNode.MathInline].create({
      latex: inner,
      delimiter: MathDelimiter.Paren,
    }));
    cursor = start + match[0].length;
  }
  if (!matchedAny) {
    return [schema.text(text, marks)];
  }
  if (cursor < source.length) {
    const tail = source.slice(cursor).replace(COMMONMARK_ESCAPE_RE, '$1');
    if (tail) result.push(schema.text(tail, marks));
  }
  return result;
}

function convertTextWithBreaks(
  text: string,
  marks: readonly Mark[],
  preserveSingleNewlines: boolean,
  rawSlice?: string,
): PmNode[] {
  if (!text) return [];
  if (!preserveSingleNewlines || !text.includes('\n')) {
    return splitLatexParenText(text, marks, rawSlice);
  }
  const parts = text.split('\n');
  const rawParts = rawSlice ? rawSlice.split('\n') : undefined;
  const nodes: PmNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) nodes.push(schema.nodes[MarkdownNode.HardBreak].create());
    if (parts[i]) nodes.push(...splitLatexParenText(parts[i], marks, rawParts?.[i]));
  }
  return nodes;
}

function addMark(marks: readonly Mark[], mark: Mark): readonly Mark[] {
  return mark.addToSet(marks);
}

function convertInlineNodes(
  children: readonly ExtendedContent[],
  marks: readonly Mark[],
  ctx: ParseContext,
  inTableCell: boolean,
): PmNode[] {
  const output: PmNode[] = [];
  for (const child of children) {
    switch (child.type) {
      case 'text': {
        const rawText = rawSliceForRange(ctx, child.position?.start?.offset, child.position?.end?.offset, '');
        output.push(...convertTextWithBreaks(child.value, marks, inTableCell, rawText || undefined));
        break;
      }
      case 'strong': {
        const nextMarks = addMark(marks, schema.marks[MarkdownMark.Strong].create());
        output.push(...convertInlineNodes(child.children as ExtendedContent[], nextMarks, ctx, inTableCell));
        break;
      }
      case 'emphasis': {
        const nextMarks = addMark(marks, schema.marks[MarkdownMark.Em].create());
        output.push(...convertInlineNodes(child.children as ExtendedContent[], nextMarks, ctx, inTableCell));
        break;
      }
      case 'delete': {
        const nextMarks = addMark(marks, schema.marks[MarkdownMark.Strike].create());
        output.push(...convertInlineNodes(child.children as ExtendedContent[], nextMarks, ctx, inTableCell));
        break;
      }
      case 'inlineCode': {
        if (child.value) {
          const nextMarks = addMark(marks, schema.marks[MarkdownMark.Code].create());
          output.push(schema.text(child.value, nextMarks));
        }
        break;
      }
      case 'break': {
        output.push(schema.nodes[MarkdownNode.HardBreak].create());
        break;
      }
      case 'link': {
        const href = safeUrlTransform(child.url);
        const nextMarks = href
          ? addMark(marks, schema.marks[MarkdownMark.Link].create({ href, title: child.title ?? null }))
          : marks;
        const inner = convertInlineNodes(child.children as ExtendedContent[], nextMarks, ctx, inTableCell);
        if (inner.length) {
          output.push(...inner);
        } else if (href) {
          output.push(schema.text(href, nextMarks));
        }
        break;
      }
      case 'linkReference': {
        const def = ctx.definitions.get(normalizeIdentifier(child.identifier));
        const href = def ? safeUrlTransform(def.url) : '';
        const nextMarks = href
          ? addMark(marks, schema.marks[MarkdownMark.Link].create({ href, title: def?.title ?? null }))
          : marks;
        const inner = convertInlineNodes(child.children as ExtendedContent[], nextMarks, ctx, inTableCell);
        if (inner.length) {
          output.push(...inner);
        } else if (child.label) {
          output.push(schema.text(child.label, nextMarks));
        }
        break;
      }
      case 'image': {
        output.push(schema.nodes[MarkdownNode.Image].create({
          src: child.url ?? '',
          alt: child.alt ?? '',
          title: child.title ?? null,
        }));
        break;
      }
      case 'imageReference': {
        const def = ctx.definitions.get(normalizeIdentifier(child.identifier));
        if (def) {
          output.push(schema.nodes[MarkdownNode.Image].create({
            src: def.url,
            alt: child.alt ?? '',
            title: def.title ?? null,
          }));
        } else {
          output.push(schema.text(`![${child.alt ?? ''}][${child.label ?? child.identifier}]`, marks));
        }
        break;
      }
      case 'inlineMath': {
        const rawStart = child.position?.start?.offset;
        const rawEnd = child.position?.end?.offset;
        const rawSlice = typeof rawStart === 'number' && typeof rawEnd === 'number'
          ? ctx.body.slice(rawStart, rawEnd)
          : '';
        const delimiter = rawSlice.startsWith('$$') ? MathDelimiter.DoubleDollar : MathDelimiter.Dollar;
        output.push(schema.nodes[MarkdownNode.MathInline].create({
          latex: child.value,
          delimiter,
        }));
        break;
      }
      case 'footnoteReference': {
        output.push(schema.nodes[MarkdownNode.FootnoteRef].create({
          identifier: child.identifier,
          label: child.label ?? child.identifier,
        }));
        break;
      }
      case 'html': {
        if (isMarkdownHtmlBreak(child.value)) {
          output.push(schema.nodes[MarkdownNode.HardBreak].create());
        } else {
          output.push(schema.nodes[MarkdownNode.HtmlInline].create({ raw: child.value }));
        }
        break;
      }
      default: {
        if ('value' in child && typeof child.value === 'string' && child.value) {
          output.push(schema.text(child.value, marks));
        } else if ('children' in child && Array.isArray(child.children)) {
          output.push(...convertInlineNodes(child.children as ExtendedContent[], marks, ctx, inTableCell));
        }
        break;
      }
    }
  }
  return output;
}

function convertParagraph(
  children: readonly PhrasingContent[],
  ctx: ParseContext,
  startOffset?: number,
  endOffset?: number,
): PmNode {
  // Detect \[...\] display math written as a standalone paragraph from raw source
  // (remark-parse unescapes \[ and \] into literal [ and ]).
  const rawParagraph = rawSliceForRange(ctx, startOffset, endOffset, '').trim();
  if (rawParagraph.startsWith('\\[') && rawParagraph.endsWith('\\]')) {
    const match = BLOCK_BRACKET_MATH_RE.exec(rawParagraph);
    if (match) {
      return schema.nodes[MarkdownNode.MathBlock].create({
        latex: match[1].trim(),
        delimiter: MathDelimiter.Bracket,
      });
    }
  }
  const inline = convertInlineNodes(children as ExtendedContent[], [], ctx, false);
  return schema.nodes[MarkdownNode.Paragraph].create(null, inline);
}

function convertTable(node: Table, ctx: ParseContext): PmNode {
  const alignments = (node.align ?? []).map(normalizeAlign);
  const rows: PmNode[] = [];
  const columnCount = Math.max(
    1,
    alignments.length,
    ...node.children.map(row => row.children.length),
  );

  for (let rowIndex = 0; rowIndex < node.children.length; rowIndex++) {
    const mdRow: TableRow = node.children[rowIndex];
    const isHeader = rowIndex === 0;
    const cellType = isHeader ? schema.nodes[MarkdownNode.TableHeader] : schema.nodes[MarkdownNode.TableCell];
    const cells: PmNode[] = [];
    for (let colIndex = 0; colIndex < columnCount; colIndex++) {
      const mdCell: TableCell | undefined = mdRow.children[colIndex];
      const inline = mdCell ? convertInlineNodes(mdCell.children as ExtendedContent[], [], ctx, true) : [];
      const paragraph = schema.nodes[MarkdownNode.Paragraph].create(null, inline);
      cells.push(cellType.create({ align: alignments[colIndex] ?? null }, paragraph));
    }
    rows.push(schema.nodes[MarkdownNode.TableRow].create(null, cells));
  }

  if (rows.length === 0) {
    const emptyHeader = schema.nodes[MarkdownNode.TableHeader].create(null, schema.nodes[MarkdownNode.Paragraph].create());
    rows.push(schema.nodes[MarkdownNode.TableRow].create(null, [emptyHeader]));
  }
  return schema.nodes[MarkdownNode.Table].create(null, rows);
}

function convertListItem(item: ListItem, asTask: boolean, ctx: ParseContext): PmNode {
  const children = convertBlockSequence(item.children as ExtendedContent[], ctx);
  // ProseMirror list_item / task_item requires a paragraph as its first child.
  if (children.length === 0 || children[0].type !== schema.nodes[MarkdownNode.Paragraph]) {
    children.unshift(schema.nodes[MarkdownNode.Paragraph].create());
  }
  if (asTask) {
    return schema.nodes[MarkdownNode.TaskItem].create({ checked: Boolean(item.checked) }, children);
  }
  return schema.nodes[MarkdownNode.ListItem].create(null, children);
}

function convertList(list: List, ctx: ParseContext): PmNode {
  const tight = !list.spread;
  if (list.ordered) {
    const items = list.children.map(item => convertListItem(item, false, ctx));
    if (!items.length) items.push(schema.nodes[MarkdownNode.ListItem].create(null, schema.nodes[MarkdownNode.Paragraph].create()));
    return schema.nodes[MarkdownNode.OrderedList].create(
      { order: typeof list.start === 'number' && list.start >= 0 ? list.start : 1, tight },
      items,
    );
  }
  const hasAnyTask = list.children.some(item => typeof item.checked === 'boolean');
  const allTasks = hasAnyTask && list.children.every(item => typeof item.checked === 'boolean');
  if (allTasks) {
    const items = list.children.map(item => convertListItem(item, true, ctx));
    return schema.nodes[MarkdownNode.TaskList].create({ tight }, items);
  }
  const items = list.children.map(item => convertListItem(item, typeof item.checked === 'boolean', ctx));
  if (!items.length) items.push(schema.nodes[MarkdownNode.ListItem].create(null, schema.nodes[MarkdownNode.Paragraph].create()));
  return schema.nodes[MarkdownNode.BulletList].create({ tight }, items);
}

function rawSliceForRange(ctx: ParseContext, start?: number, end?: number, fallback = ''): string {
  if (typeof start === 'number' && typeof end === 'number' && start >= 0 && end >= start) {
    return ctx.body.slice(start, end);
  }
  return fallback;
}

function convertSingleBlock(node: ExtendedContent, ctx: ParseContext): PmNode | null {
  switch (node.type) {
    case 'paragraph':
      return convertParagraph(node.children, ctx, node.position?.start?.offset, node.position?.end?.offset);
    case 'heading': {
      const level = Math.min(6, Math.max(1, node.depth));
      const inline = convertInlineNodes(node.children as ExtendedContent[], [], ctx, false);
      return schema.nodes[MarkdownNode.Heading].create({ level }, inline);
    }
    case 'blockquote': {
      const children = convertBlockSequence(node.children as ExtendedContent[], ctx);
      if (!children.length) children.push(schema.nodes[MarkdownNode.Paragraph].create());
      return schema.nodes[MarkdownNode.Blockquote].create(null, children);
    }
    case 'list':
      return convertList(node, ctx);
    case 'code': {
      const language = [node.lang, node.meta].filter(Boolean).join(' ').trim();
      const text = node.value ? schema.text(node.value) : null;
      return schema.nodes[MarkdownNode.CodeBlock].create({ language }, text ?? undefined);
    }
    case 'thematicBreak':
      return schema.nodes[MarkdownNode.HorizontalRule].create();
    case 'table':
      return convertTable(node, ctx);
    case 'math':
      return schema.nodes[MarkdownNode.MathBlock].create({
        latex: node.value,
        delimiter: MathDelimiter.DoubleDollar,
      });
    case 'html':
      return schema.nodes[MarkdownNode.HtmlBlock].create({ raw: node.value });
    case 'footnoteDefinition': {
      const raw = rawSliceForRange(ctx, node.position?.start?.offset, node.position?.end?.offset, `[^${node.label ?? node.identifier}]:`);
      return schema.nodes[MarkdownNode.FootnoteDef].create({
        identifier: node.identifier,
        label: node.label ?? node.identifier,
        raw,
      });
    }
    case 'definition': {
      const raw = rawSliceForRange(
        ctx,
        node.position?.start?.offset,
        node.position?.end?.offset,
        `[${node.label ?? node.identifier}]: ${node.url}${node.title ? ` "${node.title}"` : ''}`,
      );
      return schema.nodes[MarkdownNode.LinkDefinitions].create({ raw });
    }
    default:
      return null;
  }
}

interface GroupedBlock {
  pmNode: PmNode;
  startOffset: number | null;
  endOffset: number | null;
}

function findDetailsClosingIndex(nodes: readonly ExtendedContent[], startIndex: number): number {
  let depth = 0;
  for (let i = startIndex; i < nodes.length; i++) {
    const item = nodes[i];
    if (item.type !== 'html') continue;
    const opens = (item.value.match(/<details(?:\s[^>]*)?>/gi) ?? []).length;
    const closes = (item.value.match(/<\/details>/gi) ?? []).length;
    depth += opens - closes;
    if (depth <= 0) return i;
  }
  return startIndex;
}

function convertTopLevelBlocks(nodes: readonly ExtendedContent[], ctx: ParseContext): GroupedBlock[] {
  const result: GroupedBlock[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const child = nodes[i];

    // Group consecutive link definitions into one subtle definitions block.
    if (child.type === 'definition') {
      let endIndex = i;
      while (endIndex + 1 < nodes.length && nodes[endIndex + 1].type === 'definition') {
        endIndex++;
      }
      const startOffset = child.position?.start?.offset ?? null;
      const endOffset = nodes[endIndex].position?.end?.offset ?? null;
      const raw = startOffset !== null && endOffset !== null
        ? ctx.body.slice(startOffset, endOffset)
        : nodes.slice(i, endIndex + 1).map(n => {
            const def = n as Definition;
            return `[${def.label ?? def.identifier}]: ${def.url}${def.title ? ` "${def.title}"` : ''}`;
          }).join('\n');
      result.push({
        pmNode: schema.nodes[MarkdownNode.LinkDefinitions].create({ raw }),
        startOffset,
        endOffset,
      });
      i = endIndex;
      continue;
    }

    // Group multi-node <details>...</details> spans into a single raw HTML block so inner content stays intact.
    if (child.type === 'html' && DETAILS_OPEN_RE.test(child.value) && !DETAILS_CLOSE_RE.test(child.value)) {
      const closeIndex = findDetailsClosingIndex(nodes, i);
      if (closeIndex > i) {
        const startOffset = child.position?.start?.offset ?? null;
        const endOffset = nodes[closeIndex].position?.end?.offset ?? null;
        if (startOffset !== null && endOffset !== null) {
          result.push({
            pmNode: schema.nodes[MarkdownNode.HtmlBlock].create({ raw: ctx.body.slice(startOffset, endOffset) }),
            startOffset,
            endOffset,
          });
          i = closeIndex;
          continue;
        }
      }
    }

    const pmNode = convertSingleBlock(child, ctx);
    if (!pmNode) continue;
    result.push({
      pmNode,
      startOffset: child.position?.start?.offset ?? null,
      endOffset: child.position?.end?.offset ?? null,
    });
  }
  return result;
}

function convertBlockSequence(nodes: readonly ExtendedContent[], ctx: ParseContext): PmNode[] {
  return convertTopLevelBlocks(nodes, ctx).map(item => item.pmNode);
}

/**
 * Parse a Markdown document into a ProseMirror doc plus an original-block snapshot
 * that enables surgical raw preservation for untouched top-level blocks.
 */
export function parseMarkdownToDoc(rawInput: string): ParsedMarkdownDocument {
  const hasBom = rawInput.startsWith('\uFEFF');
  const withoutBom = hasBom ? rawInput.slice(1) : rawInput;
  const lineEnding = withoutBom.match(/\r\n?|\n/)?.[0] ?? '\n';
  const normalized = withoutBom.replace(/\r\n?/g, '\n');

  const records: OriginalBlockRecord[] = [];
  const docChildren: PmNode[] = [];
  let bodyStart = 0;

  const fmMatch = FRONTMATTER_RE.exec(normalized);
  if (fmMatch) {
    const fmRaw = fmMatch[0];
    const fmNode = schema.nodes[MarkdownNode.Frontmatter].create({ raw: fmRaw });
    docChildren.push(fmNode);
    records.push({ node: fmNode, raw: fmRaw, gapBefore: '', sourceFrom: Number(hasBom) });
    bodyStart = fmRaw.length;
  }

  const body = normalized.slice(bodyStart);
  const root = MARKDOWN_PARSER.parse(body) as Root;
  const definitions = collectDefinitions(root);
  const ctx: ParseContext = { body, definitions };
  const grouped = convertTopLevelBlocks(root.children as ExtendedContent[], ctx);

  let leading = '';
  let trailing = '';
  let prevEnd = 0;

  for (const [index, block] of grouped.entries()) {
    const start = block.startOffset;
    const end = block.endOffset;
    let gapBefore = index === 0 && !fmMatch ? '' : '\n\n';
    let raw = '';
    if (start !== null && end !== null && start >= prevEnd && end >= start) {
      const gap = body.slice(prevEnd, start);
      if (index === 0 && !fmMatch) {
        leading = gap;
        gapBefore = '';
      } else {
        gapBefore = gap || '\n\n';
      }
      raw = body.slice(start, end);
      prevEnd = end;
    } else {
      raw = serializeBlock(block.pmNode);
    }
    docChildren.push(block.pmNode);
    records.push({ node: block.pmNode, raw, gapBefore, sourceFrom: Number(hasBom) + bodyStart + (start ?? prevEnd) });
  }

  if (grouped.length > 0) {
    trailing = body.slice(prevEnd);
  } else {
    trailing = body;
  }

  const wasEmpty = normalized.length === 0;
  if (docChildren.length === 0 || (docChildren.length === 1 && docChildren[0].type === schema.nodes[MarkdownNode.Frontmatter])) {
    docChildren.push(schema.nodes[MarkdownNode.Paragraph].create());
  }

  return {
    doc: schema.nodes[MarkdownNode.Doc].create(null, docChildren),
    snapshot: {
      hasBom,
      lineEnding,
      leading,
      trailing,
      blocks: records,
      wasEmpty,
    },
  };
}

/** Parse a pasted Markdown snippet into a ProseMirror Fragment. */
export function parseMarkdownFragment(text: string): Fragment {
  const { doc } = parseMarkdownToDoc(text);
  const blocks: PmNode[] = [];
  doc.forEach(child => {
    if (child.type !== schema.nodes[MarkdownNode.Frontmatter]) {
      blocks.push(child);
    }
  });
  return Fragment.fromArray(blocks);
}

// ---------------------------------------------------------------------------
// ProseMirror -> GFM Markdown serializer
// ---------------------------------------------------------------------------

function escapePlainText(text: string, inTableCell: boolean, atLineStart: boolean): string {
  let out = text
    .replace(/\\/g, '\\\\')
    .replace(/([`*~[\]])/g, '\\$1')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<');
  if (inTableCell) {
    out = out.replace(/\|/g, '\\|');
  }
  if (atLineStart) {
    out = out
      .replace(/^(#{1,6})(\s)/, '\\$1$2')
      .replace(/^([>+-])(\s)/, '\\$1$2')
      .replace(/^(\d+)([.)])(\s)/, '$1\\$2$3');
  }
  return out;
}

function escapeTableCodePipes(value: string): string {
  // In GFM table cells, micromark keeps a pipe inside inline code only when an
  // odd number of backslashes precedes it (even runs like `\\|` split the cell).
  const parts: string[] = [];
  let start = 0;
  let index = value.indexOf('|');
  while (index !== -1) {
    let before = index;
    while (before > start && value.charCodeAt(before - 1) === 92 /* '\\' */) {
      before--;
    }
    parts.push(value.slice(start, index));
    if ((index - before) % 2 === 0) parts.push('\\');
    start = index;
    index = value.indexOf('|', index + 1);
  }
  parts.push(value.slice(start));
  return parts.join('');
}

function escapeImageAlt(alt: string, inTableCell: boolean): string {
  let out = alt
    .replace(/\\/g, '\\\\')
    .replace(/([[\]])/g, '\\$1');
  if (inTableCell) {
    out = out.replace(/\|/g, '\\|');
  }
  return out;
}

function serializeInlineCode(value: string, inTableCell: boolean): string {
  // GFM table cells split on unescaped pipes even inside code spans.
  const prepared = inTableCell ? escapeTableCodePipes(value) : value;
  let longestRun = 0;
  for (const match of prepared.matchAll(/`+/g)) {
    if (match[0].length > longestRun) longestRun = match[0].length;
  }
  const fence = '`'.repeat(longestRun + 1);
  const needsSpace = prepared.startsWith('`') || prepared.endsWith('`')
    || (prepared.startsWith(' ') && prepared.endsWith(' ') && /\S/.test(prepared));
  return needsSpace ? `${fence} ${prepared} ${fence}` : `${fence}${prepared}${fence}`;
}

function serializeDestination(url: string): string {
  if (!url) return '';
  if (/[\s()<>]/.test(url)) return `<${url.replace(/[<>]/g, encodeURIComponent)}>`;
  return url;
}

function serializeTitle(title: string | null | undefined): string {
  if (!title) return '';
  return ` "${title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function wrapWithMarks(inner: string, marks: readonly Mark[]): string {
  // Apply inner marks first (strong/em/strike) and outer link last.
  const ordered = [...marks].sort((a, b) => {
    const rank = (name: string) => (name === MarkdownMark.Link ? 4 : name === MarkdownMark.Strike ? 3 : name === MarkdownMark.Strong ? 2 : name === MarkdownMark.Em ? 1 : 0);
    return rank(a.type.name) - rank(b.type.name);
  });

  let result = inner;
  for (const mark of ordered) {
    switch (mark.type.name) {
      case MarkdownMark.Em: {
        const leading = /^(\s*)/.exec(result)?.[1] ?? '';
        const trailing = /(\s*)$/.exec(result)?.[1] ?? '';
        const core = result.slice(leading.length, result.length - trailing.length);
        if (core) result = `${leading}*${core}*${trailing}`;
        break;
      }
      case MarkdownMark.Strong: {
        const leading = /^(\s*)/.exec(result)?.[1] ?? '';
        const trailing = /(\s*)$/.exec(result)?.[1] ?? '';
        const core = result.slice(leading.length, result.length - trailing.length);
        if (core) result = `${leading}**${core}**${trailing}`;
        break;
      }
      case MarkdownMark.Strike: {
        const leading = /^(\s*)/.exec(result)?.[1] ?? '';
        const trailing = /(\s*)$/.exec(result)?.[1] ?? '';
        const core = result.slice(leading.length, result.length - trailing.length);
        if (core) result = `${leading}~~${core}~~${trailing}`;
        break;
      }
      case MarkdownMark.Link: {
        const href = serializeDestination(String(mark.attrs.href ?? ''));
        const title = serializeTitle(mark.attrs.title);
        result = `[${result}](${href}${title})`;
        break;
      }
      default:
        break;
    }
  }
  return result;
}

function serializeInlineContent(parent: PmNode, inTableCell: boolean): string {
  interface Run {
    marks: readonly Mark[];
    parts: string[];
  }

  const runs: Run[] = [];
  let atLineStart = true;

  const sameNonCodeMarks = (a: readonly Mark[], b: readonly Mark[]): boolean => {
    if (a.length !== b.length) return false;
    return a.every((mark, idx) => mark.eq(b[idx]));
  };

  parent.forEach(child => {
    if (child.isText) {
      const text = child.text ?? '';
      const hasCode = child.marks.some(mark => mark.type.name === MarkdownMark.Code);
      const outerMarks = child.marks.filter(mark => mark.type.name !== MarkdownMark.Code);
      const segment = hasCode
        ? serializeInlineCode(text, inTableCell)
        : escapePlainText(text, inTableCell, atLineStart && outerMarks.length === 0);
      atLineStart = false;
      const last = runs[runs.length - 1];
      if (last && sameNonCodeMarks(last.marks, outerMarks)) {
        last.parts.push(segment);
      } else {
        runs.push({ marks: outerMarks, parts: [segment] });
      }
      return;
    }

    let atomText = '';
    switch (child.type.name) {
      case MarkdownNode.HardBreak:
        atomText = inTableCell ? '<br>' : '  \n';
        atLineStart = !inTableCell;
        break;
      case MarkdownNode.Image: {
        const alt = escapeImageAlt(String(child.attrs.alt ?? ''), inTableCell);
        const src = serializeDestination(String(child.attrs.src ?? ''));
        const title = serializeTitle(child.attrs.title);
        atomText = `![${alt}](${src}${title})`;
        atLineStart = false;
        break;
      }
      case MarkdownNode.MathInline: {
        const latex = String(child.attrs.latex ?? '');
        const delimiter = child.attrs.delimiter;
        if (delimiter === MathDelimiter.Paren) atomText = `\\(${latex}\\)`;
        else if (delimiter === MathDelimiter.DoubleDollar) atomText = `$$${latex}$$`;
        else atomText = `$${latex}$`;
        atLineStart = false;
        break;
      }
      case MarkdownNode.HtmlInline:
        atomText = String(child.attrs.raw ?? '');
        atLineStart = false;
        break;
      case MarkdownNode.FootnoteRef:
        atomText = `[^${String(child.attrs.label || child.attrs.identifier || '')}]`;
        atLineStart = false;
        break;
      default:
        break;
    }

    if (atomText) {
      const outerMarks = child.marks.filter(mark => mark.type.name !== MarkdownMark.Code);
      const last = runs[runs.length - 1];
      if (last && sameNonCodeMarks(last.marks, outerMarks)) {
        last.parts.push(atomText);
      } else {
        runs.push({ marks: outerMarks, parts: [atomText] });
      }
    }
  });

  return runs.map(run => wrapWithMarks(run.parts.join(''), run.marks)).join('');
}

function indentLines(text: string, prefix: string, firstLinePrefix = prefix): string {
  const lines = text.split('\n');
  return lines
    .map((line, index) => {
      const currentPrefix = index === 0 ? firstLinePrefix : prefix;
      return line.length === 0 ? currentPrefix.trimEnd() : `${currentPrefix}${line}`;
    })
    .join('\n');
}

function serializeListItem(item: PmNode, marker: string, tight: boolean): string {
  const indent = ' '.repeat(marker.length);
  const blocks: string[] = [];
  item.forEach(child => {
    blocks.push(serializeBlock(child));
  });
  if (!blocks.length) return marker.trimEnd();
  const separator = tight ? '\n' : '\n\n';
  const [first, ...rest] = blocks;
  const firstIndented = indentLines(first, indent, marker);
  if (!rest.length) return firstIndented;
  const restIndented = rest.map(block => indentLines(block, indent)).join(separator);
  return `${firstIndented}${separator}${restIndented}`;
}

function serializeList(node: PmNode): string {
  const tight = node.attrs.tight !== false;
  const separator = tight ? '\n' : '\n\n';
  const items: string[] = [];
  let order = node.type.name === MarkdownNode.OrderedList ? Number(node.attrs.order ?? 1) : 1;

  node.forEach(child => {
    let marker: string;
    if (child.type.name === MarkdownNode.TaskItem) {
      marker = child.attrs.checked ? '- [x] ' : '- [ ] ';
    } else if (node.type.name === MarkdownNode.OrderedList) {
      marker = `${order}. `;
      order++;
    } else {
      marker = '- ';
    }
    items.push(serializeListItem(child, marker, tight));
  });
  return items.join(separator);
}

function serializeTable(node: PmNode): string {
  const matrix: string[][] = [];
  let alignments: (TableAlign | null)[] = [];

  node.forEach((row, _offset, rowIndex) => {
    const cells: string[] = [];
    const rowAligns: (TableAlign | null)[] = [];
    row.forEach(cell => {
      const paragraphs: string[] = [];
      cell.forEach(paragraph => {
        paragraphs.push(serializeInlineContent(paragraph, true));
      });
      cells.push(paragraphs.join('<br><br>').trim());
      rowAligns.push(normalizeAlign(cell.attrs.align));
    });
    if (rowIndex === 0) alignments = rowAligns;
    else {
      rowAligns.forEach((align, idx) => {
        if (!alignments[idx] && align) alignments[idx] = align;
      });
    }
    matrix.push(cells);
  });

  if (!matrix.length) return '';
  const colCount = Math.max(1, ...matrix.map(row => row.length));
  const normalizeRow = (row: string[]) => Array.from({ length: colCount }, (_, idx) => row[idx] ?? '');
  const formatRow = (row: string[]) => `| ${normalizeRow(row).join(' | ')} |`;

  const separatorCells = Array.from({ length: colCount }, (_, idx) => {
    const align = alignments[idx];
    if (align === TableAlign.Left) return ':---';
    if (align === TableAlign.Center) return ':---:';
    if (align === TableAlign.Right) return '---:';
    return '---';
  });

  const [header, ...body] = matrix;
  return [
    formatRow(header),
    `| ${separatorCells.join(' | ')} |`,
    ...body.map(formatRow),
  ].join('\n');
}

function serializeCodeBlock(node: PmNode): string {
  const code = node.textContent;
  const language = String(node.attrs.language ?? '').trim();
  let longestFence = 2;
  for (const match of code.matchAll(/^`+/gm)) {
    if (match[0].length > longestFence) longestFence = match[0].length;
  }
  const fence = '`'.repeat(longestFence + 1);
  return code ? `${fence}${language}\n${code}\n${fence}` : `${fence}${language}\n${fence}`;
}

export function serializeBlock(node: PmNode): string {
  switch (node.type.name) {
    case MarkdownNode.Frontmatter:
    case MarkdownNode.HtmlBlock:
    case MarkdownNode.FootnoteDef:
    case MarkdownNode.LinkDefinitions:
      return String(node.attrs.raw ?? '');
    case MarkdownNode.Paragraph:
      return serializeInlineContent(node, false);
    case MarkdownNode.Heading: {
      const level = Math.min(6, Math.max(1, Number(node.attrs.level ?? 1)));
      const text = serializeInlineContent(node, false);
      return text ? `${'#'.repeat(level)} ${text}` : '#'.repeat(level);
    }
    case MarkdownNode.Blockquote: {
      const blocks: string[] = [];
      node.forEach(child => blocks.push(serializeBlock(child)));
      return blocks.join('\n\n').split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');
    }
    case MarkdownNode.BulletList:
    case MarkdownNode.OrderedList:
    case MarkdownNode.TaskList:
      return serializeList(node);
    case MarkdownNode.CodeBlock:
      return serializeCodeBlock(node);
    case MarkdownNode.HorizontalRule:
      return '---';
    case MarkdownNode.Table:
      return serializeTable(node);
    case MarkdownNode.MathBlock: {
      const latex = String(node.attrs.latex ?? '').trim();
      if (node.attrs.delimiter === MathDelimiter.Bracket) {
        return `\\[\n${latex}\n\\]`;
      }
      return `$$\n${latex}\n$$`;
    }
    default:
      return node.textContent;
  }
}

/**
 * Match current top-level blocks against original blocks using prefix/suffix
 * fast-paths and bounded LCS in the middle window, so untouched blocks emit
 * their exact original Markdown bytes.
 */
function matchOriginalBlocks(
  current: readonly PmNode[],
  original: readonly OriginalBlockRecord[],
): (number | null)[] {
  const matches: (number | null)[] = new Array(current.length).fill(null);
  const equal = (a: PmNode, b: PmNode) => a === b || a.eq(b);

  let prefix = 0;
  while (prefix < current.length && prefix < original.length && equal(current[prefix], original[prefix].node)) {
    matches[prefix] = prefix;
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < current.length - prefix
    && suffix < original.length - prefix
    && equal(current[current.length - 1 - suffix], original[original.length - 1 - suffix].node)
  ) {
    matches[current.length - 1 - suffix] = original.length - 1 - suffix;
    suffix++;
  }

  const curMidLen = current.length - prefix - suffix;
  const origMidLen = original.length - prefix - suffix;
  if (curMidLen <= 0 || origMidLen <= 0) return matches;

  // Bounded LCS keeps worst-case cost small on huge documents.
  if (curMidLen * origMidLen <= 40_000) {
    const dp: number[][] = Array.from({ length: curMidLen + 1 }, () => new Array<number>(origMidLen + 1).fill(0));
    for (let i = curMidLen - 1; i >= 0; i--) {
      for (let j = origMidLen - 1; j >= 0; j--) {
        if (equal(current[prefix + i], original[prefix + j].node)) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < curMidLen && j < origMidLen) {
      if (equal(current[prefix + i], original[prefix + j].node)) {
        matches[prefix + i] = prefix + j;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
  }
  return matches;
}

/**
 * Serialize a ProseMirror document back to Markdown, preserving original raw
 * text for untouched blocks, BOM, line endings, and surrounding whitespace.
 */
export function serializeDocToMarkdown(
  doc: PmNode, snapshot?: ParsedMarkdownSnapshot, onBlock?: (sourceFrom: number, raw: string) => void,
): string {
  const currentBlocks: PmNode[] = [];
  doc.forEach(child => {
    currentBlocks.push(child);
  });

  // An empty single paragraph in an originally empty document stays empty.
  if (
    currentBlocks.length === 1
    && currentBlocks[0].type === schema.nodes[MarkdownNode.Paragraph]
    && currentBlocks[0].content.size === 0
  ) {
    if (snapshot?.wasEmpty) return snapshot.hasBom ? '\uFEFF' : '';
    return snapshot?.hasBom ? '\uFEFF' : '';
  }

  // If the doc has only frontmatter + an empty placeholder paragraph and originally had no body blocks.
  const onlyFrontmatterAndPlaceholder = currentBlocks.length === 2
    && currentBlocks[0].type === schema.nodes[MarkdownNode.Frontmatter]
    && currentBlocks[1].type === schema.nodes[MarkdownNode.Paragraph]
    && currentBlocks[1].content.size === 0
    && snapshot?.blocks.length === 1
    && snapshot.blocks[0].node.type === schema.nodes[MarkdownNode.Frontmatter];

  const effectiveBlocks = onlyFrontmatterAndPlaceholder ? [currentBlocks[0]] : currentBlocks;
  const originalBlocks = snapshot?.blocks ?? [];
  const matches = snapshot ? matchOriginalBlocks(effectiveBlocks, originalBlocks) : effectiveBlocks.map(() => null);

  let output = snapshot?.leading ?? '';
  let previousMatchedOrig: number | null = null;

  for (let i = 0; i < effectiveBlocks.length; i++) {
    const matchedOrig = matches[i];
    if (i > 0) {
      if (matchedOrig !== null && previousMatchedOrig !== null && matchedOrig === previousMatchedOrig + 1) {
        output += originalBlocks[matchedOrig].gapBefore || '\n\n';
      } else {
        output += '\n\n';
      }
    }
    const raw = matchedOrig !== null ? originalBlocks[matchedOrig].raw : serializeBlock(effectiveBlocks[i]);
    onBlock?.(output.length + Number(Boolean(snapshot?.hasBom)), raw);
    output += raw;
    previousMatchedOrig = matchedOrig;
  }

  if (snapshot?.trailing) {
    output += snapshot.trailing;
  } else if (output.length > 0 && !output.endsWith('\n')) {
    output += '\n';
  }

  const lineEnding = snapshot?.lineEnding ?? '\n';
  const withLineEndings = lineEnding === '\n' ? output : output.replace(/\n/g, lineEnding);
  return snapshot?.hasBom ? `\uFEFF${withLineEndings}` : withLineEndings;
}
