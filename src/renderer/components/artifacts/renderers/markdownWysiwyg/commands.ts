import {
  baseKeymap,
  chainCommands,
  exitCode,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from 'prosemirror-commands';
import { redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import type { MarkType, Node as PmNode, NodeType, ResolvedPos } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { type Command, type EditorState, type Plugin, Selection, TextSelection } from 'prosemirror-state';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  selectedRect,
  TableMap,
} from 'prosemirror-tables';

import { safeUrlTransform } from '@/components/MarkdownContent';

import { MarkdownMark, MarkdownNode, markdownWysiwygSchema, MathDelimiter, type TableAlign } from './schema';

const schema = markdownWysiwygSchema;

export const BlockStyle = {
  Paragraph: 'paragraph',
  Heading1: 'h1',
  Heading2: 'h2',
  Heading3: 'h3',
  Heading4: 'h4',
  Heading5: 'h5',
  Heading6: 'h6',
  CodeBlock: 'code_block',
} as const;
export type BlockStyle = typeof BlockStyle[keyof typeof BlockStyle];

export interface ActiveLinkInfo {
  href: string;
  title: string | null;
  text: string;
  from: number;
  to: number;
}

export interface FormattingState {
  blockStyle: BlockStyle;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: ActiveLinkInfo | null;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  blockquote: boolean;
  inTable: boolean;
  tableAlign: TableAlign | null;
  canUndo: boolean;
  canRedo: boolean;
}

function isMarkActive(state: EditorState, markType: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(markType.isInSet(state.storedMarks || $from.marks()));
  return state.doc.rangeHasMark(from, to, markType);
}

function findAncestorNode($pos: ResolvedPos, names: readonly string[]): { node: PmNode; depth: number; pos: number } | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (names.includes(node.type.name)) {
      return { node, depth, pos: $pos.before(depth) };
    }
  }
  return null;
}

/** Find the full range of a link mark around the given document position. */
export function findLinkRangeAt(state: EditorState, pos: number): ActiveLinkInfo | null {
  const linkType = schema.marks[MarkdownMark.Link];
  const $pos = state.doc.resolve(Math.max(0, Math.min(pos, state.doc.content.size)));
  const parent = $pos.parent;
  const parentStart = $pos.start();
  let mark = linkType.isInSet($pos.marks());
  if (!mark && $pos.nodeAfter) {
    mark = linkType.isInSet($pos.nodeAfter.marks);
  }
  if (!mark && $pos.nodeBefore) {
    mark = linkType.isInSet($pos.nodeBefore.marks);
  }
  if (!mark) return null;

  let start = $pos.parentOffset;
  let end = $pos.parentOffset;
  let index = $pos.index();

  // Walk backward through sibling text/inline nodes carrying the same link mark.
  let curOffset = 0;
  const offsets: { from: number; to: number; hasMark: boolean }[] = [];
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    const hasMark = Boolean(mark.isInSet(child.marks));
    offsets.push({ from: curOffset, to: curOffset + child.nodeSize, hasMark });
    curOffset += child.nodeSize;
  }

  let matchIdx = -1;
  for (let i = 0; i < offsets.length; i++) {
    const item = offsets[i];
    if (item.hasMark && $pos.parentOffset >= item.from && $pos.parentOffset <= item.to) {
      matchIdx = i;
      break;
    }
  }
  if (matchIdx < 0) {
    index = Math.min(index, offsets.length - 1);
    if (index >= 0 && offsets[index]?.hasMark) matchIdx = index;
  }
  if (matchIdx < 0) return null;

  let left = matchIdx;
  while (left > 0 && offsets[left - 1].hasMark) left--;
  let right = matchIdx;
  while (right + 1 < offsets.length && offsets[right + 1].hasMark) right++;
  start = offsets[left].from;
  end = offsets[right].to;

  const from = parentStart + start;
  const to = parentStart + end;
  return {
    href: String(mark.attrs.href ?? ''),
    title: typeof mark.attrs.title === 'string' ? mark.attrs.title : null,
    text: state.doc.textBetween(from, to, ''),
    from,
    to,
  };
}

