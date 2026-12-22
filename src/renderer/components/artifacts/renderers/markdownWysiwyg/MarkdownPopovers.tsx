import {
  ArrowTopRightOnSquareIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  PencilSquareIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import katex from 'katex';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);

export interface PopoverAnchor {
  left: number;
  top: number;
}

export function computePopoverPosition(
  anchorRect: DOMRect,
  scroller: HTMLElement,
  popoverWidth: number,
  popoverHeight = 140,
): PopoverAnchor {
  const scrollerRect = scroller.getBoundingClientRect();
  const padding = 12;
  const rawLeft = anchorRect.left - scrollerRect.left + scroller.scrollLeft;
  const maxLeft = Math.max(padding, scroller.clientWidth - popoverWidth - padding);
  const left = Math.min(maxLeft, Math.max(padding, rawLeft));
  const belowInViewport = anchorRect.bottom - scrollerRect.top + 6;
  const fitsBelow = belowInViewport + popoverHeight <= scroller.clientHeight - padding;
  const top = fitsBelow
    ? belowInViewport + scroller.scrollTop
    : Math.max(padding, anchorRect.top - scrollerRect.top + scroller.scrollTop - popoverHeight - 6);
  return { left, top };
}

// ---------------------------------------------------------------------------
// Link Popover (preview + edit + unlink)
// ---------------------------------------------------------------------------

export interface LinkPopoverProps {
  anchor: PopoverAnchor;
  initialHref: string;
  initialText: string;
  initialEditing: boolean;
  canUnlink: boolean;
  readOnly: boolean;
  onOpen: (href: string) => void;
  onSave: (href: string, text: string) => void;
  onUnlink: () => void;
  onClose: () => void;
}

