import { defaultKeymap, historyKeymap } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  LanguageDescription,
  LanguageSupport,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { unifiedMergeView } from '@codemirror/merge';
import {
  closeSearchPanel,
  getSearchQuery,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
  searchPanelOpen,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { Compartment, EditorState,Extension, Prec } from '@codemirror/state';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  keymap,
  lineNumbers,
  Panel,
  rectangularSelection,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import CodeMirror from '@uiw/react-codemirror';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { copyTextToClipboard } from '../services/clipboard';
import { i18nService } from '../services/i18n';
import {
  canHighlightCode,
  CODE_TOKEN_STYLES_DARK,
  CODE_TOKEN_STYLES_LIGHT,
  type CodeTokenKind,
  DiffLineKind,
  highlightCodeToSpans,
  type HighlightedCodeSpan,
  parseUnifiedDiffLines,
  type UnifiedDiffLine,
} from '../utils/codeHighlight';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './cowork/conversationAnalytics';
import Tooltip, { TooltipAlign, TooltipPosition } from './ui/Tooltip';

const CodeBlockIcon: React.FC<{
  className?: string;
  children: React.ReactNode;
  viewBox?: string;
}> = ({ className, children, viewBox = '0 0 24 24' }) => (
  <svg
    className={className}
    viewBox={viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const ChevronIcon: React.FC<{ className?: string; direction: 'up' | 'down' }> = ({ className, direction }) => (
  <CodeBlockIcon className={className}>
    {direction === 'up' ? (
      <path d="m6 15 6-6 6 6" />
    ) : (
      <path d="m6 9 6 6 6-6" />
    )}
  </CodeBlockIcon>
);

const SearchIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <path d="m21 21-4.35-4.35" />
    <circle cx="11" cy="11" r="7" />
  </CodeBlockIcon>
);

/** Word-wrap toggle icon: mimics a "wrap text" glyph */
const WrapTextIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <line x1="3" y1="6" x2="21" y2="6" />
    <path d="M3 12h13a3 3 0 0 1 0 6h-3" />
    <polyline points="11 15 8 18 11 21" />
    <line x1="3" y1="18" x2="5" y2="18" />
  </CodeBlockIcon>
);

const FullscreenIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <path d="M14.5 5H19v4.5" />
    <path d="M9.5 19H5v-4.5" />
    <path d="M19 5l-5 5" />
    <path d="M5 19l5-5" />
  </CodeBlockIcon>
);

const FullscreenExitIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <path d="M10 5v5H5" />
    <path d="M5 10l5-5" />
    <path d="M14 19v-5h5" />
    <path d="M19 14l-5 5" />
  </CodeBlockIcon>
);

const getCodeBlockAnalyticsParams = (
  code: string,
  lang: string | null,
  isDiffBlock: boolean,
) => ({
  language: lang || 'text',
  isDiffBlock,
  codeLength: code.length,
  codeLengthBucket: bucketLength(code.length),
  codeLineCount: getMessageLineCount(code),
});

const CopyCodeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <rect x="8" y="8" width="11" height="11" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </CodeBlockIcon>
);

const DownloadIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 21h14" />
  </CodeBlockIcon>
);

const CheckCodeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CodeBlockIcon className={className}>
    <path d="m5 12 5 5L20 7" />
  </CodeBlockIcon>
);

// ---------------------------------------------------------------------------
// Language alias map
// ---------------------------------------------------------------------------

const LANGUAGE_ALIAS_MAP: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  tsx: 'tsx',
  jsx: 'jsx',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
  md: 'markdown',
  objc: 'objective-c',
  'c++': 'c++',
  'c#': 'c#',
  cs: 'c#',
  kt: 'kotlin',
  dockerfile: 'dockerfile',
  tf: 'hcl',
  proto: 'protobuf',
  graphql: 'graphql',
  gql: 'graphql',
};

const resolveLanguage = (lang: string): LanguageDescription | null => {
  const lower = lang.toLowerCase();
  const canonical = LANGUAGE_ALIAS_MAP[lower] ?? lower;
  const desc = LanguageDescription.matchLanguageName(languages, canonical, true);
  if (desc) return desc;
  if (canonical !== lower) {
    return LanguageDescription.matchLanguageName(languages, lower, true);
  }
  return null;
};

// ---------------------------------------------------------------------------
// Hooks (shared dark-mode store, viewport-lazy observer, streaming highlight)
// ---------------------------------------------------------------------------

const darkModeListeners = new Set<() => void>();
let darkModeObserver: MutationObserver | null = null;

const getDarkModeSnapshot = (): boolean => (
  typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
);

const getServerDarkModeSnapshot = (): boolean => false;

const subscribeDarkMode = (listener: () => void): (() => void) => {
  darkModeListeners.add(listener);
  if (
    !darkModeObserver
    && typeof document !== 'undefined'
    && typeof MutationObserver !== 'undefined'
  ) {
    darkModeObserver = new MutationObserver(() => {
      for (const notify of darkModeListeners) notify();
    });
    darkModeObserver.observe(document.documentElement, { attributeFilter: ['class'] });
  }
  return () => {
    darkModeListeners.delete(listener);
    if (darkModeListeners.size === 0 && darkModeObserver) {
      darkModeObserver.disconnect();
      darkModeObserver = null;
    }
  };
};

function useIsDark(): boolean {
  return useSyncExternalStore(subscribeDarkMode, getDarkModeSnapshot, getServerDarkModeSnapshot);
}

const viewportCallbacks = new WeakMap<Element, () => void>();
let sharedViewportObserver: IntersectionObserver | null = null;

const getSharedViewportObserver = (): IntersectionObserver | null => {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedViewportObserver) {
    sharedViewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = viewportCallbacks.get(entry.target);
          if (callback) {
            viewportCallbacks.delete(entry.target);
            sharedViewportObserver?.unobserve(entry.target);
            callback();
          }
        }
      },
      { rootMargin: '400px 0px 400px 0px' },
    );
  }
  return sharedViewportObserver;
};

function useHasEnteredViewport(
  ref: React.RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const [hasEntered, setHasEntered] = useState(false);

  useEffect(() => {
    if (!enabled || hasEntered) return undefined;
    const element = ref.current;
    if (!element) return undefined;
    const observer = getSharedViewportObserver();
    if (!observer) {
      setHasEntered(true);
      return undefined;
    }
    const onEnter = () => setHasEntered(true);
    viewportCallbacks.set(element, onEnter);
    observer.observe(element);
    return () => {
      viewportCallbacks.delete(element);
      observer.unobserve(element);
    };
  }, [enabled, hasEntered, ref]);

  return hasEntered;
}

const STREAMING_IMMEDIATE_HIGHLIGHT_CHAR_LIMIT = 1024;
const STREAMING_HIGHLIGHT_THROTTLE_MS = 120;

interface HighlightCacheEntry {
  code: string;
  parser: LanguageSupport['language']['parser'];
  spans: HighlightedCodeSpan[];
}