export function getFormattingState(state: EditorState): FormattingState {
  const { $from } = state.selection;
  const parent = $from.parent;
  let blockStyle: BlockStyle = BlockStyle.Paragraph;
  if (parent.type.name === MarkdownNode.Heading) {
    const level = Number(parent.attrs.level ?? 1);
    blockStyle = (`h${Math.min(6, Math.max(1, level))}`) as BlockStyle;
  } else if (parent.type.name === MarkdownNode.CodeBlock) {
    blockStyle = BlockStyle.CodeBlock;
  }

  const listAncestor = findAncestorNode($from, [
    MarkdownNode.BulletList,
    MarkdownNode.OrderedList,
    MarkdownNode.TaskList,
  ]);
  const inTable = isInTable(state);
  let tableAlign: TableAlign | null = null;
  if (inTable) {
    const cell = findAncestorNode($from, [MarkdownNode.TableHeader, MarkdownNode.TableCell]);
    const rawAlign = cell?.node.attrs.align;
    if (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right') {
      tableAlign = rawAlign;
    }
  }

  return {
    blockStyle,
    bold: isMarkActive(state, schema.marks[MarkdownMark.Strong]),
    italic: isMarkActive(state, schema.marks[MarkdownMark.Em]),
    strike: isMarkActive(state, schema.marks[MarkdownMark.Strike]),
    code: isMarkActive(state, schema.marks[MarkdownMark.Code]),
    link: findLinkRangeAt(state, state.selection.from),
    bulletList: listAncestor?.node.type.name === MarkdownNode.BulletList,
    orderedList: listAncestor?.node.type.name === MarkdownNode.OrderedList,
    taskList: listAncestor?.node.type.name === MarkdownNode.TaskList,
    blockquote: Boolean(findAncestorNode($from, [MarkdownNode.Blockquote])),
    inTable,
    tableAlign,
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
  };
}

// ---------------------------------------------------------------------------
// Formatting commands
// ---------------------------------------------------------------------------

export const toggleBold: Command = toggleMark(schema.marks[MarkdownMark.Strong]);
export const toggleItalic: Command = toggleMark(schema.marks[MarkdownMark.Em]);
export const toggleStrike: Command = toggleMark(schema.marks[MarkdownMark.Strike]);
export const toggleInlineCode: Command = toggleMark(schema.marks[MarkdownMark.Code]);

export const setParagraph: Command = setBlockType(schema.nodes[MarkdownNode.Paragraph]);

export function setHeading(level: number): Command {
  const safeLevel = Math.min(6, Math.max(1, level));
  return (state, dispatch, view) => {
    const parent = state.selection.$from.parent;
    if (parent.type === schema.nodes[MarkdownNode.Heading] && parent.attrs.level === safeLevel) {
      return setBlockType(schema.nodes[MarkdownNode.Paragraph])(state, dispatch, view);
    }
    return setBlockType(schema.nodes[MarkdownNode.Heading], { level: safeLevel })(state, dispatch, view);
  };
}

export const toggleCodeBlock: Command = (state, dispatch, view) => {
  if (state.selection.$from.parent.type === schema.nodes[MarkdownNode.CodeBlock]) {
    return setBlockType(schema.nodes[MarkdownNode.Paragraph])(state, dispatch, view);
  }
  return setBlockType(schema.nodes[MarkdownNode.CodeBlock], { language: '' })(state, dispatch, view);
};

export const toggleBlockquote: Command = (state, dispatch, view) => {
  if (findAncestorNode(state.selection.$from, [MarkdownNode.Blockquote])) {
    return lift(state, dispatch, view);
  }
  return wrapIn(schema.nodes[MarkdownNode.Blockquote])(state, dispatch, view);
};

