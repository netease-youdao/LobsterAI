import { history as sourceHistory } from '@codemirror/commands';
import { Compartment, EditorState as SourceState } from '@codemirror/state';
import { history as previewHistory } from 'prosemirror-history';
import { EditorState as PreviewState } from 'prosemirror-state';
import { describe, expect, test } from 'vitest';

import { archivePreviewHistory, archiveSourceHistory, MarkdownEditorSession, MarkdownHistoryAction, previewMarkdown } from './markdownEditorSession';
import { normalizeMarkdownLineEndings } from './markdownSourceEdits';
import { markdownPositions } from './markdownViewLocation';
import { parseMarkdownToDoc } from './markdownWysiwyg/bridge';

const { Undo, Redo } = MarkdownHistoryAction;

describe('Markdown history across editor views', () => {
  test('replays both engines in chronological order and restores the exact original bytes', () => {
    const original = '\uFEFF# Title\r\n\r\n<!-- keep -->\r\n\nLast';
    const baseline = { ...parseMarkdownToDoc(original), content: original };
    const rich = PreviewState.create({ doc: baseline.doc, plugins: [previewHistory()] });
    const edited = rich.apply(rich.tr.insertText('!', 6));
    const first = previewMarkdown(edited.doc, baseline);
    const session = new MarkdownEditorSession(first);
    session.archive(archivePreviewHistory(edited, baseline));

    const source = SourceState.create({
      doc: normalizeMarkdownLineEndings(first),
      extensions: new Compartment().of(sourceHistory()),
    });
    const sourceChange = source.update({ changes: { from: 1, insert: 'source ' } });
    const second = first.replace('# Title', 'source # Title');
    session.archive(archiveSourceHistory(sourceChange.state, second, first));
    expect(session.step(Undo)).toBe(first);
    expect(session.step(Undo)).toBe(original);
    expect(session.step(Undo)).toBeNull();
    expect(session.step(Redo)).toBe(first);
    expect(session.step(Redo)).toBe(second);
    expect(session.can(Redo)).toBe(false);
  });

  test('a new edit cuts off redo, and accepting an external revision clears both branches', () => {
    const base = 'note';
    const source = SourceState.create({ doc: base, extensions: sourceHistory() });
    const edited = source.update({ changes: { from: 4, insert: '!' } }).state;
    const twice = edited.update({ changes: { from: 0, insert: '?' } }).state;
    const session = new MarkdownEditorSession('?note!');
    session.archive(archiveSourceHistory(twice, '?note!', base));
    expect(session.step(Undo)).toBe('note!');
    session.discardRedo();
    expect(session.can(Redo)).toBe(false);
    expect(session.step(Undo)).toBe(base);
    expect(session.step(Redo)).toBe('note!');
    expect(session.can(Redo)).toBe(false);
    session.location = { anchor: 1, head: 2, visible: 0, margin: 10 };
    session.synchronize('disk version');
    expect(session.can(Undo)).toBe(false);
    expect(session.can(Redo)).toBe(false);
    expect(session.location).toBeNull();
  });

  test('undoing a deletion restores mixed original line endings even after leaving source view', () => {
    const original = '\uFEFFfirst\r\nsecond\nthird';
    const state = SourceState.create({ doc: normalizeMarkdownLineEndings(original), extensions: sourceHistory() });
    const from = state.doc.line(2).to;
    const edited = state.update({ changes: { from, to: from + 1 } }).state;
    const changed = '\uFEFFfirst\r\nsecondthird';
    const session = new MarkdownEditorSession(changed);
    session.archive(archiveSourceHistory(edited, changed, original));
    expect(session.step(Undo)).toBe(original);
    expect(session.step(Redo)).toBe(changed);
  });
});

describe('Markdown source and preview positions', () => {
  test('maps repeated text to its own block through BOM, CRLF, blank lines and inline formatting', () => {
    const content = '\uFEFF## Echo\r\n\r\n\r\nPrefix **Echo** suffix\r\n\r\n## Echo\r\n';
    const baseline = { ...parseMarkdownToDoc(content), content };
    const positions = markdownPositions(baseline.doc, baseline);
    const normalized = normalizeMarkdownLineEndings(content);
    const offsets = Array.from(normalized.matchAll(/Echo/g), match => match.index + 2);
    const previewOffsets: number[] = [];
    baseline.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'Echo') previewOffsets.push(pos + 2);
    });
    expect(previewOffsets).toHaveLength(3);
    expect(previewOffsets.map(pos => positions.toSource(pos))).toEqual(offsets);
    expect(offsets.map(pos => positions.toPreview(pos))).toEqual(previewOffsets);
  });

  test('maps either direction of an inline text selection inside the Markdown delimiters', () => {
    const content = 'before **重点** after\n';
    const baseline = { ...parseMarkdownToDoc(content), content };
    const positions = markdownPositions(baseline.doc, baseline);
    const from = content.indexOf('重点');
    const to = from + '重点'.length;
    const left = positions.toPreview(from);
    const right = positions.toPreview(to);
    expect(baseline.doc.textBetween(left, right)).toBe('重点');
    expect([positions.toSource(left, 1), positions.toSource(right, -1)]).toEqual([from, to]);
    expect([positions.toSource(right, -1), positions.toSource(left, 1)]).toEqual([to, from]);
  });

  test('updates downstream source offsets when a preceding block changes in preview', () => {
    const content = '# Heading\n\nLast paragraph\n';
    const baseline = { ...parseMarkdownToDoc(content), content };
    const state = PreviewState.create({ doc: baseline.doc });
    const doc = state.tr.insertText('Longer ', 1).doc;
    const source = previewMarkdown(doc, baseline);
    const positions = markdownPositions(doc, baseline);
    const cursor = doc.child(0).nodeSize + 1 + 'Last'.length;
    expect(positions.toSource(cursor)).toBe(source.indexOf(' paragraph'));
    expect(positions.toPreview(source.indexOf(' paragraph'))).toBe(cursor);
  });
});