function useStreamingHighlightedSpans(
  code: string,
  langSupport: LanguageSupport | null,
  isStreaming: boolean,
  enabled: boolean,
): HighlightedCodeSpan[] | null {
  const parser = langSupport?.language.parser ?? null;
  const shouldHighlight = enabled && Boolean(parser) && canHighlightCode(code);
  const shouldThrottle = shouldHighlight && isStreaming && code.length > STREAMING_IMMEDIATE_HIGHLIGHT_CHAR_LIMIT;
  const [throttledTick, setThrottledTick] = useState(0);
  const lastComputedRef = useRef<HighlightCacheEntry | null>(null);
  const timerRef = useRef<number | null>(null);
  const latestRef = useRef({ code, parser });
  latestRef.current = { code, parser };

  useEffect(() => {
    if (!shouldThrottle || !parser) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return undefined;
    }
    if (timerRef.current !== null) return undefined;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const current = latestRef.current;
      if (!current.parser || !canHighlightCode(current.code)) return;
      lastComputedRef.current = {
        code: current.code,
        parser: current.parser,
        spans: highlightCodeToSpans(current.code, current.parser),
      };
      setThrottledTick(tick => tick + 1);
    }, STREAMING_HIGHLIGHT_THROTTLE_MS);
    return undefined;
  }, [code, parser, shouldThrottle]);

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  return useMemo(() => {
    void throttledTick;
    if (!shouldHighlight || !parser) {
      lastComputedRef.current = null;
      return null;
    }
    const cached = lastComputedRef.current;
    if (cached && cached.parser === parser && cached.code === code) {
      return cached.spans;
    }
    if (shouldThrottle && cached && cached.parser === parser && code.startsWith(cached.code)) {
      const tail = code.slice(cached.code.length);
      return tail ? [...cached.spans, { text: tail }] : cached.spans;
    }
    const spans = highlightCodeToSpans(code, parser);
    lastComputedRef.current = { code, parser, spans };
    return spans;
  }, [code, parser, shouldHighlight, shouldThrottle, throttledTick]);
}

