import './markdownEditor.css';

import { defaultKeymap, history, historyKeymap, redoDepth, undoDepth } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { search, searchKeymap } from '@codemirror/search';
import { Annotation, Compartment, EditorState, type Extension, type Range, Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, drawSelection, dropCursor, EditorView, keymap, lineNumbers, placeholder, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { tagHighlighter, tags } from '@lezer/highlight';
import { GFM } from '@lezer/markdown';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { archiveSourceHistory, historyInputAction, MarkdownEditorSession, MarkdownHistoryAction, sourceMarkdownAfterTransaction } from './markdownEditorSession';
import { normalizeMarkdownLineEndings } from './markdownSourceEdits';
import { captureSourceLocation, restoreSourceLocation } from './markdownViewLocation';
import MarkdownWysiwygEditor from './markdownWysiwyg/MarkdownWysiwygEditor';

export interface MarkdownEditorProps {
  content: string;
  sourceView: boolean;
  /** The file is still loading; show its last known content without accepting input. */
  readOnly?: boolean;
  onChange: (content: string) => void;
  onFocus?: () => void;
  onBlur: () => void;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
}

const t = (key: string) => i18nService.t(key);

/** Marks documents replaced from outside the editor, which must not be written back. */
const externalContent = Annotation.define<boolean>();

const FRONTMATTER_RE = /^\uFEFF?---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/;
const FRONTMATTER_SCAN_LIMIT = 64 * 1024;

function frontmatterEnd(state: EditorState): number {
  const head = state.doc.sliceString(0, Math.min(state.doc.length, FRONTMATTER_SCAN_LIMIT));
  return FRONTMATTER_RE.exec(head)?.[0].length ?? 0;
}

function frontmatterLines(view: EditorView): DecorationSet {
  const end = frontmatterEnd(view.state);
  if (!end) return Decoration.none;
  const decorations: Range<Decoration>[] = [];
  for (let position = 0; position < end && position <= view.state.doc.length;) {
    const line = view.state.doc.lineAt(position);
    decorations.push(Decoration.line({ class: 'md-frontmatter-source' }).range(line.from));
    position = line.to + 1;
  }
  return Decoration.set(decorations);
}

/**
 * The Markdown parser reads YAML front matter as a rule and a heading. Keep
 * it plain in the source view instead of highlighting it as Markdown.
 */
const markdownSourceFrontmatter = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = frontmatterLines(view); }
  update(update: ViewUpdate) {
    if (update.docChanged) this.decorations = frontmatterLines(update.view);
  }
}, { decorations: value => value.decorations });

/** Static token classes, so code colors can follow the light and dark app themes in CSS. */
const markdownHighlighter = tagHighlighter([
  { tag: tags.keyword, class: 'md-tok-keyword' },
  { tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName], class: 'md-tok-name' },
  { tag: [tags.function(tags.variableName), tags.labelName], class: 'md-tok-function' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], class: 'md-tok-constant' },
  { tag: [tags.definition(tags.name), tags.separator], class: 'md-tok-definition' },
  {
    tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation, tags.modifier, tags.self, tags.namespace],
    class: 'md-tok-type',
  },
  { tag: [tags.operator, tags.operatorKeyword, tags.escape, tags.regexp, tags.special(tags.string)], class: 'md-tok-operator' },
  { tag: tags.url, class: 'md-tok-url' },
  { tag: [tags.meta, tags.comment], class: 'md-tok-comment' },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], class: 'md-tok-atom' },
  { tag: [tags.string, tags.inserted], class: 'md-tok-string' },
  { tag: tags.processingInstruction, class: 'md-tok-mark' },
  { tag: tags.invalid, class: 'md-tok-invalid' },
  { tag: tags.heading, class: 'md-tok-heading' },
  { tag: tags.emphasis, class: 'md-tok-emphasis' },
  { tag: tags.strong, class: 'md-tok-strong' },
  { tag: tags.strikethrough, class: 'md-tok-strike' },
  { tag: tags.link, class: 'md-tok-link' },
  { tag: tags.monospace, class: 'md-tok-monospace' },
  { tag: tags.quote, class: 'md-tok-quote' },
  { tag: tags.contentSeparator, class: 'md-tok-separator' },
]);

const searchPhrases = () => EditorState.phrases.of({
  Find: t('markdownSearchFind'),
  Replace: t('markdownSearchReplace'),
  next: t('markdownSearchNext'),
  previous: t('markdownSearchPrevious'),
  all: t('markdownSearchAll'),
  'match case': t('markdownSearchMatchCase'),
  regexp: t('markdownSearchRegexp'),
  'by word': t('markdownSearchByWord'),
  replace: t('markdownSearchReplaceOne'),
  'replace all': t('markdownSearchReplaceAll'),
  close: t('markdownSearchClose'),
  'current match': t('markdownSearchCurrentMatch'),
  'replaced $ matches': t('markdownSearchReplacedMatches'),
  'replaced match on line $': t('markdownSearchReplacedMatchOnLine'),
  'on line': t('markdownSearchOnLine'),
  'Go to line': t('markdownSearchGoToLine'),
  go: t('markdownSearchGo'),
});

const editability = (readOnly: boolean): Extension => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
];

/** The smallest single replacement that turns one text into another, so the view keeps its place. */
function minimalReplacement(current: string, next: string): { from: number; to: number; insert: string } {
  let from = 0;
  const shortest = Math.min(current.length, next.length);
  while (from < shortest && current.charCodeAt(from) === next.charCodeAt(from)) from++;
  let currentEnd = current.length;
  let nextEnd = next.length;
  while (currentEnd > from && nextEnd > from && current.charCodeAt(currentEnd - 1) === next.charCodeAt(nextEnd - 1)) {
    currentEnd--;
    nextEnd--;
  }
  return { from, to: currentEnd, insert: next.slice(from, nextEnd) };
}

