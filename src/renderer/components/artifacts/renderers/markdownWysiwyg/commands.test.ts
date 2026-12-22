import { history, undo } from 'prosemirror-history';
import { type Command, EditorState, TextSelection } from 'prosemirror-state';
import { tableEditing } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { describe, expect, test } from 'vitest';

import { parseMarkdownToDoc, serializeDocToMarkdown } from './bridge';
import {
  applyLink,
  BlockStyle,
  buildMarkdownKeymaps,
  getFormattingState,
  insertTable,
  removeLink,
  setHeading,
  setParagraph,
  tableAddColumnAfter,
  tableAddRowAfter,
  tableDelete,
  tableDeleteColumn,
  tableDeleteRow,
  tableSetColumnAlign,
  toggleBlockquote,
  toggleBold,
  toggleBulletList,
  toggleCodeBlock,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrike,
  toggleTaskList,
} from './commands';
import { MarkdownNode, TableAlign } from './schema';
import { findMatchesInDoc } from './searchPlugin';

function createState(markdown: string, selectText?: string): EditorState {
  const { doc } = parseMarkdownToDoc(markdown);
  let state = EditorState.create({
    doc,
    plugins: [history(), tableEditing(), ...buildMarkdownKeymaps()],
  });
  if (selectText) {
    let foundFrom = -1;
    doc.descendants((node, pos) => {
      if (foundFrom >= 0) return false;
      if (!node.isText || !node.text) return true;
      const idx = node.text.indexOf(selectText);
      if (idx >= 0) {
        foundFrom = pos + idx;
        return false;
      }
      return true;
    });
    if (foundFrom < 0) throw new Error(`Text ${JSON.stringify(selectText)} not found`);
    state = state.apply(state.tr.setSelection(TextSelection.create(doc, foundFrom, foundFrom + selectText.length)));
  }
  return state;
}

function runCommand(state: EditorState, command: Command): EditorState {
  let next = state;
  command(state, tr => { next = state.apply(tr); });
  return next;
}