function useLanguageSupport(languageName: string | null): LanguageSupport | null {
  const [support, setSupport] = useState<LanguageSupport | null>(() => {
    if (!languageName) return null;
    const desc = resolveLanguage(languageName);
    return desc?.support ?? null;
  });

  useEffect(() => {
    if (!languageName) {
      setSupport(null);
      return;
    }
    let cancelled = false;
    const desc = resolveLanguage(languageName);
    if (!desc) {
      setSupport(null);
      return;
    }
    if (desc.support) {
      setSupport(desc.support);
      return;
    }
    desc.load().then((loaded) => {
      if (!cancelled) setSupport(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [languageName]);

  return support;
}

// ---------------------------------------------------------------------------
// Diff parsing
// ---------------------------------------------------------------------------

/**
 * Detect whether the content looks like a valid unified diff and, if so,
 * split it into original vs modified text for the merge view.
 *
 * To avoid false positives (e.g. a markdown list whose items happen to start
 * with `-` or `+`), we require that the content exhibits clear diff structure:
 *   1. Has a `@@` hunk header, OR
 *   2. Contains BOTH `-` (deletion) and `+` (addition) lines, AND
 *      the ratio of diff-marker lines (`-`, `+`, or leading space context)
 *      to total non-empty lines is at least 60%.
 */
function parseDiff(raw: string): { original: string; modified: string } | null {
  const lines = raw.split('\n');

  // ── First pass: probe whether this really looks like a diff ──────────
  let hasHunkHeader = false;
  let deletionCount = 0;
  let additionCount = 0;
  let contextCount = 0;  // lines starting with a single space (diff context)
  let headerCount = 0;   // --- / +++ file headers
  let totalNonEmpty = 0;

  for (const line of lines) {
    if (line.length === 0) continue;
    totalNonEmpty += 1;

    if (line.startsWith('@@')) {
      hasHunkHeader = true;
      headerCount += 1;
    } else if (line.startsWith('---') || line.startsWith('+++')) {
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

  if (!hasHunkHeader && !hasBothSides) {
    // Neither a hunk header nor both -/+ lines → not a diff.
    return null;
  }

  if (!hasHunkHeader) {
    // No @@ header — rely on heuristics to avoid false positives.
    // Require that diff-marker lines dominate the content.
    const markerLines = deletionCount + additionCount + contextCount + headerCount;
    if (totalNonEmpty > 0 && markerLines / totalNonEmpty < 0.6) {
      return null;
    }
  }

  // ── Second pass: split into original / modified ──────────────────────
  const originalLines: string[] = [];
  const modifiedLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('@@')) {
      continue;
    }
    if (line.startsWith('-')) {
      originalLines.push(line.slice(1));
    } else if (line.startsWith('+')) {
      modifiedLines.push(line.slice(1));
    } else {
      const ctx = line.startsWith(' ') ? line.slice(1) : line;
      originalLines.push(ctx);
      modifiedLines.push(ctx);
    }
  }

  return {
    original: originalLines.join('\n'),
    modified: modifiedLines.join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Custom search panel factory
// ---------------------------------------------------------------------------

/**
 * Counts total matches and the 1-based index of the currently selected match.
 * Zero-width matches (from === to) are excluded — they are invisible in the
 * editor and inflate the count for patterns like `a*` or `.*`.
 * Returns { total, current } where current is 0 if no match is selected.
 */
function getMatchInfo(state: EditorState): { total: number; current: number } {
  const query = getSearchQuery(state);
  if (!query.search || !query.valid) return { total: 0, current: 0 };

  try {
    const cursor = query.getCursor(state.doc);
    const matches: { from: number; to: number }[] = [];
    let result = cursor.next();
    while (!result.done) {
      // Skip zero-width matches — they produce huge false counts for patterns
      // like `a*` or `.*` while being invisible in the highlighted editor.
      if (result.value.from !== result.value.to) {
        matches.push({ from: result.value.from, to: result.value.to });
      }
      result = cursor.next();
    }

    const total = matches.length;
    if (total === 0) return { total: 0, current: 0 };

    const sel = state.selection.main;
    let current = 0;
    for (let i = 0; i < matches.length; i++) {
      if (matches[i].from === sel.from && matches[i].to === sel.to) {
        current = i + 1;
        break;
      }
    }
    return { total, current };
  } catch {
    return { total: 0, current: 0 };
  }
}

/**
 * Navigate to the next non-zero-width match after the current selection.
 * Falls back to wrapping around to the start of the document.
 */
function goToNextMatch(view: EditorView): boolean {
  const query = getSearchQuery(view.state);
  if (!query.search || !query.valid) return false;
  try {
    const doc = view.state.doc;
    const from = view.state.selection.main.to;

    const findFrom = (start: number, end: number) => {
      const cursor = query.getCursor(doc, start, end);
      let result = cursor.next();
      while (!result.done) {
        if (result.value.from !== result.value.to) return result.value;
        result = cursor.next();
      }
      return null;
    };

    const match = findFrom(from, doc.length) ?? findFrom(0, from);
    if (!match) return false;

    view.dispatch({
      selection: { anchor: match.from, head: match.to },
      effects: EditorView.scrollIntoView(match.from, { y: 'nearest' }),
      userEvent: 'select.search',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Navigate to the previous non-zero-width match before the current selection.
 */
function goToPrevMatch(view: EditorView): boolean {
  const query = getSearchQuery(view.state);
  if (!query.search || !query.valid) return false;
  try {
    const doc = view.state.doc;
    const to = view.state.selection.main.from;

    const collectMatches = (start: number, end: number) => {
      const matches: { from: number; to: number }[] = [];
      const cursor = query.getCursor(doc, start, end);
      let result = cursor.next();
      while (!result.done) {
        if (result.value.from !== result.value.to) {
          matches.push({ from: result.value.from, to: result.value.to });
        }
        result = cursor.next();
      }
      return matches;
    };

    const before = collectMatches(0, to);
    const match = before.length > 0
      ? before[before.length - 1]
      : (() => { const all = collectMatches(to, doc.length); return all.length > 0 ? all[all.length - 1] : null; })();

    if (!match) return false;

    view.dispatch({
      selection: { anchor: match.from, head: match.to },
      effects: EditorView.scrollIntoView(match.from, { y: 'nearest' }),
      userEvent: 'select.search',
    });
    return true;
  } catch {
    return false;
  }
}

function buildSearchPanel(view: EditorView): Panel {
  const t = (key: string) => i18nService.t(key as any);

  // ── DOM structure ──────────────────────────────────────────────────────────
  const dom = document.createElement('div');
  dom.className = 'cm-search-custom';

  // Search input
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'cm-textfield cm-search-input';
  searchInput.placeholder = t('codeSearchFind');
  searchInput.setAttribute('aria-label', t('codeSearchFind'));
  searchInput.setAttribute('name', 'search');

  // Match count badge: "2 / 10"
  const countBadge = document.createElement('span');
  countBadge.className = 'cm-search-count';
  countBadge.textContent = '';

  // Prev / Next buttons
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'cm-search-nav-btn';
  prevBtn.title = t('codeSearchPrev');
  prevBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'cm-search-nav-btn';
  nextBtn.title = t('codeSearchNext');
  nextBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';

  // Separator
  const sep = document.createElement('span');
  sep.className = 'cm-search-sep';

  // Option checkboxes
  function makeCheckbox(labelKey: string, name: string) {
    const label = document.createElement('label');
    label.className = 'cm-search-opt';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.name = name;
    const span = document.createElement('span');
    span.textContent = t(labelKey);
    label.appendChild(cb);
    label.appendChild(span);
    return { label, cb };
  }
  const { label: caseLabel, cb: caseCb } = makeCheckbox('codeSearchMatchCase', 'case');
  const { label: reLabel, cb: reCb } = makeCheckbox('codeSearchRegexp', 're');

  // Close button
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'cm-search-close-btn';
  closeBtn.title = t('codeSearchClose');
  closeBtn.setAttribute('aria-label', t('codeSearchClose'));
  closeBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  dom.appendChild(searchInput);
  dom.appendChild(prevBtn);
  dom.appendChild(nextBtn);
  dom.appendChild(countBadge);
  dom.appendChild(sep);
  dom.appendChild(caseLabel);
  dom.appendChild(reLabel);
  dom.appendChild(closeBtn);

  // ── Helpers ────────────────────────────────────────────────────────────────
  function currentQuery(): SearchQuery {
    return new SearchQuery({
      search: searchInput.value,
      caseSensitive: caseCb.checked,
      regexp: reCb.checked,
    });
  }

  function commitQuery() {
    const q = currentQuery();
    const prev = getSearchQuery(view.state);
    if (!q.eq(prev)) {
      view.dispatch({ effects: setSearchQuery.of(q) });
    }
  }

  function updateCount(state: EditorState = view.state) {
    if (!searchInput.value) {
      countBadge.textContent = '';
      countBadge.className = 'cm-search-count';
      return;
    }
    // If regexp mode and pattern is invalid, show error indicator
    const q = getSearchQuery(state);
    if (reCb.checked && !q.valid) {
      countBadge.textContent = '!';
      countBadge.className = 'cm-search-count cm-search-count--none';
      return;
    }
    const { total, current } = getMatchInfo(state);
    if (total === 0) {
      countBadge.textContent = t('codeSearchNoMatch');
      countBadge.className = 'cm-search-count cm-search-count--none';
    } else {
      countBadge.textContent = current > 0 ? `${current} / ${total}` : `${total}`;
      countBadge.className = 'cm-search-count';
    }
  }

  // ── Event listeners ────────────────────────────────────────────────────────
  searchInput.addEventListener('input', () => { commitQuery(); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) goToPrevMatch(view);
      else goToNextMatch(view);
    } else if (e.key === 'Escape') {
      closeSearchPanel(view);
    }
  });

  caseCb.addEventListener('change', () => commitQuery());
  reCb.addEventListener('change', () => commitQuery());

  prevBtn.addEventListener('click', () => { goToPrevMatch(view); searchInput.focus(); });
  nextBtn.addEventListener('click', () => { goToNextMatch(view); searchInput.focus(); });
  closeBtn.addEventListener('click', () => closeSearchPanel(view));

  // ── Panel interface ────────────────────────────────────────────────────────
  return {
    dom,
    top: true,
    mount() {
      searchInput.focus();
      // Sync existing query into our inputs (e.g. if panel reopened)
      const q = getSearchQuery(view.state);
      if (q.search) {
        searchInput.value = q.search;
        caseCb.checked = q.caseSensitive;
        reCb.checked = q.regexp;
        updateCount();
      }
    },
    update(update) {
      if (update.selectionSet || update.docChanged ||
          update.transactions.some(tr => tr.effects.length > 0)) {
        updateCount(update.state);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// CodeMirror theme extensions (module-level, stable references)
// ---------------------------------------------------------------------------

/**
 * One Light palette — the light-mode companion of the One Dark palette used in
 * dark mode. Mirrors the tag structure of oneDarkHighlightStyle so both modes
 * colorize exactly the same tokens, and its blue (#4078f2) sits close to the
 * app primary (#3B82F6).
 */
const oneLightHighlightStyle = HighlightStyle.define([
  { tag: t.keyword, color: '#a626a4' },
  { tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: '#e45649' },
  { tag: [t.function(t.variableName), t.labelName], color: '#4078f2' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: '#986801' },
  { tag: [t.definition(t.name), t.separator], color: '#383a42' },
  { tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: '#c18401' },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: '#0184bc' },
  { tag: [t.meta, t.comment], color: '#a0a1a7' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: '#a0a1a7', textDecoration: 'underline' },
  { tag: t.heading, fontWeight: 'bold', color: '#e45649' },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: '#986801' },
  { tag: [t.processingInstruction, t.string, t.inserted], color: '#50a14f' },
  { tag: t.invalid, color: '#ca1243' },
]);

const baseTheme = EditorView.theme({
  '&': {
    fontSize: 'var(--lobster-code-font-size)',
    fontFamily: "'SF Mono', 'Fira Code', Menlo, Monaco, 'Courier New', monospace",
  },
  '.cm-gutters': { border: 'none', userSelect: 'none' },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: '2.5em',
    padding: '0 8px 0 4px',
    fontSize: 'calc(var(--lobster-code-font-size) - 1px)',
  },
  '.cm-content': { padding: '10px 0' },
  '.cm-line': { padding: '0 14px' },
  '.cm-cursor': { display: 'none !important' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflow: 'auto' },
  // Diff colors
  '.cm-deletedChunk': { backgroundColor: 'rgba(255,80,80,0.15)' },
  '.cm-insertedChunk': { backgroundColor: 'rgba(60,180,100,0.15)' },
  '.cm-changedText': { backgroundColor: 'rgba(255,200,0,0.25)' },
  // Custom search panel
  '.cm-search-custom': {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '4px',
    padding: '5px 10px',
    borderBottom: '1px solid var(--lobster-border)',
    background: 'var(--lobster-surface-raised)',
    fontFamily: "'SF Mono', 'Fira Code', Menlo, Monaco, 'Courier New', monospace",
    fontSize: 'var(--lobster-text-xs)',
  },
  '.cm-search-input': {
    flex: '0 0 160px',
    minHeight: '26px',
    padding: '3px 8px',
    borderRadius: '5px',
    border: '1px solid var(--lobster-border)',
    background: 'var(--lobster-surface)',
    color: 'var(--lobster-foreground)',
    fontSize: 'var(--lobster-text-xs)',
    outline: 'none',
  },
  '.cm-search-input:focus': {
    borderColor: 'var(--lobster-primary)',
  },
  '.cm-search-count': {
    flex: '0 0 auto',
    minWidth: '36px',
    fontSize: 'var(--lobster-text-xs)',
    color: 'var(--lobster-text-secondary)',
    textAlign: 'center',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-search-count--none': {
    color: '#e05252',
  },
  '.cm-search-nav-btn': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    padding: '0',
    borderRadius: '5px',
    border: '1px solid var(--lobster-border)',
    background: 'var(--lobster-surface-raised)',
    color: 'var(--lobster-text-secondary)',
    cursor: 'pointer',
    transition: 'background 0.15s, color 0.15s',
  },
  '.cm-search-nav-btn:hover': {
    background: 'var(--lobster-surface-hover)',
    color: 'var(--lobster-foreground)',
  },
  '.cm-search-sep': {
    width: '1px',
    height: '16px',
    background: 'var(--lobster-border)',
    margin: '0 2px',
    flex: '0 0 auto',
  },
  '.cm-search-opt': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    minHeight: '26px',
    padding: '3px 6px',
    borderRadius: '5px',
    border: '1px solid transparent',
    fontSize: 'var(--lobster-text-xs)',
    lineHeight: '1.2',
    color: 'var(--lobster-text-secondary)',
    cursor: 'pointer',
    userSelect: 'none',
    transition: 'background 0.15s, border-color 0.15s, color 0.15s',
    whiteSpace: 'nowrap',
  },
  '.cm-search-opt:hover': {
    background: 'var(--lobster-surface-hover)',
    color: 'var(--lobster-foreground)',
  },
  '.cm-search-opt input[type="checkbox"]': {
    display: 'block',
    flex: '0 0 auto',
    width: '13px',
    height: '13px',
    margin: '0',
    cursor: 'pointer',
    accentColor: 'var(--lobster-primary)',
  },
  '.cm-search-close-btn': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    padding: '0',
    marginLeft: 'auto',
    borderRadius: '5px',
    border: 'none',
    background: 'transparent',
    color: 'var(--lobster-text-secondary)',
    cursor: 'pointer',
    transition: 'background 0.15s, color 0.15s',
  },
  '.cm-search-close-btn:hover': {
    background: 'var(--lobster-surface-hover)',
    color: 'var(--lobster-foreground)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'rgba(255,180,0,0.3)',
    borderRadius: '2px',
  },
  '.cm-searchMatch-selected': { backgroundColor: 'rgba(255,130,0,0.5)' },
  // Indentation markers
  '.cm-indent-markers': {
    '--indent-marker-bg-color': 'rgba(128,128,128,0.15)',
    '--indent-marker-active-bg-color': 'rgba(128,128,128,0.35)',
  },
});

const darkThemeExt = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: '#abb2bf' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--lobster-text-muted)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--lobster-primary) 30%, transparent) !important',
  },
  '.cm-deletedChunk .cm-line, .cm-changedChunk .cm-deletedLine': {
    backgroundColor: 'rgba(255,80,80,0.18)',
  },
  '.cm-insertedChunk .cm-line, .cm-changedChunk .cm-insertedLine': {
    backgroundColor: 'rgba(60,200,100,0.15)',
  },
  '.cm-indent-markers': {
    '--indent-marker-bg-color': 'rgba(255,255,255,0.08)',
    '--indent-marker-active-bg-color': 'rgba(255,255,255,0.22)',
  },
}, { dark: true });