function convertParentList(
  state: EditorState,
  dispatch: Parameters<Command>[1],
  targetListType: NodeType,
  targetItemType: NodeType,
): boolean {
  const { $from } = state.selection;
  const listAncestor = findAncestorNode($from, [
    MarkdownNode.BulletList,
    MarkdownNode.OrderedList,
    MarkdownNode.TaskList,
  ]);

  if (!listAncestor) {
    if (targetListType === schema.nodes[MarkdownNode.TaskList]) {
      const range = $from.blockRange(state.selection.$to);
      if (!range) return false;
      const tr = state.tr;
      const itemContent: PmNode[] = [];
      for (let i = range.startIndex; i < range.endIndex; i++) {
        const child = range.parent.child(i);
        if (child.type === schema.nodes[MarkdownNode.Paragraph]) {
          itemContent.push(schema.nodes[MarkdownNode.TaskItem].create({ checked: false }, child));
        } else {
          itemContent.push(schema.nodes[MarkdownNode.TaskItem].create(
            { checked: false },
            [schema.nodes[MarkdownNode.Paragraph].create(), child],
          ));
        }
      }
      if (!itemContent.length) return false;
      const listNode = schema.nodes[MarkdownNode.TaskList].create({ tight: true }, itemContent);
      tr.replaceRangeWith(range.start, range.end, listNode);
      tr.setSelection(TextSelection.near(tr.doc.resolve(range.start + 3)));
      dispatch?.(tr.scrollIntoView());
      return true;
    }
    return wrapInList(targetListType)(state, dispatch);
  }

  // Clicking the active list button lifts the item back out to plain paragraphs.
  if (listAncestor.node.type === targetListType) {
    const itemType = listAncestor.node.type === schema.nodes[MarkdownNode.TaskList]
      ? schema.nodes[MarkdownNode.TaskItem]
      : schema.nodes[MarkdownNode.ListItem];
    return liftListItem(itemType)(state, dispatch);
  }

  // Convert between bullet / ordered / task list in place while preserving items and nested content.
  if (dispatch) {
    const tr = state.tr;
    const listPos = listAncestor.pos;
    const listNode = listAncestor.node;
    const newItems: PmNode[] = [];
    listNode.forEach(item => {
      const attrs = targetItemType === schema.nodes[MarkdownNode.TaskItem]
        ? { checked: Boolean(item.attrs.checked) }
        : null;
      newItems.push(targetItemType.create(attrs, item.content));
    });
    const listAttrs = targetListType === schema.nodes[MarkdownNode.OrderedList]
      ? { order: 1, tight: listNode.attrs.tight !== false }
      : { tight: listNode.attrs.tight !== false };
    const replacement = targetListType.create(listAttrs, newItems);
    const oldAnchor = state.selection.anchor;
    tr.replaceWith(listPos, listPos + listNode.nodeSize, replacement);
    const mapped = Math.min(tr.doc.content.size, Math.max(0, oldAnchor));
    tr.setSelection(TextSelection.near(tr.doc.resolve(mapped)));
    dispatch(tr.scrollIntoView());
  }
  return true;
}

export const toggleBulletList: Command = (state, dispatch) => convertParentList(
  state,
  dispatch,
  schema.nodes[MarkdownNode.BulletList],
  schema.nodes[MarkdownNode.ListItem],
);

export const toggleOrderedList: Command = (state, dispatch) => convertParentList(
  state,
  dispatch,
  schema.nodes[MarkdownNode.OrderedList],
  schema.nodes[MarkdownNode.ListItem],
);

export const toggleTaskList: Command = (state, dispatch) => convertParentList(
  state,
  dispatch,
  schema.nodes[MarkdownNode.TaskList],
  schema.nodes[MarkdownNode.TaskItem],
);

export const insertHorizontalRule: Command = (state, dispatch) => {
  if (isInTable(state)) return false;
  if (dispatch) {
    const hr = schema.nodes[MarkdownNode.HorizontalRule].create();
    const paragraph = schema.nodes[MarkdownNode.Paragraph].create();
    const { $to } = state.selection;
    const insertPos = $to.after(1);
    const tr = state.tr.insert(insertPos, [hr, paragraph]);
    tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + hr.nodeSize + 1)));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

