import type { Node as PmNode } from 'prosemirror-model';
import { type EditorState, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

export interface SearchMatch {
  from: number;
  to: number;
}

export interface SearchPluginState {
  query: string;
  caseSensitive: boolean;
  matches: readonly SearchMatch[];
  activeIndex: number;
  decorations: DecorationSet;
}

interface SearchMeta {
  query?: string;
  caseSensitive?: boolean;
  activeIndex?: number;
}

export const searchPluginKey = new PluginKey<SearchPluginState>('markdownWysiwygSearch');

export function findMatchesInDoc(doc: PmNode, query: string, caseSensitive: boolean): SearchMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;
    const haystack = caseSensitive ? node.text : node.text.toLowerCase();
    let offset = 0;
    while (offset <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, offset);
      if (idx < 0) break;
      matches.push({ from: pos + idx, to: pos + idx + needle.length });
      offset = idx + Math.max(1, needle.length);
    }
    return false;
  });
  return matches;
}

function buildSearchDecorations(doc: PmNode, matches: readonly SearchMatch[], activeIndex: number): DecorationSet {
  if (!matches.length) return DecorationSet.empty;
  const decorations = matches.map((match, index) => Decoration.inline(match.from, match.to, {
    class: index === activeIndex ? 'mdw-search-match mdw-search-match-active' : 'mdw-search-match',
  }));
  return DecorationSet.create(doc, decorations);
}

function createSearchState(doc: PmNode, query: string, caseSensitive: boolean, desiredIndex: number): SearchPluginState {
  const matches = findMatchesInDoc(doc, query, caseSensitive);
  const activeIndex = matches.length === 0
    ? -1
    : ((desiredIndex % matches.length) + matches.length) % matches.length;
  return {
    query,
    caseSensitive,
    matches,
    activeIndex,
    decorations: buildSearchDecorations(doc, matches, activeIndex),
  };
}

export function createSearchPlugin(): Plugin<SearchPluginState> {
  return new Plugin<SearchPluginState>({
    key: searchPluginKey,
    state: {
      init: (_config, state) => createSearchState(state.doc, '', false, -1),
      apply: (tr, prev) => {
        const meta = tr.getMeta(searchPluginKey) as SearchMeta | undefined;
        if (!meta && !tr.docChanged) return prev;
        const query = meta?.query ?? prev.query;
        const caseSensitive = meta?.caseSensitive ?? prev.caseSensitive;
        const nextIndex = meta?.activeIndex !== undefined
          ? meta.activeIndex
          : (query !== prev.query || caseSensitive !== prev.caseSensitive ? 0 : Math.max(0, prev.activeIndex));
        return createSearchState(tr.doc, query, caseSensitive, nextIndex);
      },
    },
    props: {
      decorations(state) {
        return searchPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
    },
  });
}

function scrollToMatch(view: EditorView, match: SearchMatch | undefined): void {
  if (!match) return;
  const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, match.from, match.to)).scrollIntoView();
  view.dispatch(tr);
}

export function updateSearchQuery(view: EditorView, query: string, caseSensitive: boolean): SearchPluginState {
  view.dispatch(view.state.tr.setMeta(searchPluginKey, { query, caseSensitive, activeIndex: 0 } satisfies SearchMeta));
  const next = searchPluginKey.getState(view.state)!;
  if (next.matches[0]) {
    const domPos = view.coordsAtPos(next.matches[0].from);
    const scroller = view.dom.closest('.mdw-scroll-container');
    if (scroller && domPos) {
      const rect = scroller.getBoundingClientRect();
      if (domPos.top < rect.top + 32 || domPos.bottom > rect.bottom - 32) {
        scroller.scrollTop += domPos.top - rect.top - rect.height / 3;
      }
    }
  }
  return next;
}

export function stepSearchMatch(view: EditorView, delta: 1 | -1): SearchPluginState {
  const prev = searchPluginKey.getState(view.state);
  if (!prev || !prev.matches.length) return prev!;
  const target = (prev.activeIndex + delta + prev.matches.length) % prev.matches.length;
  view.dispatch(view.state.tr.setMeta(searchPluginKey, { activeIndex: target } satisfies SearchMeta));
  const next = searchPluginKey.getState(view.state)!;
  scrollToMatch(view, next.matches[next.activeIndex]);
  return next;
}

export function replaceCurrentSearchMatch(view: EditorView, replacement: string): SearchPluginState {
  const prev = searchPluginKey.getState(view.state);
  if (!prev || prev.activeIndex < 0 || !prev.matches[prev.activeIndex]) return prev!;
  const match = prev.matches[prev.activeIndex];
  const tr = view.state.tr
    .insertText(replacement, match.from, match.to)
    .setMeta(searchPluginKey, { activeIndex: prev.activeIndex } satisfies SearchMeta);
  view.dispatch(tr.scrollIntoView());
  return searchPluginKey.getState(view.state)!;
}

export function replaceAllSearchMatches(view: EditorView, replacement: string): number {
  const prev = searchPluginKey.getState(view.state);
  if (!prev || !prev.matches.length) return 0;
  const count = prev.matches.length;
  const tr = view.state.tr;
  // Replace from end to start so earlier offsets remain valid.
  for (let i = prev.matches.length - 1; i >= 0; i--) {
    const match = prev.matches[i];
    tr.insertText(replacement, match.from, match.to);
  }
  view.dispatch(tr.scrollIntoView());
  return count;
}

export function getSearchState(state: EditorState): SearchPluginState {
  return searchPluginKey.getState(state) ?? createSearchState(state.doc, '', false, -1);
}
