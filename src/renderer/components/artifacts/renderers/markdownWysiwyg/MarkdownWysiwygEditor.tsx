import './markdownWysiwyg.css';

import { dropCursor } from 'prosemirror-dropcursor';
import { gapCursor } from 'prosemirror-gapcursor';
import { history, isHistoryTransaction, redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { type Node as PmNode, Slice } from 'prosemirror-model';
import { type Command, EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { fixTables, tableEditing } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import {
  archivePreviewHistory,
  historyInputAction,
  type MarkdownEditorSession,
  MarkdownHistoryAction,
  type MarkdownPreviewBaseline,
  previewMarkdown,
} from '../markdownEditorSession';
import { capturePreviewLocation, restorePreviewLocation } from '../markdownViewLocation';
import { parseMarkdownFragment, parseMarkdownToDoc } from './bridge';
import { createCodeHighlightPlugin } from './codeHighlight';
import {
  applyLink,
  BlockStyle,
  buildMarkdownInputRules,
  buildMarkdownKeymaps,
  findLinkRangeAt,
  type FormattingState,
  getFormattingState,
  insertHorizontalRule,
  insertMathBlock,
  insertTable,
  removeLink,
  setHeading,
  setParagraph,
  tableAddColumnAfter,
  tableAddColumnBefore,
  tableAddRowAfter,
  tableAddRowBefore,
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
import {
  computePopoverPosition,
  ImagePopover,
  LinkPopover,
  MathPopover,
  type PopoverAnchor,
  RawBlockPopover,
  SearchBar,
} from './MarkdownPopovers';
import MarkdownWysiwygToolbar from './MarkdownWysiwygToolbar';
import { createMarkdownNodeViews, openMarkdownLink, syncMarkdownControlEditability } from './nodeViews';
import { MarkdownNode, type TableAlign } from './schema';
import {
  createSearchPlugin,
  getSearchState,
  replaceAllSearchMatches,
  replaceCurrentSearchMatch,
  searchPluginKey,
  stepSearchMatch,
  updateSearchQuery,
} from './searchPlugin';

const t = (key: string) => i18nService.t(key);

const LOOKS_LIKE_MARKDOWN_RE = /(?:^|\n)(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|\|.+\|)|(?:\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\))/;

export interface MarkdownWysiwygEditorProps {
  content: string;
  session: MarkdownEditorSession;
  readOnly?: boolean;
  onChange: (content: string) => void;
  onFocus?: () => void;
  onBlur: () => void;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
}

const ActivePopoverKind = {
  Link: 'link',
  Math: 'math',
  Image: 'image',
  RawBlock: 'rawBlock',
} as const;

type ActivePopover =
  | {
    kind: typeof ActivePopoverKind.Link;
    anchor: PopoverAnchor;
    href: string;
    text: string;
    editing: boolean;
    canUnlink: boolean;
  }
  | {
    kind: typeof ActivePopoverKind.Math;
    anchor: PopoverAnchor;
    pos: number;
    latex: string;
    displayMode: boolean;
  }
  | {
    kind: typeof ActivePopoverKind.Image;
    anchor: PopoverAnchor;
    pos: number;
    src: string;
    alt: string;
  }
  | {
    kind: typeof ActivePopoverKind.RawBlock;
    anchor: PopoverAnchor;
    pos: number;
    nodeName: string;
    raw: string;
  };

const EMPTY_FORMATTING: FormattingState = {
  blockStyle: BlockStyle.Paragraph,
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: null,
  bulletList: false,
  orderedList: false,
  taskList: false,
  blockquote: false,
  inTable: false,
  tableAlign: null,
  canUndo: false,
  canRedo: false,
};

function rawBlockTitle(nodeName: string): string {
  switch (nodeName) {
    case MarkdownNode.Frontmatter:
      return t('markdownFrontmatterTitle');
    case MarkdownNode.FootnoteDef:
      return t('markdownFootnoteDefinition');
    case MarkdownNode.LinkDefinitions:
      return t('markdownLinkDefinitions');
    default:
      return t('markdownHtmlBlockTitle');
  }
}

const MarkdownWysiwygEditor: React.FC<MarkdownWysiwygEditorProps> = props => {
  const frameRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const editorHostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const baselineRef = useRef<MarkdownPreviewBaseline | null>(null);
  const replayArchived = useRef<(action: MarkdownHistoryAction) => boolean>(() => false);
  const lastEmittedRef = useRef(props.content);
  const propsRef = useRef(props);
  propsRef.current = props;

  const [formatting, setFormatting] = useState<FormattingState>(EMPTY_FORMATTING);
  const [popover, setPopover] = useState<ActivePopover | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchStats, setSearchStats] = useState({ count: 0, activeIndex: -1 });

  const anchorForElement = useCallback((el: HTMLElement, width = 300, height = 160): PopoverAnchor => {
    const scroller = scrollerRef.current;
    if (!scroller) return { left: 16, top: 16 };
    return computePopoverPosition(el.getBoundingClientRect(), scroller, width, height);
  }, []);

  const anchorForSelection = useCallback((view: EditorView, width = 300, height = 160): PopoverAnchor => {
    const scroller = scrollerRef.current;
    if (!scroller) return { left: 16, top: 16 };
    const coords = view.coordsAtPos(view.state.selection.from);
    const rect = new DOMRect(coords.left, coords.top, Math.max(1, coords.right - coords.left), Math.max(18, coords.bottom - coords.top));
    return computePopoverPosition(rect, scroller, width, height);
  }, []);

  const openLinkPopover = useCallback((editing: boolean, anchorEl?: HTMLElement, posOverride?: number) => {
    const view = viewRef.current;
    if (!view) return;
    const lookupPos = posOverride ?? view.state.selection.from;
    const existing = findLinkRangeAt(view.state, lookupPos);
    const selectedText = !view.state.selection.empty
      ? view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '')
      : '';
    const href = existing?.href || anchorEl?.getAttribute('href') || '';
    const text = existing?.text || selectedText || anchorEl?.textContent || '';
    const anchor = anchorEl ? anchorForElement(anchorEl, 300, editing ? 175 : 44) : anchorForSelection(view, 300, 175);
    setPopover({
      kind: ActivePopoverKind.Link,
      anchor,
      href,
      text,
      editing: editing || !href,
      canUnlink: Boolean(existing || href),
    });
  }, [anchorForElement, anchorForSelection]);

  const undoEdit = useCallback<Command>((state, dispatch) =>
    !propsRef.current.readOnly && (undo(state, dispatch) || replayArchived.current(MarkdownHistoryAction.Undo)), []);
  const redoEdit = useCallback<Command>((state, dispatch) =>
    !propsRef.current.readOnly && (redo(state, dispatch) || replayArchived.current(MarkdownHistoryAction.Redo)), []);

  const buildEditorState = useCallback((markdown: string): EditorState => {
    const parsed = parseMarkdownToDoc(markdown);
    let state = EditorState.create({
      doc: parsed.doc,
      plugins: [
        buildMarkdownInputRules(),
        ...buildMarkdownKeymaps({
          onUndo: undoEdit,
          onRedo: redoEdit,
          onOpenLinkEditor: () => {
            if (!propsRef.current.readOnly) openLinkPopover(true);
          },
          onOpenSearch: () => setSearchOpen(true),
        }),
        history(),
        tableEditing(),
        dropCursor({ color: 'var(--lobster-primary)', width: 2 }),
        gapCursor(),
        createCodeHighlightPlugin(),
        createSearchPlugin(),
      ],
    });
    const fix = fixTables(state);
    if (fix) state = state.apply(fix.setMeta('addToHistory', false));
    baselineRef.current = { content: markdown, doc: state.doc, snapshot: parsed.snapshot };
    return state;
  }, [openLinkPopover, undoEdit, redoEdit]);

  const replaceDocument = useCallback((view: EditorView, content: string) => {
    lastEmittedRef.current = content;
    const prevScroll = scrollerRef.current?.scrollTop ?? 0;
    const { query, caseSensitive, activeIndex } = getSearchState(view.state);
    let nextState = buildEditorState(content);
    if (query) nextState = nextState.apply(nextState.tr.setMeta(searchPluginKey, { query, caseSensitive, activeIndex }));
    view.updateState(nextState);
    setFormatting(getFormattingState(nextState));
    const search = getSearchState(nextState);
    setSearchStats({ count: search.matches.length, activeIndex: search.activeIndex });
    setPopover(null);
    if (scrollerRef.current) scrollerRef.current.scrollTop = prevScroll;
  }, [buildEditorState]);

  replayArchived.current = action => {
    const view = viewRef.current;
    const baseline = baselineRef.current;
    const { session, readOnly, onChange } = propsRef.current;
    const depth = action === MarkdownHistoryAction.Undo ? undoDepth : redoDepth;
    if (!view || !baseline || readOnly || depth(view.state) || !session.can(action)) return false;
    session.archive(archivePreviewHistory(view.state, baseline));
    const next = session.step(action);
    if (next === null) return false;
    const scroller = scrollerRef.current;
    const location = scroller && capturePreviewLocation(view, scroller, baseline);
    replaceDocument(view, next);
    if (scroller && location && baselineRef.current) restorePreviewLocation(view, scroller, baselineRef.current, location);
    onChange(next);
    return true;
  };

  useLayoutEffect(() => {
    const host = editorHostRef.current;
    const scroller = scrollerRef.current;
    if (!host || !scroller) return undefined;

    const { session } = propsRef.current;
    session.synchronize(propsRef.current.content);
    lastEmittedRef.current = propsRef.current.content;
    const initialState = buildEditorState(propsRef.current.content);
    setFormatting(getFormattingState(initialState));

    const view = new EditorView(host, {
      state: initialState,
      editable: () => !propsRef.current.readOnly,
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': t('markdownEditorLabel'),
        class: 'mdw-prose',
      },
      nodeViews: createMarkdownNodeViews({
        resolveLocalFilePath: (href, text) => propsRef.current.resolveLocalFilePath?.(href, text) ?? null,
        onEditMath: (pos, node, anchorEl) => {
          if (propsRef.current.readOnly) return;
          setPopover({
            kind: ActivePopoverKind.Math,
            anchor: anchorForElement(anchorEl, 360, 210),
            pos,
            latex: String(node.attrs.latex ?? ''),
            displayMode: node.type.name === MarkdownNode.MathBlock,
          });
        },
        onEditImage: (pos, node, anchorEl) => {
          if (propsRef.current.readOnly) return;
          setPopover({
            kind: ActivePopoverKind.Image,
            anchor: anchorForElement(anchorEl, 320, 175),
            pos,
            src: String(node.attrs.src ?? ''),
            alt: String(node.attrs.alt ?? ''),
          });
        },
        onEditRawBlock: (pos, node, anchorEl) => {
          if (propsRef.current.readOnly) return;
          setPopover({
            kind: ActivePopoverKind.RawBlock,
            anchor: anchorForElement(anchorEl, 380, 240),
            pos,
            nodeName: node.type.name,
            raw: String(node.attrs.raw ?? ''),
          });
        },
      }),
      dispatchTransaction(tr) {
        const nextState = view.state.apply(tr);
        view.updateState(nextState);
        setFormatting(getFormattingState(nextState));

        const search = getSearchState(nextState);
        setSearchStats(prev => (
          prev.count === search.matches.length && prev.activeIndex === search.activeIndex
            ? prev
            : { count: search.matches.length, activeIndex: search.activeIndex }
        ));

        if (tr.docChanged && baselineRef.current) {
          if (!isHistoryTransaction(tr)) session.discardRedo();
          const markdown = previewMarkdown(nextState.doc, baselineRef.current);
          if (markdown !== lastEmittedRef.current) {
            lastEmittedRef.current = markdown;
            propsRef.current.onChange(markdown);
          }
        }
      },
      handleDOMEvents: {
        beforeinput: (_view, event) => {
          const action = historyInputAction(event.inputType);
          if (!action || !replayArchived.current(action)) return false;
          event.preventDefault();
          return true;
        },
        focus: () => {
          propsRef.current.onFocus?.();
          return false;
        },
        blur: () => {
          propsRef.current.onBlur();
          return false;
        },
        keydown: (currentView, event) => {
          if (event.key === 'Meta' || event.key === 'Control') {
            currentView.dom.classList.add('mdw-modifier-pressed');
          }
          return false;
        },
        keyup: (currentView, event) => {
          if (event.key === 'Meta' || event.key === 'Control') {
            currentView.dom.classList.remove('mdw-modifier-pressed');
          }
          return false;
        },
      },
      handleClickOn(currentView, pos, _node, _nodePos, event) {
        const target = event.target as Element | null;
        const anchorEl = target?.closest('a.mdw-link') as HTMLAnchorElement | null;
        if (anchorEl) {
          event.preventDefault();
          const href = anchorEl.getAttribute('href') ?? '';
          if (event.metaKey || event.ctrlKey) {
            openMarkdownLink(href, propsRef.current.resolveLocalFilePath);
            return true;
          }
          // Move caret cleanly to the clicked position and open the Link Popover.
          if (currentView.state.selection.empty) {
            const safePos = Math.max(0, Math.min(pos, currentView.state.doc.content.size));
            currentView.dispatch(currentView.state.tr.setSelection(TextSelection.near(currentView.state.doc.resolve(safePos))));
          }
          openLinkPopover(false, anchorEl, pos);
          return true;
        }
        setPopover(null);
        return false;
      },
      handlePaste(currentView, event) {
        if (propsRef.current.readOnly) return true;
        if (currentView.state.selection.$from.parent.type.name === MarkdownNode.CodeBlock) {
          return false;
        }
        const html = event.clipboardData?.getData('text/html') ?? '';
        const text = event.clipboardData?.getData('text/plain') ?? '';
        if (!html && text && LOOKS_LIKE_MARKDOWN_RE.test(text)) {
          const fragment = parseMarkdownFragment(text);
          if (fragment.childCount > 0) {
            event.preventDefault();
            currentView.dispatch(currentView.state.tr.replaceSelection(new Slice(fragment, 0, 0)).scrollIntoView());
            return true;
          }
        }
        return false;
      },
    });

    viewRef.current = view;
    if (session.location && baselineRef.current) restorePreviewLocation(view, scroller, baselineRef.current, session.location);
    return () => {
      if (baselineRef.current) {
        session.location = capturePreviewLocation(view, scroller, baselineRef.current) ?? session.location;
        session.archive(archivePreviewHistory(view.state, baselineRef.current));
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [anchorForElement, buildEditorState, openLinkPopover]);

  // Keep readOnly synchronized without rebuilding editor state.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.setProps({ editable: () => !props.readOnly });
    syncMarkdownControlEditability(view);
  }, [props.readOnly]);

  // Apply external updates (e.g., Agent edits on disk or conflict resolution) cleanly.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || props.content === lastEmittedRef.current) return;
    props.session.synchronize(props.content);
    replaceDocument(view, props.content);
  }, [props.content, props.session, replaceDocument]);

  // Close popovers on click outside (popovers scroll naturally with the document).
  useEffect(() => {
    if (!popover) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.mdw-popover')) return;
      if (event.target instanceof Element && event.target.closest('a.mdw-link, .mdw-math-inline, .mdw-math-block, .mdw-image-wrap, .mdw-raw-edit-btn, .mdw-html-block-edit')) {
        return;
      }
      setPopover(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [popover]);

  const runCommand = useCallback((command: (state: EditorState, dispatch?: EditorView['dispatch'], view?: EditorView) => boolean) => {
    const view = viewRef.current;
    if (!view || propsRef.current.readOnly) return;
    command(view.state, view.dispatch, view);
    view.focus();
  }, []);

  const handleSelectBlockStyle = useCallback((style: BlockStyle) => {
    switch (style) {
      case BlockStyle.Paragraph:
        runCommand(setParagraph);
        break;
      case BlockStyle.Heading1:
        runCommand(setHeading(1));
        break;
      case BlockStyle.Heading2:
        runCommand(setHeading(2));
        break;
      case BlockStyle.Heading3:
        runCommand(setHeading(3));
        break;
      case BlockStyle.Heading4:
        runCommand(setHeading(4));
        break;
      case BlockStyle.Heading5:
        runCommand(setHeading(5));
        break;
      case BlockStyle.Heading6:
        runCommand(setHeading(6));
        break;
      case BlockStyle.CodeBlock:
        runCommand(toggleCodeBlock);
        break;
      default:
        break;
    }
  }, [runCommand]);

  const handleSearchQueryChange = useCallback((query: string, caseSensitive: boolean) => {
    setSearchQuery(query);
    setSearchCaseSensitive(caseSensitive);
    const view = viewRef.current;
    if (!view) return;
    const state = updateSearchQuery(view, query, caseSensitive);
    setSearchStats({ count: state.matches.length, activeIndex: state.activeIndex });
  }, []);

  const handleCloseSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    const view = viewRef.current;
    if (view) {
      updateSearchQuery(view, '', searchCaseSensitive);
      view.focus();
    }
  }, [searchCaseSensitive]);

  const updateNodeAtPos = useCallback((pos: number, updater: (node: PmNode) => Record<string, unknown> | null) => {
    const view = viewRef.current;
    if (!view || propsRef.current.readOnly) return;
    const node = view.state.doc.nodeAt(pos);
    if (!node) return;
    const nextAttrs = updater(node);
    if (nextAttrs === null) {
      const tr = view.state.tr.delete(pos, pos + node.nodeSize);
      view.dispatch(tr.scrollIntoView());
    } else {
      const tr = view.state.tr.setNodeMarkup(pos, undefined, nextAttrs);
      view.dispatch(tr.scrollIntoView());
    }
    setPopover(null);
    view.focus();
  }, []);

  const selectAfterEmptyClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view || event.target !== scrollerRef.current) return;
    const endPos = view.state.doc.content.size;
    const selection = TextSelection.near(view.state.doc.resolve(endPos), -1);
    if (!(selection instanceof NodeSelection)) {
      view.dispatch(view.state.tr.setSelection(selection));
    }
    view.focus();
  }, []);

  return (
    <div ref={frameRef} className="mdw-editor-frame">
      <MarkdownWysiwygToolbar
        formatting={{
          ...formatting,
          canUndo: formatting.canUndo || props.session.can(MarkdownHistoryAction.Undo),
          canRedo: formatting.canRedo || props.session.can(MarkdownHistoryAction.Redo),
        }}
        readOnly={Boolean(props.readOnly)}
        onUndo={() => runCommand(undoEdit)}
        onRedo={() => runCommand(redoEdit)}
        onSelectBlockStyle={handleSelectBlockStyle}
        onToggleBold={() => runCommand(toggleBold)}
        onToggleItalic={() => runCommand(toggleItalic)}
        onToggleStrike={() => runCommand(toggleStrike)}
        onToggleInlineCode={() => runCommand(toggleInlineCode)}
        onOpenLink={() => openLinkPopover(true)}
        onToggleBulletList={() => runCommand(toggleBulletList)}
        onToggleOrderedList={() => runCommand(toggleOrderedList)}
        onToggleTaskList={() => runCommand(toggleTaskList)}
        onToggleBlockquote={() => runCommand(toggleBlockquote)}
        onToggleCodeBlock={() => runCommand(toggleCodeBlock)}
        onInsertTable={() => runCommand(insertTable(3, 3))}
        onInsertHorizontalRule={() => runCommand(insertHorizontalRule)}
        onInsertMathBlock={() => runCommand(insertMathBlock())}
        onToggleSearch={() => {
          if (searchOpen) handleCloseSearch();
          else setSearchOpen(true);
        }}
        onTableAddRowBefore={() => runCommand(tableAddRowBefore)}
        onTableAddRowAfter={() => runCommand(tableAddRowAfter)}
        onTableDeleteRow={() => runCommand(tableDeleteRow)}
        onTableAddColumnBefore={() => runCommand(tableAddColumnBefore)}
        onTableAddColumnAfter={() => runCommand(tableAddColumnAfter)}
        onTableDeleteColumn={() => runCommand(tableDeleteColumn)}
        onTableAlign={(align: TableAlign | null) => runCommand(tableSetColumnAlign(align))}
        onTableDelete={() => runCommand(tableDelete)}
      />

      {searchOpen && (
        <SearchBar
          query={searchQuery}
          caseSensitive={searchCaseSensitive}
          matchCount={searchStats.count}
          activeIndex={searchStats.activeIndex}
          readOnly={Boolean(props.readOnly)}
          onQueryChange={handleSearchQueryChange}
          onNext={() => {
            const view = viewRef.current;
            if (view) stepSearchMatch(view, 1);
          }}
          onPrev={() => {
            const view = viewRef.current;
            if (view) stepSearchMatch(view, -1);
          }}
          onReplace={replacement => {
            const view = viewRef.current;
            if (view && !props.readOnly) replaceCurrentSearchMatch(view, replacement);
          }}
          onReplaceAll={replacement => {
            const view = viewRef.current;
            if (view && !props.readOnly) replaceAllSearchMatches(view, replacement);
          }}
          onClose={handleCloseSearch}
        />
      )}

      <div
        ref={scrollerRef}
        className="mdw-scroll-container"
        onClick={selectAfterEmptyClick}
      >
        <div
          ref={editorHostRef}
          className={`mdw-host${props.content.length === 0 ? ' mdw-is-empty' : ''}`}
          data-placeholder={t('markdownEditorPlaceholder')}
        />

        {popover?.kind === ActivePopoverKind.Link && (
          <LinkPopover
            anchor={popover.anchor}
            initialHref={popover.href}
            initialText={popover.text}
            initialEditing={popover.editing}
            canUnlink={popover.canUnlink}
            readOnly={Boolean(props.readOnly)}
            onOpen={href => openMarkdownLink(href, props.resolveLocalFilePath)}
            onSave={(href, text) => {
              runCommand(applyLink(href, text));
              setPopover(null);
            }}
            onUnlink={() => {
              runCommand(removeLink);
              setPopover(null);
            }}
            onClose={() => {
              setPopover(null);
              viewRef.current?.focus();
            }}
          />
        )}

        {popover?.kind === ActivePopoverKind.Math && (
          <MathPopover
            anchor={popover.anchor}
            initialLatex={popover.latex}
            displayMode={popover.displayMode}
            onSave={latex => updateNodeAtPos(popover.pos, node => ({ ...node.attrs, latex }))}
            onDelete={() => updateNodeAtPos(popover.pos, () => null)}
            onClose={() => {
              setPopover(null);
              viewRef.current?.focus();
            }}
          />
        )}

        {popover?.kind === ActivePopoverKind.Image && (
          <ImagePopover
            anchor={popover.anchor}
            initialSrc={popover.src}
            initialAlt={popover.alt}
            onSave={(src, alt) => updateNodeAtPos(popover.pos, node => ({ ...node.attrs, src, alt }))}
            onDelete={() => updateNodeAtPos(popover.pos, () => null)}
            onClose={() => {
              setPopover(null);
              viewRef.current?.focus();
            }}
          />
        )}

        {popover?.kind === ActivePopoverKind.RawBlock && (
          <RawBlockPopover
            anchor={popover.anchor}
            title={rawBlockTitle(popover.nodeName)}
            initialRaw={popover.raw}
            onSave={raw => updateNodeAtPos(popover.pos, node => ({ ...node.attrs, raw }))}
            onDelete={() => updateNodeAtPos(popover.pos, () => null)}
            onClose={() => {
              setPopover(null);
              viewRef.current?.focus();
            }}
          />
        )}
      </div>
    </div>
  );
};

export default MarkdownWysiwygEditor;