export function insertTable(rows = 3, cols = 3): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    const safeRows = Math.max(2, Math.min(20, rows));
    const safeCols = Math.max(1, Math.min(12, cols));
    if (dispatch) {
      const tableRows: PmNode[] = [];
      for (let r = 0; r < safeRows; r++) {
        const cellType = r === 0 ? schema.nodes[MarkdownNode.TableHeader] : schema.nodes[MarkdownNode.TableCell];
        const cells: PmNode[] = [];
        for (let c = 0; c < safeCols; c++) {
          cells.push(cellType.create({ align: null }, schema.nodes[MarkdownNode.Paragraph].create()));
        }
        tableRows.push(schema.nodes[MarkdownNode.TableRow].create(null, cells));
      }
      const tableNode = schema.nodes[MarkdownNode.Table].create(null, tableRows);
      const { $from, $to } = state.selection;
      const isEmptyTopParagraph = $from.depth === 1
        && $from.parent.type === schema.nodes[MarkdownNode.Paragraph]
        && $from.parent.content.size === 0;
      const tr = state.tr;
      let focusPos: number;
      if (isEmptyTopParagraph) {
        const from = $from.before(1);
        const to = $from.after(1);
        tr.replaceWith(from, to, tableNode);
        focusPos = from + 4;
      } else {
        const insertPos = $to.after(1);
        tr.insert(insertPos, tableNode);
        focusPos = insertPos + 4;
      }
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(focusPos, tr.doc.content.size))));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function insertMathBlock(latex = 'E = mc^2'): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    if (dispatch) {
      const node = schema.nodes[MarkdownNode.MathBlock].create({
        latex,
        delimiter: MathDelimiter.DoubleDollar,
      });
      const { $to } = state.selection;
      const insertPos = $to.after(1);
      const tr = state.tr.insert(insertPos, [node, schema.nodes[MarkdownNode.Paragraph].create()]);
      tr.setSelection(Selection.near(tr.doc.resolve(insertPos + node.nodeSize + 1)));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function applyLink(href: string, text?: string, title: string | null = null): Command {
  return (state, dispatch) => {
    const safeHref = safeUrlTransform(href.trim());
    if (!safeHref) return false;
    const linkMark = schema.marks[MarkdownMark.Link].create({ href: safeHref, title: title?.trim() || null });
    const existing = findLinkRangeAt(state, state.selection.from);

    if (dispatch) {
      const tr = state.tr;
      if (existing && state.selection.empty) {
        const label = (text?.trim() || existing.text || safeHref);
        const marks = state.doc.resolve(existing.from + 1).marks()
          .filter(m => m.type !== schema.marks[MarkdownMark.Link]);
        tr.replaceWith(existing.from, existing.to, schema.text(label, [...marks, linkMark]));
        tr.setSelection(TextSelection.create(tr.doc, existing.from + label.length));
      } else if (!state.selection.empty) {
        const { from, to } = state.selection;
        const selected = state.doc.textBetween(from, to, '');
        if (text && text.trim() && text.trim() !== selected) {
          tr.replaceWith(from, to, schema.text(text.trim(), [linkMark]));
          tr.setSelection(TextSelection.create(tr.doc, from + text.trim().length));
        } else {
          tr.addMark(from, to, linkMark);
        }
      } else {
        const label = text?.trim() || safeHref;
        const pos = state.selection.from;
        tr.insert(pos, schema.text(label, [linkMark]));
        tr.setSelection(TextSelection.create(tr.doc, pos + label.length));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const removeLink: Command = (state, dispatch) => {
  const linkType = schema.marks[MarkdownMark.Link];
  const existing = findLinkRangeAt(state, state.selection.from);
  if (existing && state.selection.empty) {
    dispatch?.(state.tr.removeMark(existing.from, existing.to, linkType).scrollIntoView());
    return true;
  }
  if (!state.selection.empty) {
    dispatch?.(state.tr.removeMark(state.selection.from, state.selection.to, linkType).scrollIntoView());
    return true;
  }
  return false;
};

// ---------------------------------------------------------------------------
// Table commands
// ---------------------------------------------------------------------------

export const tableAddRowBefore: Command = addRowBefore;
export const tableAddRowAfter: Command = addRowAfter;

export const tableDeleteRow: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  if (rect.map.height <= 1) return deleteTable(state, dispatch);
  return deleteRow(state, dispatch);
};

export const tableAddColumnBefore: Command = addColumnBefore;
export const tableAddColumnAfter: Command = addColumnAfter;

export const tableDeleteColumn: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  if (rect.map.width <= 1) return deleteTable(state, dispatch);
  return deleteColumn(state, dispatch);
};

export const tableDelete: Command = deleteTable;

/** Set text alignment for the active column(s) across header and all body rows. */
export function tableSetColumnAlign(align: TableAlign | null): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const rect = selectedRect(state);
    const map = TableMap.get(rect.table);
    const tr = state.tr;
    const seen = new Set<number>();
    for (let col = rect.left; col < rect.right; col++) {
      for (let row = 0; row < map.height; row++) {
        const cellOffset = map.map[row * map.width + col];
        if (seen.has(cellOffset)) continue;
        seen.add(cellOffset);
        const cellPos = rect.tableStart + cellOffset;
        const cell = tr.doc.nodeAt(cellPos);
        if (!cell) continue;
        tr.setNodeMarkup(cellPos, undefined, { ...cell.attrs, align });
      }
    }
    if (tr.docChanged) {
      dispatch?.(tr.scrollIntoView());
      return true;
    }
    return false;
  };
}

// ---------------------------------------------------------------------------
// Smart keyboard commands (Word-like Enter, Tab, Backspace)
// ---------------------------------------------------------------------------

export const insertHardBreak: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type === schema.nodes[MarkdownNode.CodeBlock]) {
    dispatch?.(state.tr.insertText('\n').scrollIntoView());
    return true;
  }
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes[MarkdownNode.HardBreak].create()).scrollIntoView());
  return true;
};