type MarkdownSourceEditorProps = Omit<MarkdownEditorProps, 'sourceView' | 'resolveLocalFilePath'> & {
  session: MarkdownEditorSession;
};

function replaceSourceDocument(view: EditorView, content: string, undoHistory: Compartment): void {
  const current = view.state.doc.toString();
  const next = normalizeMarkdownLineEndings(content);
  if (current !== next) {
    view.dispatch({
      changes: minimalReplacement(current, next),
      annotations: [externalContent.of(true), Transaction.addToHistory.of(false)],
    });
  }
  view.dispatch({ effects: undoHistory.reconfigure([]) });
  view.dispatch({ effects: undoHistory.reconfigure(history()) });
}

const MarkdownSourceEditor: React.FC<MarkdownSourceEditorProps> = props => {
  const rootRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorView | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const rawContent = useRef(props.content);
  const initialContent = useRef(props.content);
  const undoHistory = useRef(new Compartment());
  const editable = useRef(new Compartment());

  useLayoutEffect(() => {
    if (!rootRef.current) return;
    const initial = propsRef.current;
    const { session } = initial;
    session.synchronize(initial.content);
    initialContent.current = initial.content;
    rawContent.current = initial.content;
    const replayArchived = (view: EditorView, action: MarkdownHistoryAction): boolean => {
      const depth = action === MarkdownHistoryAction.Undo ? undoDepth : redoDepth;
      if (propsRef.current.readOnly || depth(view.state) || !session.can(action)) return false;
      session.archive(archiveSourceHistory(view.state, rawContent.current, initialContent.current));
      const next = session.step(action);
      if (next === null) return false;
      rawContent.current = initialContent.current = next;
      replaceSourceDocument(view, next, undoHistory.current);
      propsRef.current.onChange(next);
      return true;
    };
    const view = new EditorView({
      parent: rootRef.current,
      state: EditorState.create({
        doc: normalizeMarkdownLineEndings(initial.content),
        extensions: [
          markdown({ base: markdownLanguage, extensions: GFM, codeLanguages: languages }),
          keymap.of([
            { key: 'Mod-z', run: v => replayArchived(v, MarkdownHistoryAction.Undo) },
            { key: 'Mod-Shift-z', run: v => replayArchived(v, MarkdownHistoryAction.Redo) },
            { key: 'Mod-y', run: v => replayArchived(v, MarkdownHistoryAction.Redo) },
          ]),
          EditorView.domEventHandlers({
            beforeinput(event, currentView) {
              const action = historyInputAction(event.inputType);
              return action !== null && replayArchived(currentView, action);
            },
          }),
          undoHistory.current.of(history()),
          editable.current.of(editability(Boolean(initial.readOnly))),
          drawSelection(),
          dropCursor(),
          EditorView.lineWrapping,
          lineNumbers(),
          markdownSourceFrontmatter,
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          search({ top: true }),
          searchPhrases(),
          placeholder(t('markdownEditorPlaceholder')),
          EditorView.contentAttributes.of({ 'aria-label': t('markdownEditorLabel'), 'aria-multiline': 'true' }),
          syntaxHighlighting(markdownHighlighter),
          EditorView.domEventHandlers({
            focus: () => { propsRef.current.onFocus?.(); },
            blur: () => { propsRef.current.onBlur(); },
          }),
          EditorView.updateListener.of(update => {
            let changed = false;
            for (const transaction of update.transactions) {
              if (!transaction.docChanged || transaction.annotation(externalContent)) continue;
              if (!transaction.isUserEvent(MarkdownHistoryAction.Undo) && !transaction.isUserEvent(MarkdownHistoryAction.Redo)) {
                session.discardRedo();
              }
              rawContent.current = sourceMarkdownAfterTransaction(rawContent.current, transaction, initialContent.current);
              changed = true;
            }
            if (changed) propsRef.current.onChange(rawContent.current);
          }),
        ],
      }),
    });
    editorRef.current = view;
    if (session.location) restoreSourceLocation(view, session.location);
    return () => {
      session.location = captureSourceLocation(view) ?? session.location;
      session.archive(archiveSourceHistory(view.state, rawContent.current, initialContent.current));
      view.destroy();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    editorRef.current?.dispatch({ effects: editable.current.reconfigure(editability(Boolean(props.readOnly))) });
  }, [props.readOnly]);

  useEffect(() => {
    const view = editorRef.current;
    if (!view || props.content === rawContent.current) return;
    props.session.synchronize(props.content);
    rawContent.current = initialContent.current = props.content;
    replaceSourceDocument(view, props.content, undoHistory.current);
  }, [props.content, props.session]);

  return <div ref={rootRef} className="markdown-file-editor md-source-view" />;
};

const MarkdownEditor: React.FC<MarkdownEditorProps> = ({ sourceView, resolveLocalFilePath, onChange, ...props }) => {
  const [session] = useState(() => new MarkdownEditorSession(props.content));
  const change = (next: string) => {
    session.content = next;
    onChange(next);
  };
  return sourceView
    ? <MarkdownSourceEditor {...props} session={session} onChange={change} />
    : <MarkdownWysiwygEditor {...props} session={session} onChange={change} resolveLocalFilePath={resolveLocalFilePath} />;
};

export default MarkdownEditor;