/**
 * Chat snippets sit right under a borderless header row, so the top padding
 * goes. Earlier themes win in CodeMirror, hence the precedence bump over
 * baseTheme.
 */
const compactSnippetTheme = Prec.highest(EditorView.theme({
  '.cm-content': { padding: '2px 0 12px' },
}));

/** Syntax highlighting must follow the theme: One Dark on dark, One Light on light. */
const syntaxHighlightExt = (isDark: boolean): Extension =>
  syntaxHighlighting(isDark ? oneDarkHighlightStyle : oneLightHighlightStyle);

const lightThemeExt = EditorView.theme({
  '&': { backgroundColor: 'transparent', color: '#383a42' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--lobster-text-muted)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--lobster-primary) 16%, transparent) !important',
  },
  '.cm-deletedChunk .cm-line, .cm-changedChunk .cm-deletedLine': {
    backgroundColor: 'rgba(220,40,40,0.12)',
  },
  '.cm-insertedChunk .cm-line, .cm-changedChunk .cm-insertedLine': {
    backgroundColor: 'rgba(30,160,60,0.12)',
  },
  '.cm-indent-markers': {
    '--indent-marker-bg-color': 'rgba(0,0,0,0.08)',
    '--indent-marker-active-bg-color': 'rgba(0,0,0,0.22)',
  },
});

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Limits for mounting the CodeMirror merge diff view inside the fullscreen modal.
const FULLSCREEN_DIFF_LINE_LIMIT = 1000;
const FULLSCREEN_DIFF_CHAR_LIMIT = 100000;

/**
 * Maps language identifiers (as they appear in fenced code blocks) to their
 * canonical file extensions. Covers the most common languages; falls back to
 * the raw language string when no mapping is found.
 */
