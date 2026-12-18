import type { Parser } from '@lezer/common';
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight';
import type React from 'react';

export const STATIC_HIGHLIGHT_CHAR_LIMIT = 100_000;
export const STATIC_HIGHLIGHT_LINE_LIMIT = 1_500;
export const STATIC_HIGHLIGHT_MAX_LINE_LENGTH = 2_000;

export const CodeTokenKind = {
  Keyword: 'keyword',
  Name: 'name',
  Function: 'function',
  Constant: 'constant',
  Definition: 'definition',
  Type: 'type',
  Operator: 'operator',
  Comment: 'comment',
  Strong: 'strong',
  Emphasis: 'emphasis',
  Strikethrough: 'strikethrough',
  Link: 'link',
  Heading: 'heading',
  Atom: 'atom',
  String: 'string',
  Invalid: 'invalid',
} as const;
export type CodeTokenKind = typeof CodeTokenKind[keyof typeof CodeTokenKind];

export interface HighlightedCodeSpan {
  text: string;
  kind?: CodeTokenKind;
}

export const DiffLineKind = {
  Add: 'add',
  Del: 'del',
  Hunk: 'hunk',
  Meta: 'meta',
  Context: 'context',
} as const;
export type DiffLineKind = typeof DiffLineKind[keyof typeof DiffLineKind];

export interface UnifiedDiffLine {
  kind: DiffLineKind;
  raw: string;
  marker: string;
  body: string;
}

/**
 * Mirrors the exact tag groupings of One Light / One Dark in CodeBlock so
 * static chat snippets and fullscreen CodeMirror highlight identically.
 */
const CODE_TAG_HIGHLIGHTER = tagHighlighter([
  { tag: t.keyword, class: CodeTokenKind.Keyword },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], class: CodeTokenKind.Name },
  { tag: [t.function(t.variableName), t.labelName], class: CodeTokenKind.Function },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], class: CodeTokenKind.Constant },
  { tag: [t.definition(t.name), t.separator], class: CodeTokenKind.Definition },
  {
    tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace],
    class: CodeTokenKind.Type,
  },
  {
    tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)],
    class: CodeTokenKind.Operator,
  },
  { tag: [t.meta, t.comment], class: CodeTokenKind.Comment },
  { tag: t.strong, class: CodeTokenKind.Strong },
  { tag: t.emphasis, class: CodeTokenKind.Emphasis },
  { tag: t.strikethrough, class: CodeTokenKind.Strikethrough },
  { tag: t.link, class: CodeTokenKind.Link },
  { tag: t.heading, class: CodeTokenKind.Heading },
  { tag: [t.atom, t.bool, t.special(t.variableName)], class: CodeTokenKind.Atom },
  { tag: [t.processingInstruction, t.string, t.inserted], class: CodeTokenKind.String },
  { tag: t.invalid, class: CodeTokenKind.Invalid },
]);

export const CODE_TOKEN_STYLES_LIGHT: Record<CodeTokenKind, React.CSSProperties> = {
  [CodeTokenKind.Keyword]: { color: '#a626a4' },
  [CodeTokenKind.Name]: { color: '#e45649' },
  [CodeTokenKind.Function]: { color: '#4078f2' },
  [CodeTokenKind.Constant]: { color: '#986801' },
  [CodeTokenKind.Definition]: { color: '#383a42' },
  [CodeTokenKind.Type]: { color: '#c18401' },
  [CodeTokenKind.Operator]: { color: '#0184bc' },
  [CodeTokenKind.Comment]: { color: '#a0a1a7' },
  [CodeTokenKind.Strong]: { fontWeight: 'bold' },
  [CodeTokenKind.Emphasis]: { fontStyle: 'italic' },
  [CodeTokenKind.Strikethrough]: { textDecoration: 'line-through' },
  [CodeTokenKind.Link]: { color: '#a0a1a7', textDecoration: 'underline' },
  [CodeTokenKind.Heading]: { fontWeight: 'bold', color: '#e45649' },
  [CodeTokenKind.Atom]: { color: '#986801' },
  [CodeTokenKind.String]: { color: '#50a14f' },
  [CodeTokenKind.Invalid]: { color: '#ca1243' },
};

export const CODE_TOKEN_STYLES_DARK: Record<CodeTokenKind, React.CSSProperties> = {
  [CodeTokenKind.Keyword]: { color: '#c678dd' },
  [CodeTokenKind.Name]: { color: '#e06c75' },
  [CodeTokenKind.Function]: { color: '#61afef' },
  [CodeTokenKind.Constant]: { color: '#d19a66' },
  [CodeTokenKind.Definition]: { color: '#abb2bf' },
  [CodeTokenKind.Type]: { color: '#e5c07b' },
  [CodeTokenKind.Operator]: { color: '#56b6c2' },
  [CodeTokenKind.Comment]: { color: '#7d8799' },
  [CodeTokenKind.Strong]: { fontWeight: 'bold' },
  [CodeTokenKind.Emphasis]: { fontStyle: 'italic' },
  [CodeTokenKind.Strikethrough]: { textDecoration: 'line-through' },
  [CodeTokenKind.Link]: { color: '#7d8799', textDecoration: 'underline' },
  [CodeTokenKind.Heading]: { fontWeight: 'bold', color: '#e06c75' },
  [CodeTokenKind.Atom]: { color: '#d19a66' },
  [CodeTokenKind.String]: { color: '#98c379' },
  [CodeTokenKind.Invalid]: { color: '#ffffff' },
};