const handleTableTab: Command = (state, dispatch, view) => {
  if (!isInTable(state)) return false;
  if (goToNextCell(1)(state, dispatch, view)) return true;
  // Tab from the very last cell appends a new row and focuses its first cell.
  if (addRowAfter(state, tr => {
    if (!dispatch) return;
    const nextState = state.apply(tr);
    let moved = false;
    goToNextCell(1)(nextState, moveTr => {
      dispatch(tr.setSelection(moveTr.selection).scrollIntoView());
      moved = true;
    });
    if (!moved) dispatch(tr.scrollIntoView());
  })) {
    return true;
  }
  return true;
};

const handleTableShiftTab: Command = (state, dispatch, view) => {
  if (!isInTable(state)) return false;
  return goToNextCell(-1)(state, dispatch, view) || true;
};

const handleEnter: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;

  // Inside a table cell, Enter inserts a clean <br> line break (matching GFM multi-line cells).
  if (isInTable(state)) {
    return insertHardBreak(state, dispatch, view);
  }

  // Inside a code block, Enter inserts a newline.
  if ($from.parent.type === schema.nodes[MarkdownNode.CodeBlock]) {
    dispatch?.(state.tr.insertText('\n').scrollIntoView());
    return true;
  }

  // Split task items cleanly, resetting checked=false on the newly created item.
  const taskAncestor = findAncestorNode($from, [MarkdownNode.TaskItem]);
  if (taskAncestor) {
    const taskType = schema.nodes[MarkdownNode.TaskItem];
    if (splitListItem(taskType, { checked: false })(state, dispatch, view)) {
      return true;
    }
  }

  // Split standard list items cleanly.
  if (findAncestorNode($from, [MarkdownNode.ListItem])) {
    if (splitListItem(schema.nodes[MarkdownNode.ListItem])(state, dispatch, view)) {
      return true;
    }
  }

  // Enter at the end of a heading creates a normal paragraph below instead of another heading.
  if (empty && $from.parent.type === schema.nodes[MarkdownNode.Heading] && $from.parentOffset === $from.parent.content.size) {
    const insertPos = $from.after();
    if (dispatch) {
      const tr = state.tr.insert(insertPos, schema.nodes[MarkdownNode.Paragraph].create());
      tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1)));
      dispatch(tr.scrollIntoView());
    }
    return true;
  }

  // Enter on an empty paragraph at the end of a blockquote exits the blockquote.
  const quoteAncestor = findAncestorNode($from, [MarkdownNode.Blockquote]);
  if (empty && quoteAncestor && $from.parent.type === schema.nodes[MarkdownNode.Paragraph] && $from.parent.content.size === 0) {
    if (lift(state, dispatch, view)) return true;
  }

  return false;
};