const LANG_TO_EXT: Record<string, string> = {
  // Web
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  html: 'html',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  // Systems
  python: 'py',
  py: 'py',
  ruby: 'rb',
  rb: 'rb',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  java: 'java',
  kotlin: 'kt',
  kt: 'kt',
  swift: 'swift',
  'c++': 'cpp',
  cpp: 'cpp',
  'c#': 'cs',
  cs: 'cs',
  c: 'c',
  'objective-c': 'm',
  objc: 'm',
  // Scripting / config
  shell: 'sh',
  bash: 'sh',
  sh: 'sh',
  zsh: 'sh',
  powershell: 'ps1',
  ps1: 'ps1',
  lua: 'lua',
  perl: 'pl',
  php: 'php',
  r: 'r',
  matlab: 'm',
  // Data / markup
  json: 'json',
  yaml: 'yaml',
  yml: 'yml',
  toml: 'toml',
  xml: 'xml',
  markdown: 'md',
  md: 'md',
  csv: 'csv',
  // Infrastructure / query
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  dockerfile: 'dockerfile',
  hcl: 'tf',
  tf: 'tf',
  protobuf: 'proto',
  proto: 'proto',
  // Other
  scala: 'scala',
  elixir: 'ex',
  erlang: 'erl',
  haskell: 'hs',
  clojure: 'clj',
  dart: 'dart',
  vue: 'vue',
  svelte: 'svelte',
};