const VALID_TOKEN_KINDS = new Set<string>(Object.values(CodeTokenKind));

const resolveTokenKind = (classes: string): CodeTokenKind | undefined => {
  if (!classes) return undefined;
  if (VALID_TOKEN_KINDS.has(classes)) return classes as CodeTokenKind;
  // When multiple tag rules match, take the last specific class.
  const parts = classes.split(' ');
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (VALID_TOKEN_KINDS.has(parts[i])) {
      return parts[i] as CodeTokenKind;
    }
  }
  return undefined;
};

/**
 * Checks size, line count, and max single-line length in one linear scan so
 * minified bundles or huge outputs skip highlighting without stalling the UI.
 */
export const canHighlightCode = (code: string): boolean => {
  if (!code || code.length > STATIC_HIGHLIGHT_CHAR_LIMIT) return false;
  let lineCount = 1;
  let lineStart = 0;
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      if (i - lineStart > STATIC_HIGHLIGHT_MAX_LINE_LENGTH) return false;
      lineCount += 1;
      if (lineCount > STATIC_HIGHLIGHT_LINE_LIMIT) return false;
      lineStart = i + 1;
    }
  }
  return code.length - lineStart <= STATIC_HIGHLIGHT_MAX_LINE_LENGTH;
};

const pushSpan = (spans: HighlightedCodeSpan[], text: string, kind?: CodeTokenKind): void => {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
    return;
  }
  spans.push(kind ? { text, kind } : { text });
};

/**
 * Highlights `code` using a Lezer parser into theme-independent spans so dark
 * mode switches need zero re-parsing and chat snippets avoid CodeMirror DOM.
 */
export const highlightCodeToSpans = (
  code: string,
  parser: Parser | null | undefined,
): HighlightedCodeSpan[] => {
  if (!code) return [];
  if (!parser || !canHighlightCode(code)) {
    return [{ text: code }];
  }

  try {
    const tree = parser.parse(code);
    const spans: HighlightedCodeSpan[] = [];
    let cursor = 0;

    highlightTree(tree, CODE_TAG_HIGHLIGHTER, (from, to, classes) => {
      if (from > cursor) {
        pushSpan(spans, code.slice(cursor, from));
      }
      if (to > from) {
        pushSpan(spans, code.slice(from, to), resolveTokenKind(classes));
      }
      cursor = Math.max(cursor, to);
    });

    if (cursor < code.length) {
      pushSpan(spans, code.slice(cursor));
    }
    return spans.length > 0 ? spans : [{ text: code }];
  } catch {
    return [{ text: code }];
  }
};

const DIFF_META_PREFIXES = [
  'diff --git ',
  'index ',
  'old mode ',
  'new mode ',
  'new file mode ',
  'deleted file mode ',
  'similarity index ',
  'dissimilarity index ',
  'rename from ',
  'rename to ',
  'copy from ',
  'copy to ',
  'Binary files ',
  'GIT binary patch',
  '\\ No newline',
];

/**
 * Parses a unified diff into lightweight display lines using the same
 * structure heuristics as `parseDiff`, avoiding false positives on Markdown
 * lists that happen to start with `-`.
 */
export const parseUnifiedDiffLines = (raw: string): UnifiedDiffLine[] | null => {
  if (!raw) return null;
  const lines = raw.split('\n');

  let hasHunkHeader = false;
  let deletionCount = 0;
  let additionCount = 0;
  let contextCount = 0;
  let headerCount = 0;
  let totalNonEmpty = 0;

  for (const line of lines) {
    if (line.length === 0) continue;
    totalNonEmpty += 1;
    if (line.startsWith('@@')) {
      hasHunkHeader = true;
      headerCount += 1;
    } else if (line.startsWith('---') || line.startsWith('+++') || DIFF_META_PREFIXES.some(p => line.startsWith(p))) {
      headerCount += 1;
    } else if (line.startsWith('-')) {
      deletionCount += 1;
    } else if (line.startsWith('+')) {
      additionCount += 1;
    } else if (line.startsWith(' ')) {
      contextCount += 1;
    }
  }

  const hasBothSides = deletionCount > 0 && additionCount > 0;
  if (!hasHunkHeader && !hasBothSides) return null;
  if (!hasHunkHeader) {
    const markerLines = deletionCount + additionCount + contextCount + headerCount;
    if (totalNonEmpty > 0 && markerLines / totalNonEmpty < 0.6) return null;
  }

  return lines.map((line): UnifiedDiffLine => {
    if (line.startsWith('@@')) {
      return { kind: DiffLineKind.Hunk, raw: line, marker: '', body: line };
    }
    if (line.startsWith('---') || line.startsWith('+++') || DIFF_META_PREFIXES.some(p => line.startsWith(p))) {
      return { kind: DiffLineKind.Meta, raw: line, marker: '', body: line };
    }
    if (line.startsWith('+')) {
      return { kind: DiffLineKind.Add, raw: line, marker: '+', body: line.slice(1) };
    }
    if (line.startsWith('-')) {
      return { kind: DiffLineKind.Del, raw: line, marker: '-', body: line.slice(1) };
    }
    if (line.startsWith(' ')) {
      return { kind: DiffLineKind.Context, raw: line, marker: ' ', body: line.slice(1) };
    }
    return { kind: DiffLineKind.Context, raw: line, marker: '', body: line };
  });
};