describe('WYSIWYG formatting commands and state inspection', () => {
  test('macOS line-boundary keys leave a collapsed caret before the adjacent HTML block', () => {
    const raw = '\uFEFFEdit marker\r\n\r\n<!-- keep -->\r\n\r\n- [ ] Keep task\r\n';
    const { doc, snapshot } = parseMarkdownToDoc(raw);
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, 1 + 'Edit marker'.length) });
    const rightEdge = (direction: string) => direction === 'right';
    const view = { state, endOfTextblock: rightEdge } as unknown as EditorView;
    const bindings = buildMarkdownKeymaps()[0];
    const key = (key: string, metaKey: boolean) => bindings.props.handleKeyDown?.call(
      bindings, view, { key, metaKey } as KeyboardEvent,
    );
    expect(key('ArrowRight', false)).toBe(false);
    expect(key('ArrowLeft', true)).toBe(false);
    expect(key('ArrowRight', true)).toBe(true);
    state = state.apply(state.tr.insertText('验'));
    expect(serializeDocToMarkdown(state.doc, snapshot)).toBe(raw.replace('Edit marker', 'Edit marker验'));
  });

  test('toggles bold, italic, strike, and inline code cleanly', () => {
    let state = createState('这是一段普通文字', '普通');
    state = runCommand(state, toggleBold);
    expect(getFormattingState(state).bold).toBe(true);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('这是一段**普通**文字');

    state = runCommand(state, toggleItalic);
    expect(getFormattingState(state).italic).toBe(true);

    state = runCommand(state, toggleBold);
    expect(getFormattingState(state).bold).toBe(false);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('这是一段*普通*文字');

    state = runCommand(state, toggleItalic);
    state = runCommand(state, toggleStrike);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('这是一段~~普通~~文字');

    state = runCommand(state, toggleStrike);
    state = runCommand(state, toggleInlineCode);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('这是一段`普通`文字');
  });

  test('switches headings, paragraph, blockquote, and code block styles', () => {
    let state = createState('标题内容', '标题');
    state = runCommand(state, setHeading(2));
    expect(getFormattingState(state).blockStyle).toBe(BlockStyle.Heading2);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('## 标题内容');

    // Calling setHeading(2) again toggles back to paragraph.
    state = runCommand(state, setHeading(2));
    expect(getFormattingState(state).blockStyle).toBe(BlockStyle.Paragraph);

    state = runCommand(state, toggleBlockquote);
    expect(getFormattingState(state).blockquote).toBe(true);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('> 标题内容');

    state = runCommand(state, toggleBlockquote);
    expect(getFormattingState(state).blockquote).toBe(false);

    state = runCommand(state, toggleCodeBlock);
    expect(getFormattingState(state).blockStyle).toBe(BlockStyle.CodeBlock);
    state = runCommand(state, setParagraph);
    expect(getFormattingState(state).blockStyle).toBe(BlockStyle.Paragraph);
  });

  test('converts seamlessly between bullet, ordered, and task lists', () => {
    let state = createState('事项一', '事项一');
    state = runCommand(state, toggleBulletList);
    expect(getFormattingState(state).bulletList).toBe(true);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('- 事项一');

    state = runCommand(state, toggleOrderedList);
    expect(getFormattingState(state).orderedList).toBe(true);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('1. 事项一');

    state = runCommand(state, toggleTaskList);
    expect(getFormattingState(state).taskList).toBe(true);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('- [ ] 事项一');

    state = runCommand(state, toggleTaskList);
    expect(getFormattingState(state).taskList).toBe(false);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('事项一');
  });

  test('inserts, edits, and removes links without exposing raw markdown syntax', () => {
    let state = createState('访问官网了解更多', '官网');
    state = runCommand(state, applyLink('https://example.com'));
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('访问[官网](https://example.com)了解更多');

    // Move caret inside the link and inspect formatting state.
    const caretInLink = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)));
    expect(getFormattingState(caretInLink).link).toMatchObject({
      href: 'https://example.com',
      text: '官网',
    });

    const edited = runCommand(caretInLink, applyLink('https://docs.example.com', '官方文档'));
    expect(serializeDocToMarkdown(edited.doc).trim()).toBe('访问[官方文档](https://docs.example.com)了解更多');

    const unlinked = runCommand(edited, removeLink);
    expect(serializeDocToMarkdown(unlinked.doc).trim()).toBe('访问官方文档了解更多');
  });

  test('supports undo history cleanly', () => {
    let state = createState('初始文本', '初始');
    expect(getFormattingState(state).canUndo).toBe(false);
    state = runCommand(state, toggleBold);
    expect(getFormattingState(state).canUndo).toBe(true);
    state = runCommand(state, undo);
    expect(serializeDocToMarkdown(state.doc).trim()).toBe('初始文本');
  });
});

describe('WYSIWYG table commands and search', () => {
  test('inserts table, adds/deletes rows & columns, sets column alignment, and deletes table', () => {
    let state = createState('');
    state = runCommand(state, insertTable(2, 2));
    expect(getFormattingState(state).inTable).toBe(true);
    expect(state.doc.firstChild?.type.name).toBe(MarkdownNode.Table);
    expect(state.doc.firstChild?.childCount).toBe(2);

    state = runCommand(state, tableAddRowAfter);
    expect(state.doc.firstChild?.childCount).toBe(3);

    state = runCommand(state, tableAddColumnAfter);
    expect(state.doc.firstChild?.child(0).childCount).toBe(3);

    state = runCommand(state, tableSetColumnAlign(TableAlign.Center));
    expect(getFormattingState(state).tableAlign).toBe(TableAlign.Center);
    const mdWithAlign = serializeDocToMarkdown(state.doc);
    expect(mdWithAlign).toContain(':---:');

    state = runCommand(state, tableDeleteRow);
    expect(state.doc.firstChild?.childCount).toBe(2);

    state = runCommand(state, tableDeleteColumn);
    expect(state.doc.firstChild?.child(0).childCount).toBe(2);

    state = runCommand(state, tableDelete);
    expect(getFormattingState(state).inTable).toBe(false);
  });

  test('finds matches across paragraphs and table cells with case sensitivity option', () => {
    const { doc } = parseMarkdownToDoc('# Hello world\n\n| A | B |\n| --- | --- |\n| hello | HELLO |');
    expect(findMatchesInDoc(doc, 'hello', false)).toHaveLength(3);
    expect(findMatchesInDoc(doc, 'hello', true)).toHaveLength(1);
    expect(findMatchesInDoc(doc, 'HELLO', true)).toHaveLength(1);
  });
});