function inferFileExtension(lang: string | null): string {
  if (!lang) return 'txt';
  const lower = lang.toLowerCase();
  return LANG_TO_EXT[lower] ?? lower;
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Fullscreen modal
// ---------------------------------------------------------------------------

interface CodeFullscreenModalProps {
  code: string;
  lang: string | null;
  isDiffBlock?: boolean;
  diffInnerLang?: string | null;
  isDark: boolean;
  onAction?: (actionType: string, params?: Record<string, string | number | boolean>) => void;
  onClose: () => void;
}

const CodeFullscreenModal: React.FC<CodeFullscreenModalProps> = ({
  code,
  lang,
  isDiffBlock = false,
  diffInnerLang = null,
  isDark,
  onAction,
  onClose,
}) => {
  const [wrap, setWrap] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const viewRef = useRef<EditorView | null>(null);
  const copyTimeoutRef = useRef<number | null>(null);
  const syntaxLang = isDiffBlock ? diffInnerLang : lang;
  const langSupport = useLanguageSupport(syntaxLang);
  const diffParsed = useMemo(() => {
    if (
      !isDiffBlock
      || code.length > FULLSCREEN_DIFF_CHAR_LIMIT
      || code.split('\n').length > FULLSCREEN_DIFF_LINE_LIMIT
    ) {
      return null;
    }
    return parseDiff(code);
  }, [code, isDiffBlock]);
  const showDiffView = Boolean(isDiffBlock && diffParsed);

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Prevent body scroll while open
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  const handleCopy = useCallback(async () => {
    const copiedToClipboard = await copyTextToClipboard(code);
    onAction?.('code_copy', {
      result: copiedToClipboard ? 'success' : 'failed',
      source: 'fullscreen',
    });
    if (!copiedToClipboard) return;
    setIsCopied(true);
    if (copyTimeoutRef.current != null) window.clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = window.setTimeout(() => setIsCopied(false), 1500);
  }, [code, onAction]);

  const handleToggleWrap = useCallback(() => {
    setWrap(value => {
      const nextWrap = !value;
      onAction?.(nextWrap ? 'code_wrap_enabled' : 'code_wrap_disabled', {
        source: 'fullscreen',
      });
      return nextWrap;
    });
  }, [onAction]);

  const handleToggleSearch = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    if (searchPanelOpen(view.state)) {
      closeSearchPanel(view);
      onAction?.('code_search_close', { source: 'fullscreen' });
    } else {
      openSearchPanel(view);
      view.focus();
      onAction?.('code_search_open', { source: 'fullscreen' });
    }
  }, [onAction]);

  const handleViewReady = useCallback((view: EditorView | null) => {
    viewRef.current = view;
  }, []);

  const t = (key: string) => i18nService.t(key as any);

  // Keep the portal interactive when it overlaps Electron title-bar drag regions.
  return createPortal(
    <div
      className="non-draggable fixed inset-0 z-[200] flex flex-col"
      style={{ backgroundColor: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Modal container */}
      <div
        className="flex flex-col m-8 rounded-xl overflow-hidden border border-border shadow-2xl"
        style={{ flex: 1, minHeight: 0, backgroundColor: 'var(--lobster-surface)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal header */}
        <div className="bg-surface-raised px-4 py-2 flex items-center justify-between border-b border-border flex-shrink-0">
          <span className="font-mono text-code text-secondary opacity-70">{lang ?? 'code'}</span>
          <div className="flex items-center gap-0.5">
            {!showDiffView && (
              <CodeBlockTooltip content={searchOpen ? t('codeBlockSearchClose') : t('codeBlockSearch')}>
                <HeaderButton
                  onClick={handleToggleSearch}
                  ariaLabel={searchOpen ? t('codeBlockSearchClose') : t('codeBlockSearch')}
                  active={searchOpen}
                >
                  <SearchIcon className="h-[18px] w-[18px]" />
                </HeaderButton>
              </CodeBlockTooltip>
            )}
            <CodeBlockTooltip content={wrap ? t('codeBlockWordWrapOff') : t('codeBlockWordWrap')}>
              <HeaderButton
                onClick={handleToggleWrap}
                ariaLabel={wrap ? t('codeBlockWordWrapOff') : t('codeBlockWordWrap')}
                active={wrap}
              >
                <WrapTextIcon className="h-[18px] w-[18px]" />
              </HeaderButton>
            </CodeBlockTooltip>
            <CodeBlockTooltip content={t('copyToClipboard')}>
              <HeaderButton onClick={handleCopy} ariaLabel={t('copyToClipboard')}>
                {isCopied
                  ? <CheckCodeIcon className="h-[18px] w-[18px] text-green-500" />
                  : <CopyCodeIcon className="h-[18px] w-[18px]" />}
              </HeaderButton>
            </CodeBlockTooltip>
            {/* Divider */}
            <span className="w-px h-4 bg-border mx-1" />
            {/* Close */}
            <CodeBlockTooltip content={t('codeBlockFullscreenExit')}>
              <HeaderButton onClick={onClose} ariaLabel={t('codeBlockFullscreenExit')}>
                <FullscreenExitIcon className="h-[18px] w-[18px]" />
              </HeaderButton>
            </CodeBlockTooltip>
          </div>
        </div>
        {/* Modal body — scrollable editor */}
        <div className="flex-1 overflow-auto">
          {showDiffView && diffParsed ? (
            <DiffView
              original={diffParsed.original}
              modified={diffParsed.modified}
              langSupport={langSupport}
              isDark={isDark}
              wrap={wrap}
            />
          ) : (
            <CodeMirrorEditor
              doc={code}
              isDark={isDark}
              wrap={wrap}
              langSupport={langSupport}
              onViewReady={handleViewReady}
              onSearchOpenChange={setSearchOpen}
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

const CodeBlockTooltip: React.FC<{
  content: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ content, children, className }) => (
  <Tooltip
    content={content}
    className={className}
    position={TooltipPosition.Bottom}
    align={TooltipAlign.End}
    delay={300}
  >
    {children}
  </Tooltip>
);

/** Thin icon button used in the code block header */
const HeaderButton: React.FC<{
  onClick: () => void;
  ariaLabel: string;
  active?: boolean;
  children: React.ReactNode;
}> = ({ onClick, ariaLabel, active, children }) => (
  <button
    type="button"
    onClick={onClick}
    className={[
      'inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors',
      active
        ? 'bg-foreground/[0.06] text-foreground'
        : 'text-secondary hover:bg-foreground/[0.06] hover:text-foreground',
    ].join(' ')}
    aria-label={ariaLabel}
    aria-pressed={active}
  >
    {children}
  </button>
);

// ---------------------------------------------------------------------------
// Unified diff view component
// ---------------------------------------------------------------------------

interface DiffViewProps {
  original: string;
  modified: string;
  langSupport: LanguageSupport | null;
  isDark: boolean;
  wrap: boolean;
}

const DiffView: React.FC<DiffViewProps> = ({ original, modified, langSupport, isDark, wrap }) => {
  const extensions = useMemo(() => {
    const exts: Extension[] = [
      baseTheme,
      compactSnippetTheme,
      isDark ? darkThemeExt : lightThemeExt,
      syntaxHighlightExt(isDark),
      EditorView.editable.of(false),
      unifiedMergeView({
        original,
        highlightChanges: true,
        gutter: true,
        mergeControls: false,
        syntaxHighlightDeletions: true,
        allowInlineDiffs: true,
      }),
    ];
    if (wrap) exts.push(EditorView.lineWrapping);
    if (langSupport) exts.push(langSupport);
    return exts;
  }, [original, isDark, wrap, langSupport]);

  return (
    <CodeMirror
      value={modified}
      extensions={extensions}
      editable={false}
      readOnly={true}
      basicSetup={{
        lineNumbers: true,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        indentOnInput: false,
        bracketMatching: false,
        closeBrackets: false,
        autocompletion: false,
        rectangularSelection: false,
        crosshairCursor: false,
        dropCursor: false,
        allowMultipleSelections: false,
        searchKeymap: false,
        highlightSelectionMatches: false,
      }}
      theme="none"
    />
  );
};

// ---------------------------------------------------------------------------
// useCodeMirrorView — creates and manages a raw EditorView with Compartments
// so dynamic props (theme, wrap, language) can be reconfigured without
// destroying the search panel state.
// ---------------------------------------------------------------------------

export interface CodeMirrorDocChange {
  from: number;
  to?: number;
  insert: string;
}

export const buildCodeMirrorDocChange = (
  previousDoc: string,
  nextDoc: string,
  currentDocLength: number,
): CodeMirrorDocChange | null => {
  if (nextDoc === previousDoc && currentDocLength === nextDoc.length) {
    return null;
  }
  if (currentDocLength === previousDoc.length && nextDoc.startsWith(previousDoc)) {
    return {
      from: previousDoc.length,
      insert: nextDoc.slice(previousDoc.length),
    };
  }
  return {
    from: 0,
    to: currentDocLength,
    insert: nextDoc,
  };
};

interface UseCodeMirrorViewOptions {
  container: HTMLDivElement | null;
  doc: string;
  isDark: boolean;
  wrap: boolean;
  compact: boolean;
  langSupport: LanguageSupport | null;
  onSearchOpenChange: (open: boolean) => void;
}

function useCodeMirrorView({
  container,
  doc,
  isDark,
  wrap,
  compact,
  langSupport,
  onSearchOpenChange,
}: UseCodeMirrorViewOptions): EditorView | null {
  const viewRef = useRef<EditorView | null>(null);
  const prevDocRef = useRef(doc);

  // Stable compartments (created once per CodeBlock instance)
  const themeCompartment = useRef(new Compartment());
  const wrapCompartment = useRef(new Compartment());
  const langCompartment = useRef(new Compartment());

  // Keep a ref to the callback so the updateListener doesn't go stale
  const onSearchOpenChangeRef = useRef(onSearchOpenChange);
  onSearchOpenChangeRef.current = onSearchOpenChange;

  // Expose the current view via a ref for imperative access
  const [, forceUpdate] = useState(0);

  // Create the view once when the container is mounted
  useEffect(() => {
    if (!container) return;

    const initialTheme: Extension = [
      isDark ? darkThemeExt : lightThemeExt,
      syntaxHighlightExt(isDark),
    ];
    const initialWrap = wrap ? EditorView.lineWrapping : [];
    const initialLang: Extension = langSupport ?? [];

    const state = EditorState.create({
      doc,
      extensions: [
        // ── Static extensions (never reconfigured) ──────────────────────
        baseTheme,
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),

        // Chat blocks are plain snippets; line numbers and folding live in
        // the fullscreen reader. Fixed per instance.
        compact ? compactSnippetTheme : [lineNumbers(), foldGutter()],

        // Bracket matching, selection highlight
        bracketMatching(),
        highlightSelectionMatches(),
        drawSelection(),

        // Multi-selection
        rectangularSelection(),
        crosshairCursor(),

        // Indentation guides
        indentationMarkers(),

        // Search — custom panel with match counter
        search({ createPanel: buildSearchPanel }),

        // Keymaps
        keymap.of([
          ...defaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...searchKeymap,
        ]),

        // Listener to sync searchOpen React state with editor panel state
        EditorView.updateListener.of((update) => {
          if (update.transactions.length > 0) {
            onSearchOpenChangeRef.current(searchPanelOpen(update.state));
          }
        }),

        // ── Dynamic compartments (reconfigured on prop changes) ─────────
        themeCompartment.current.of(initialTheme),
        wrapCompartment.current.of(initialWrap),
        langCompartment.current.of(initialLang),
      ],
    });

    const view = new EditorView({ state, parent: container });
    viewRef.current = view;
    prevDocRef.current = doc;
    forceUpdate((n) => n + 1); // tell consumers the view is ready

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container]); // only re-create when the DOM container changes

  // Reconfigure theme compartment when isDark changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartment.current.reconfigure([
        isDark ? darkThemeExt : lightThemeExt,
        syntaxHighlightExt(isDark),
      ]),
    });
  }, [isDark]);

  // Reconfigure wrap compartment when wrap changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartment.current.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap]);

  // Reconfigure language compartment when langSupport changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompartment.current.reconfigure(langSupport ?? []),
    });
  }, [langSupport]);

  // Append streaming deltas incrementally so CodeMirror preserves selections
  // and syntax trees instead of replacing the entire document on every frame.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const change = buildCodeMirrorDocChange(prevDocRef.current, doc, view.state.doc.length);
    if (!change) return;
    prevDocRef.current = doc;
    view.dispatch({ changes: change });
  }, [doc]);

  return viewRef.current;
}

// ---------------------------------------------------------------------------
// CodeMirrorEditor — thin wrapper that mounts the view into a DOM div
// ---------------------------------------------------------------------------

interface CodeMirrorEditorProps {
  doc: string;
  isDark: boolean;
  wrap: boolean;
  compact?: boolean;
  langSupport: LanguageSupport | null;
  onViewReady: (view: EditorView | null) => void;
  onSearchOpenChange: (open: boolean) => void;
}