export const LinkPopover: React.FC<LinkPopoverProps> = ({
  anchor,
  initialHref,
  initialText,
  initialEditing,
  canUnlink,
  readOnly,
  onOpen,
  onSave,
  onUnlink,
  onClose,
}) => {
  const [editing, setEditing] = useState(initialEditing && !readOnly);
  const [href, setHref] = useState(initialHref);
  const [text, setText] = useState(initialText);
  const urlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setHref(initialHref);
    setText(initialText);
    setEditing(initialEditing && !readOnly);
  }, [initialHref, initialText, initialEditing, readOnly]);

  useEffect(() => {
    if (editing) {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    }
  }, [editing]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!href.trim()) return;
    onSave(href.trim(), text.trim());
  };

  return (
    <div
      className="mdw-popover"
      data-md-editor-toolbar="true"
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {!editing ? (
        <div className="mdw-link-preview-row">
          <button
            type="button"
            className="mdw-link-preview-url"
            title={initialHref}
            onClick={() => onOpen(initialHref)}
          >
            <span className="truncate">{initialHref}</span>
            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0" />
          </button>
          {!readOnly && (
            <>
              <button
                type="button"
                className="mdw-popover-icon-btn"
                title={t('edit')}
                aria-label={t('edit')}
                onClick={() => setEditing(true)}
              >
                <PencilSquareIcon className="h-3.5 w-3.5" />
              </button>
              {canUnlink && (
                <button
                  type="button"
                  className="mdw-popover-icon-btn mdw-popover-icon-danger"
                  title={t('markdownLinkUnlink')}
                  aria-label={t('markdownLinkUnlink')}
                  onClick={onUnlink}
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mdw-popover-form">
          <label className="mdw-popover-field">
            <span>{t('markdownLinkTextLabel')}</span>
            <input
              type="text"
              value={text}
              placeholder={t('markdownLinkTextPlaceholder')}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <label className="mdw-popover-field">
            <span>{t('markdownLinkUrlLabel')}</span>
            <input
              ref={urlInputRef}
              type="text"
              value={href}
              placeholder="https://example.com"
              onChange={e => setHref(e.target.value)}
            />
          </label>
          <div className="mdw-popover-actions">
            {canUnlink && (
              <button type="button" className="mdw-btn-ghost mdw-btn-danger" onClick={onUnlink}>
                {t('markdownLinkUnlink')}
              </button>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              <button type="button" className="mdw-btn-ghost" onClick={onClose}>{t('cancel')}</button>
              <button type="submit" className="mdw-btn-primary" disabled={!href.trim()}>{t('confirm')}</button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Math Formula Popover (LaTeX input + live KaTeX preview)
// ---------------------------------------------------------------------------

export interface MathPopoverProps {
  anchor: PopoverAnchor;
  initialLatex: string;
  displayMode: boolean;
  onSave: (latex: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

export const MathPopover: React.FC<MathPopoverProps> = ({
  anchor,
  initialLatex,
  displayMode,
  onSave,
  onDelete,
  onClose,
}) => {
  const [latex, setLatex] = useState(initialLatex);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setLatex(initialLatex);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [initialLatex]);

  const renderedHtml = useMemo(() => {
    const trimmed = latex.trim();
    if (!trimmed) return '';
    try {
      return katex.renderToString(trimmed, { displayMode, throwOnError: false, trust: false });
    } catch {
      return '';
    }
  }, [latex, displayMode]);

  return (
    <div
      className="mdw-popover mdw-popover-wide"
      data-md-editor-toolbar="true"
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey || (!displayMode && !event.shiftKey))) {
          event.preventDefault();
          onSave(latex.trim());
        }
      }}
    >
      <div className="mdw-popover-title">{t('markdownMathEditorTitle')}</div>
      {renderedHtml && (
        <div
          className="mdw-math-live-preview"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      )}
      <textarea
        ref={inputRef}
        className="mdw-popover-textarea"
        rows={displayMode ? 3 : 2}
        value={latex}
        placeholder="E = mc^2"
        onChange={e => setLatex(e.target.value)}
      />
      <div className="mdw-popover-actions">
        <button type="button" className="mdw-btn-ghost mdw-btn-danger" onClick={onDelete}>{t('delete')}</button>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" className="mdw-btn-ghost" onClick={onClose}>{t('cancel')}</button>
          <button type="button" className="mdw-btn-primary" onClick={() => onSave(latex.trim())}>{t('confirm')}</button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Image Popover (edit alt / src / delete)
// ---------------------------------------------------------------------------

export interface ImagePopoverProps {
  anchor: PopoverAnchor;
  initialSrc: string;
  initialAlt: string;
  onSave: (src: string, alt: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

export const ImagePopover: React.FC<ImagePopoverProps> = ({
  anchor,
  initialSrc,
  initialAlt,
  onSave,
  onDelete,
  onClose,
}) => {
  const [src, setSrc] = useState(initialSrc);
  const [alt, setAlt] = useState(initialAlt);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSrc(initialSrc);
    setAlt(initialAlt);
    inputRef.current?.focus();
  }, [initialSrc, initialAlt]);

  return (
    <div
      className="mdw-popover"
      data-md-editor-toolbar="true"
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        className="mdw-popover-form"
        onSubmit={event => {
          event.preventDefault();
          if (!src.trim()) return;
          onSave(src.trim(), alt);
        }}
      >
        <label className="mdw-popover-field">
          <span>{t('markdownImageAltLabel')}</span>
          <input ref={inputRef} type="text" value={alt} onChange={e => setAlt(e.target.value)} />
        </label>
        <label className="mdw-popover-field">
          <span>{t('markdownImageSrcLabel')}</span>
          <input type="text" value={src} onChange={e => setSrc(e.target.value)} />
        </label>
        <div className="mdw-popover-actions">
          <button type="button" className="mdw-btn-ghost mdw-btn-danger" onClick={onDelete}>{t('delete')}</button>
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" className="mdw-btn-ghost" onClick={onClose}>{t('cancel')}</button>
            <button type="submit" className="mdw-btn-primary" disabled={!src.trim()}>{t('confirm')}</button>
          </div>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Raw Block Popover (Frontmatter / HTML Block / Footnote / Link Defs)
// ---------------------------------------------------------------------------

export interface RawBlockPopoverProps {
  anchor: PopoverAnchor;
  title: string;
  initialRaw: string;
  onSave: (raw: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

export const RawBlockPopover: React.FC<RawBlockPopoverProps> = ({
  anchor,
  title,
  initialRaw,
  onSave,
  onDelete,
  onClose,
}) => {
  const [raw, setRaw] = useState(initialRaw);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setRaw(initialRaw);
    textareaRef.current?.focus();
  }, [initialRaw]);

  return (
    <div
      className="mdw-popover mdw-popover-wide"
      data-md-editor-toolbar="true"
      style={{ left: anchor.left, top: anchor.top }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          onSave(raw);
        }
      }}
    >
      <div className="mdw-popover-title">{title}</div>
      <textarea
        ref={textareaRef}
        className="mdw-popover-textarea"
        rows={6}
        value={raw}
        onChange={e => setRaw(e.target.value)}
      />
      <div className="mdw-popover-actions">
        <button type="button" className="mdw-btn-ghost mdw-btn-danger" onClick={onDelete}>{t('delete')}</button>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" className="mdw-btn-ghost" onClick={onClose}>{t('cancel')}</button>
          <button type="button" className="mdw-btn-primary" onClick={() => onSave(raw)}>{t('confirm')}</button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Find & Replace Bar
// ---------------------------------------------------------------------------

export interface SearchBarProps {
  query: string;
  caseSensitive: boolean;
  matchCount: number;
  activeIndex: number;
  readOnly: boolean;
  onQueryChange: (query: string, caseSensitive: boolean) => void;
  onNext: () => void;
  onPrev: () => void;
  onReplace: (replacement: string) => void;
  onReplaceAll: (replacement: string) => void;
  onClose: () => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  query,
  caseSensitive,
  matchCount,
  activeIndex,
  readOnly,
  onQueryChange,
  onNext,
  onPrev,
  onReplace,
  onReplaceAll,
  onClose,
}) => {
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div
      className="mdw-search-bar"
      data-md-editor-toolbar="true"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="mdw-search-row">
        <input
          ref={inputRef}
          type="text"
          className="mdw-search-input"
          value={query}
          placeholder={t('markdownSearchFind')}
          onChange={e => onQueryChange(e.target.value, caseSensitive)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            }
          }}
        />
        <span className="mdw-search-count">
          {query ? (matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : '0/0') : ''}
        </span>
        <button
          type="button"
          className={`mdw-search-chip${caseSensitive ? ' mdw-search-chip-active' : ''}`}
          title={t('markdownSearchMatchCase')}
          onClick={() => onQueryChange(query, !caseSensitive)}
        >
          Aa
        </button>
        <button type="button" className="mdw-popover-icon-btn" title={t('markdownSearchPrevious')} disabled={!matchCount} onClick={onPrev}>
          <ChevronUpIcon className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="mdw-popover-icon-btn" title={t('markdownSearchNext')} disabled={!matchCount} onClick={onNext}>
          <ChevronDownIcon className="h-3.5 w-3.5" />
        </button>
        {!readOnly && (
          <button
            type="button"
            className="mdw-search-chip"
            onClick={() => setShowReplace(prev => !prev)}
          >
            {t('markdownSearchReplaceOne')}
          </button>
        )}
        <button type="button" className="mdw-popover-icon-btn" title={t('markdownSearchClose')} onClick={onClose}>
          <XMarkIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      {showReplace && !readOnly && (
        <div className="mdw-search-row">
          <input
            type="text"
            className="mdw-search-input"
            value={replacement}
            placeholder={t('markdownSearchReplace')}
            onChange={e => setReplacement(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onReplace(replacement);
              }
            }}
          />
          <button type="button" className="mdw-search-chip" disabled={!matchCount} onClick={() => onReplace(replacement)}>
            {t('markdownSearchReplaceOne')}
          </button>
          <button type="button" className="mdw-search-chip" disabled={!matchCount} onClick={() => onReplaceAll(replacement)}>
            {t('markdownSearchReplaceAll')}
          </button>
        </div>
      )}
    </div>
  );
};