const handleBackspace: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0) return false;

  // Backspace at the start of a heading turns it into a paragraph.
  if ($from.parent.type === schema.nodes[MarkdownNode.Heading]) {
    return setBlockType(schema.nodes[MarkdownNode.Paragraph])(state, dispatch, view);
  }

  // Backspace at the start of an empty code block turns it into a paragraph.
  if ($from.parent.type === schema.nodes[MarkdownNode.CodeBlock] && $from.parent.content.size === 0) {
    return setBlockType(schema.nodes[MarkdownNode.Paragraph])(state, dispatch, view);
  }

  // Backspace at the start of a task item or list item lifts it out.
  if (findAncestorNode($from, [MarkdownNode.TaskItem])) {
    return liftListItem(schema.nodes[MarkdownNode.TaskItem])(state, dispatch, view);
  }
  if (findAncestorNode($from, [MarkdownNode.ListItem])) {
    return liftListItem(schema.nodes[MarkdownNode.ListItem])(state, dispatch, view);
  }

  // Backspace at the start of a blockquote's first paragraph lifts it out.
  if (findAncestorNode($from, [MarkdownNode.Blockquote])) {
    return lift(state, dispatch, view);
  }

  return false;
};

const handleTab: Command = (state, dispatch, view) => {
  if (handleTableTab(state, dispatch, view)) return true;
  if (state.selection.$from.parent.type === schema.nodes[MarkdownNode.CodeBlock]) {
    dispatch?.(state.tr.insertText('  ').scrollIntoView());
    return true;
  }
  if (findAncestorNode(state.selection.$from, [MarkdownNode.TaskItem])) {
    return sinkListItem(schema.nodes[MarkdownNode.TaskItem])(state, dispatch, view) || true;
  }
  if (findAncestorNode(state.selection.$from, [MarkdownNode.ListItem])) {
    return sinkListItem(schema.nodes[MarkdownNode.ListItem])(state, dispatch, view) || true;
  }
  // Keep focus inside the document editor instead of tabbing out unexpectedly.
  return true;
};

const handleShiftTab: Command = (state, dispatch, view) => {
  if (handleTableShiftTab(state, dispatch, view)) return true;
  if (findAncestorNode(state.selection.$from, [MarkdownNode.TaskItem])) {
    return liftListItem(schema.nodes[MarkdownNode.TaskItem])(state, dispatch, view) || true;
  }
  if (findAncestorNode(state.selection.$from, [MarkdownNode.ListItem])) {
    return liftListItem(schema.nodes[MarkdownNode.ListItem])(state, dispatch, view) || true;
  }
  return true;
};

// ---------------------------------------------------------------------------
// Markdown typing InputRules (type `# `, `- `, `**bold**`, etc. like Word/Notion)
// ---------------------------------------------------------------------------

function inlineMarkInputRule(pattern: RegExp, markType: MarkType): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const inner = match[1];
    if (!inner || !inner.trim()) return null;
    if (state.selection.$from.parent.type.spec.code) return null;
    const tr = state.tr;
    const mark = markType.create();
    const existingMarks = state.doc.resolve(start).marks();
    tr.replaceWith(start, end, schema.text(inner, mark.addToSet(existingMarks)));
    tr.removeStoredMark(markType);
    return tr;
  });
}