const CodeMirrorEditor: React.FC<CodeMirrorEditorProps> = ({
  doc,
  isDark,
  wrap,
  compact = false,
  langSupport,
  onViewReady,
  onSearchOpenChange,
}) => {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);

  const view = useCodeMirrorView({
    container,
    doc,
    isDark,
    wrap,
    compact,
    langSupport,
    onSearchOpenChange,
  });

  // Notify parent when view changes
  useEffect(() => {
    onViewReady(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  return (
    <div ref={setContainer} />
  );
};

// ---------------------------------------------------------------------------
// Lightweight static inline renderers (zero CodeMirror instances in chat)
// ---------------------------------------------------------------------------

const renderHighlightedSpans = (
  spans: readonly HighlightedCodeSpan[],
  palette: Record<CodeTokenKind, React.CSSProperties>,
): React.ReactNode => spans.map((span, index) => (
  span.kind
    ? <span key={index} style={palette[span.kind]}>{span.text}</span>
    : span.text
));

const DIFF_LINE_CLASS_NAMES: Record<DiffLineKind, string> = {
  [DiffLineKind.Add]: 'bg-emerald-500/15',
  [DiffLineKind.Del]: 'bg-red-500/15',
  [DiffLineKind.Hunk]: 'bg-primary/[0.06] text-primary/80',
  [DiffLineKind.Meta]: 'text-muted',
  [DiffLineKind.Context]: '',
};

const renderDiffLines = (
  lines: readonly UnifiedDiffLine[],
  langSupport: LanguageSupport | null,
  isDark: boolean,
  canHighlight: boolean,
): React.ReactNode => {
  const parser = canHighlight ? (langSupport?.language.parser ?? null) : null;
  const palette = isDark ? CODE_TOKEN_STYLES_DARK : CODE_TOKEN_STYLES_LIGHT;
  return lines.map((line, index) => {
    const lineClass = DIFF_LINE_CLASS_NAMES[line.kind];
    const shouldHighlightBody = parser !== null
      && (line.kind === DiffLineKind.Add || line.kind === DiffLineKind.Del || line.kind === DiffLineKind.Context)
      && line.body.length > 0;
    const bodyContent = shouldHighlightBody
      ? renderHighlightedSpans(highlightCodeToSpans(line.body, parser), palette)
      : line.body;

    return (
      <span
        key={index}
        className={`block px-3.5 ${lineClass}`}
      >
        {line.marker && (
          <span className={
            line.kind === DiffLineKind.Add
              ? 'text-emerald-600 dark:text-emerald-400'
              : line.kind === DiffLineKind.Del
                ? 'text-red-600 dark:text-red-400'
                : 'text-muted'
          }>
            {line.marker}
          </span>
        )}
        {bodyContent}
        {index < lines.length - 1 ? '\n' : null}
      </span>
    );
  });
};

// ---------------------------------------------------------------------------
// Main CodeBlock component
// ---------------------------------------------------------------------------

interface CodeBlockProps {
  node?: any;
  className?: string;
  children?: React.ReactNode;
  inline?: boolean;
  isStreaming?: boolean;
  [key: string]: any;
}

const extractCodeChildrenText = (children: React.ReactNode): string => (
  Array.isArray(children) ? children.join('') : String(children ?? '')
);

const CodeBlockImpl: React.FC<CodeBlockProps> = ({
  node,
  className,
  children,
  inline,
  isStreaming = false,
  ...props
}) => {
  const normalizedClassName = Array.isArray(className)
    ? className.join(' ')
    : className || '';
  const match = /language-([\w-]+)/.exec(normalizedClassName);
  const hasPosition =
    node?.position?.start?.line != null && node?.position?.end?.line != null;
  const isInline =
    typeof inline === 'boolean'
      ? inline
      : hasPosition
        ? node.position.start.line === node.position.end.line
        : !match;

  const codeText = extractCodeChildrenText(children);
  const trimmedCodeText = codeText.replace(/\n$/, '');

  const rawLang = match ? match[1].toLowerCase() : null;

  // Detect diff blocks: ```diff or ```diff:typescript
  const isDiffBlock = rawLang === 'diff' || rawLang?.startsWith('diff:') === true;
  const diffInnerLang =
    isDiffBlock && rawLang!.includes(':') ? rawLang!.split(':')[1] : null;

  const [isCopied, setIsCopied] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const copyTimeoutRef = useRef<number | null>(null);
  const blockContainerRef = useRef<HTMLDivElement>(null);
  const isDark = useIsDark();

  const shouldLazyHighlight = !isInline && !collapsed;
  const hasEnteredViewport = useHasEnteredViewport(blockContainerRef, shouldLazyHighlight);

  const diffLines = useMemo(() => {
    if (isInline || !isDiffBlock) return null;
    return parseUnifiedDiffLines(trimmedCodeText);
  }, [isDiffBlock, isInline, trimmedCodeText]);

  // Only load the Lezer language grammar once the snippet approaches the viewport.
  const syntaxLangName = isDiffBlock ? diffInnerLang : rawLang;
  const shouldLoadLanguage = shouldLazyHighlight && hasEnteredViewport && Boolean(syntaxLangName) && canHighlightCode(trimmedCodeText);
  const langSupport = useLanguageSupport(shouldLoadLanguage ? syntaxLangName : null);

  const highlightedSpans = useStreamingHighlightedSpans(
    trimmedCodeText,
    langSupport,
    isStreaming,
    shouldLazyHighlight && hasEnteredViewport && !diffLines,
  );

  useEffect(
    () => () => {
      if (copyTimeoutRef.current != null) window.clearTimeout(copyTimeoutRef.current);
    },
    [],
  );

  const reportCodeBlockAction = useCallback((actionType: string, params?: Record<string, string | number | boolean>) => {
    reportConversationBlockAction({
      actionType,
      blockType: 'code',
      params: {
        ...getCodeBlockAnalyticsParams(trimmedCodeText, rawLang, isDiffBlock),
        ...params,
      },
    });
  }, [isDiffBlock, rawLang, trimmedCodeText]);

  const handleCopy = useCallback(async () => {
    const copiedToClipboard = await copyTextToClipboard(trimmedCodeText);
    reportCodeBlockAction('code_copy', {
      result: copiedToClipboard ? 'success' : 'failed',
      source: 'inline',
    });
    if (!copiedToClipboard) return;
    setIsCopied(true);
    if (copyTimeoutRef.current != null) window.clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = window.setTimeout(() => setIsCopied(false), 1500);
  }, [reportCodeBlockAction, trimmedCodeText]);

  const savedTimeoutRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (savedTimeoutRef.current != null) window.clearTimeout(savedTimeoutRef.current);
    },
    [],
  );

  const handleSave = useCallback(() => {
    try {
      const ext = inferFileExtension(rawLang);
      const fileName = `code.${ext}`;
      const blob = new Blob([trimmedCodeText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setIsSaved(true);
      if (savedTimeoutRef.current != null) window.clearTimeout(savedTimeoutRef.current);
      savedTimeoutRef.current = window.setTimeout(() => setIsSaved(false), 1500);
      reportCodeBlockAction('code_download', {
        result: 'success',
      });
    } catch (error) {
      console.error('Failed to save code block: ', error);
      reportCodeBlockAction('code_download', {
        result: 'failed',
      });
    }
  }, [reportCodeBlockAction, trimmedCodeText, rawLang]);

  const handleToggleCollapse = useCallback(() => {
    setCollapsed((value) => {
      const nextCollapsed = !value;
      reportCodeBlockAction(nextCollapsed ? 'code_collapse' : 'code_expand', {
        source: 'inline',
      });
      return nextCollapsed;
    });
  }, [reportCodeBlockAction]);

  const handleToggleWrap = useCallback(() => {
    setWrap(value => {
      const nextWrap = !value;
      reportCodeBlockAction(nextWrap ? 'code_wrap_enabled' : 'code_wrap_disabled', {
        source: 'inline',
      });
      return nextWrap;
    });
  }, [reportCodeBlockAction]);

  const handleOpenFullscreen = useCallback(() => {
    reportCodeBlockAction('code_fullscreen_open');
    setFullscreen(true);
  }, [reportCodeBlockAction]);

  const handleCloseFullscreen = useCallback(() => {
    reportCodeBlockAction('code_fullscreen_close');
    setFullscreen(false);
  }, [reportCodeBlockAction]);

  // -------------------------------------------------------------------------
  // Inline code
  // -------------------------------------------------------------------------
  if (isInline) {
    // Sized relative to the surrounding text: monospace glyphs are wider and
    // taller than the CJK/UI face, so the absolute code font size made inline
    // spans read larger than the body text, in headings and in small print.
    const inlineClassName = [
      'inline rounded-[0.3em] bg-foreground/[0.05] px-[0.3em] py-[0.1em] font-mono text-[0.875em] leading-[1.2] text-foreground/90 break-words [box-decoration-break:clone]',
      normalizedClassName,
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <code className={inlineClassName} {...props}>
        {children}
      </code>
    );
  }

  // -------------------------------------------------------------------------
  // Language code block header
  // -------------------------------------------------------------------------
  const displayLang = !match
    ? 'text'
    : isDiffBlock
    ? diffInnerLang
      ? `diff · ${diffInnerLang}`
      : 'diff'
    : match[1];

  const palette = isDark ? CODE_TOKEN_STYLES_DARK : CODE_TOKEN_STYLES_LIGHT;
  const codeBaseColorStyle = isDark ? { color: '#abb2bf' } : { color: '#383a42' };

  return (
    <div
      ref={blockContainerRef}
      className="group/code relative my-3 overflow-hidden rounded-xl border border-border bg-surface-raised/40"
    >
      {/* Fullscreen modal — CodeMirror 6 mounts strictly on demand here */}
      {fullscreen && (
        <CodeFullscreenModal
          code={trimmedCodeText}
          lang={rawLang}
          isDiffBlock={isDiffBlock}
          diffInnerLang={diffInnerLang}
          isDark={isDark}
          onAction={reportCodeBlockAction}
          onClose={handleCloseFullscreen}
        />
      )}
      {/* Header: language label plus copy; the other tools appear on hover/focus */}
      <div
        className="flex h-9 items-center justify-between gap-2 pl-3.5 pr-1.5 text-xs"
        data-cowork-search-exclude="true"
        data-copy-exclude="true"
      >
        <span className="min-w-0 truncate font-mono text-muted">{displayLang}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <div
            className={`flex items-center gap-0.5 transition-opacity duration-150 ${
              collapsed
                ? 'opacity-100'
                : 'opacity-0 group-hover/code:opacity-100 group-focus-within/code:opacity-100'
            }`}
          >
            {/* Collapse / expand the entire code body */}
            <CodeBlockTooltip content={collapsed ? i18nService.t('codeBlockExpand') : i18nService.t('codeBlockCollapse')}>
              <HeaderButton
                onClick={handleToggleCollapse}
                ariaLabel={collapsed ? i18nService.t('codeBlockExpand') : i18nService.t('codeBlockCollapse')}
              >
                <ChevronIcon className="h-4 w-4" direction={collapsed ? 'down' : 'up'} />
              </HeaderButton>
            </CodeBlockTooltip>
            {/* Word wrap toggle */}
            <CodeBlockTooltip content={wrap ? i18nService.t('codeBlockWordWrapOff') : i18nService.t('codeBlockWordWrap')}>
              <HeaderButton
                onClick={handleToggleWrap}
                ariaLabel={wrap ? i18nService.t('codeBlockWordWrapOff') : i18nService.t('codeBlockWordWrap')}
                active={wrap}
              >
                <WrapTextIcon className="h-4 w-4" />
              </HeaderButton>
            </CodeBlockTooltip>
            {/* Fullscreen expand */}
            <CodeBlockTooltip content={i18nService.t('codeBlockFullscreen')}>
              <HeaderButton onClick={handleOpenFullscreen} ariaLabel={i18nService.t('codeBlockFullscreen')}>
                <FullscreenIcon className="h-4 w-4" />
              </HeaderButton>
            </CodeBlockTooltip>
            {/* Save to file */}
            <CodeBlockTooltip content={i18nService.t('saveToFile')}>
              <HeaderButton onClick={handleSave} ariaLabel={i18nService.t('saveToFile')}>
                {isSaved ? (
                  <CheckCodeIcon className="h-4 w-4 text-green-500" />
                ) : (
                  <DownloadIcon className="h-4 w-4" />
                )}
              </HeaderButton>
            </CodeBlockTooltip>
          </div>
          {/* Copy */}
          <CodeBlockTooltip content={i18nService.t('copyToClipboard')}>
            <HeaderButton onClick={handleCopy} ariaLabel={i18nService.t('copyToClipboard')}>
              {isCopied ? (
                <CheckCodeIcon className="h-4 w-4 text-green-500" />
              ) : (
                <CopyCodeIcon className="h-4 w-4" />
              )}
            </HeaderButton>
          </CodeBlockTooltip>
        </div>
      </div>

      {/* Body - hidden when collapsed */}
      {!collapsed && (
        <div className="m-0 overflow-x-auto text-code">
          <code
            data-code-block="true"
            style={codeBaseColorStyle}
            className={`block pb-3 pt-0.5 font-mono leading-[1.55] ${
              diffLines ? 'px-0' : 'px-3.5'
            } ${
              wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre w-max min-w-full'
            }`}
          >
            {diffLines
              ? renderDiffLines(diffLines, langSupport, isDark, hasEnteredViewport && canHighlightCode(trimmedCodeText))
              : highlightedSpans
                ? renderHighlightedSpans(highlightedSpans, palette)
                : trimmedCodeText}
          </code>
        </div>
      )}
    </div>
  );
};

const areCodeBlockPropsEqual = (
  prev: CodeBlockProps,
  next: CodeBlockProps,
): boolean => (
  prev.inline === next.inline
  && prev.isStreaming === next.isStreaming
  && prev.className === next.className
  && extractCodeChildrenText(prev.children) === extractCodeChildrenText(next.children)
  && (typeof prev.inline === 'boolean' || (
    prev.node?.position?.start?.line === next.node?.position?.start?.line
    && prev.node?.position?.end?.line === next.node?.position?.end?.line
  ))
);

const CodeBlock = memo(CodeBlockImpl, areCodeBlockPropsEqual);
CodeBlock.displayName = 'CodeBlock';

export default CodeBlock;