export function buildMarkdownInputRules(): Plugin {
  const rules: InputRule[] = [
    // Headings: `# ` through `###### `
    textblockTypeInputRule(/^(#{1,6})\s$/, schema.nodes[MarkdownNode.Heading], match => ({
      level: match[1].length,
    })),

    // Blockquote: `> `
    wrappingInputRule(/^\s*>\s$/, schema.nodes[MarkdownNode.Blockquote]),

    // Task list: `- [ ] ` or `- [x] ` or `[ ] `
    new InputRule(/^\s*(?:[-*+]\s)?\[([ xX])\]\s$/, (state, match, start, end) => {
      if (isInTable(state)) return null;
      const checked = match[1].toLowerCase() === 'x';
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== schema.nodes[MarkdownNode.Paragraph]) return null;
      const tr = state.tr.delete(start, end);
      const mapped = tr.doc.resolve(start);
      const range = mapped.blockRange();
      if (!range) return null;
      const item = schema.nodes[MarkdownNode.TaskItem].create({ checked }, schema.nodes[MarkdownNode.Paragraph].create());
      const list = schema.nodes[MarkdownNode.TaskList].create({ tight: true }, item);
      tr.replaceRangeWith(range.start, range.end, list);
      tr.setSelection(TextSelection.near(tr.doc.resolve(range.start + 3)));
      return tr;
    }),

    // Bullet list: `- `, `* `, `+ `
    wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes[MarkdownNode.BulletList]),

    // Ordered list: `1. `
    wrappingInputRule(
      /^(\d+)\.\s$/,
      schema.nodes[MarkdownNode.OrderedList],
      match => ({ order: Number.parseInt(match[1], 10) || 1 }),
      (match, node) => node.childCount + Number(node.attrs.order ?? 1) === Number.parseInt(match[1], 10),
    ),

    // Code block: ```lang<space>
    textblockTypeInputRule(/^```([a-zA-Z0-9_+-]*)\s$/, schema.nodes[MarkdownNode.CodeBlock], match => ({
      language: match[1] || '',
    })),

    // Horizontal rule: `--- ` or `*** `
    new InputRule(/^(?:---|___|\*\*\*)\s$/, (state, _match, start, end) => {
      if (isInTable(state)) return null;
      const $start = state.doc.resolve(start);
      if ($start.depth !== 1 || $start.parent.type !== schema.nodes[MarkdownNode.Paragraph]) return null;
      const tr = state.tr;
      const hr = schema.nodes[MarkdownNode.HorizontalRule].create();
      const paragraph = schema.nodes[MarkdownNode.Paragraph].create();
      tr.replaceRangeWith(start - 1, end + 1, hr);
      tr.insert(start - 1 + hr.nodeSize, paragraph);
      tr.setSelection(TextSelection.near(tr.doc.resolve(start + hr.nodeSize)));
      return tr;
    }),

    // Inline formatting shortcuts: **bold**, *italic*, ~~strike~~, `code`
    inlineMarkInputRule(/(?:^|(?<=[^\w\\]))\*\*([^*\n]+?)\*\*$/, schema.marks[MarkdownMark.Strong]),
    inlineMarkInputRule(/(?:^|(?<=[^*\w\\]))\*([^*\n]+?)\*$/, schema.marks[MarkdownMark.Em]),
    inlineMarkInputRule(/~~([^~\n]+?)~~$/, schema.marks[MarkdownMark.Strike]),
    inlineMarkInputRule(/`([^`\n]+?)`$/, schema.marks[MarkdownMark.Code]),
  ];

  return inputRules({ rules });
}

export interface MarkdownKeymapCallbacks {
  onUndo?: Command;
  onRedo?: Command;
  onOpenLinkEditor?: () => void;
  onOpenSearch?: () => void;
}

// At a paragraph edge ProseMirror's regular arrow handler can select the next
// atomic block. A macOS line-boundary shortcut must leave the caret on this line.
const stayAtLineEdge = (direction: 'left' | 'right'): Command => (state, _dispatch, view) =>
  state.selection instanceof TextSelection && state.selection.empty && Boolean(view?.endOfTextblock(direction));

export function buildMarkdownKeymaps(callbacks: MarkdownKeymapCallbacks = {}): Plugin[] {
  const customKeymap = keymap({
    'Meta-ArrowRight': stayAtLineEdge('right'),
    'Meta-ArrowLeft': stayAtLineEdge('left'),
    'Mod-z': callbacks.onUndo ?? undo,
    'Mod-y': callbacks.onRedo ?? redo,
    'Shift-Mod-z': callbacks.onRedo ?? redo,
    'Mod-b': toggleBold,
    'Mod-i': toggleItalic,
    'Mod-Shift-x': toggleStrike,
    'Mod-e': toggleInlineCode,
    'Mod-k': () => {
      callbacks.onOpenLinkEditor?.();
      return Boolean(callbacks.onOpenLinkEditor);
    },
    'Mod-f': () => {
      callbacks.onOpenSearch?.();
      return Boolean(callbacks.onOpenSearch);
    },
    'Mod-Alt-0': setParagraph,
    'Mod-Alt-1': setHeading(1),
    'Mod-Alt-2': setHeading(2),
    'Mod-Alt-3': setHeading(3),
    'Mod-Alt-4': setHeading(4),
    'Shift-Enter': insertHardBreak,
    'Mod-Enter': chainCommands(exitCode, insertHardBreak),
    Enter: handleEnter,
    Backspace: handleBackspace,
    Tab: handleTab,
    'Shift-Tab': handleShiftTab,
  });

  return [customKeymap, keymap(baseKeymap)];
}
