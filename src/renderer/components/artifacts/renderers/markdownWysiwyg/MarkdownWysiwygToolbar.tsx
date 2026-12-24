import {
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  Bars3BottomLeftIcon,
  Bars3BottomRightIcon,
  Bars3CenterLeftIcon,
  BoldIcon,
  CodeBracketIcon,
  EllipsisHorizontalIcon,
  ItalicIcon,
  LinkIcon,
  ListBulletIcon,
  MagnifyingGlassIcon,
  NumberedListIcon,
  StrikethroughIcon,
  TableCellsIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { formatShortcutHint } from '@/services/shortcuts';

import { BlockStyle, type FormattingState } from './commands';
import { TableAlign } from './schema';

const t = (key: string) => i18nService.t(key);

const shortcutTitle = (labelKey: string, keys: string) => {
  const isMac = window.electron?.platform === 'darwin';
  const hint = formatShortcutHint(`CommandOrControl+${keys}`, { isMac });
  return `${t(labelKey)} (${hint})`;
};

const keepFocus = (event: React.MouseEvent) => event.preventDefault();

const CheckListIcon: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <rect x="2" y="2.5" width="4" height="4" rx="1" />
    <path d="M3 4.5l.8.8 1.5-1.6" />
    <path d="M8.5 4.5h5.5" />
    <rect x="2" y="9.5" width="4" height="4" rx="1" />
    <path d="M8.5 11.5h5.5" />
  </svg>
);

const BlockquoteIcon: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M3 3.5v9" />
    <path d="M6.5 5h6.5M6.5 8h6.5M6.5 11h4.5" />
  </svg>
);

const CodeBlockIcon: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M6 6.2L4.2 8 6 9.8M10 6.2L11.8 8 10 9.8" />
  </svg>
);

const DividerIcon: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className={className} aria-hidden="true">
    <path d="M2.5 8h11" />
  </svg>
);

const MathIcon: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M12.5 3.5H4.5L8.5 8l-4 4.5h8" />
  </svg>
);

interface ToolbarBtnProps {
  title: string;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

const ToolbarBtn: React.FC<ToolbarBtnProps> = ({ title, active, disabled, danger, onClick, children }) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    aria-pressed={active}
    disabled={disabled}
    onMouseDown={keepFocus}
    onClick={onClick}
    className={`mdw-tb-btn${active ? ' mdw-tb-btn-active' : ''}${danger ? ' mdw-tb-btn-danger' : ''}`}
  >
    {children}
  </button>
);

const ToolbarSep: React.FC = () => <span className="mdw-tb-sep" aria-hidden="true" />;

export interface MarkdownWysiwygToolbarProps {
  formatting: FormattingState;
  readOnly: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSelectBlockStyle: (style: BlockStyle) => void;
  onToggleBold: () => void;
  onToggleItalic: () => void;
  onToggleStrike: () => void;
  onToggleInlineCode: () => void;
  onOpenLink: () => void;
  onToggleBulletList: () => void;
  onToggleOrderedList: () => void;
  onToggleTaskList: () => void;
  onToggleBlockquote: () => void;
  onToggleCodeBlock: () => void;
  onInsertTable: () => void;
  onInsertHorizontalRule: () => void;
  onInsertMathBlock: () => void;
  onToggleSearch: () => void;
  onTableAddRowBefore: () => void;
  onTableAddRowAfter: () => void;
  onTableDeleteRow: () => void;
  onTableAddColumnBefore: () => void;
  onTableAddColumnAfter: () => void;
  onTableDeleteColumn: () => void;
  onTableAlign: (align: TableAlign | null) => void;
  onTableDelete: () => void;
}

const COMPACT_WIDTH_THRESHOLD = 520;
const ULTRA_COMPACT_WIDTH_THRESHOLD = 380;

const MarkdownWysiwygToolbar: React.FC<MarkdownWysiwygToolbarProps> = ({
  formatting,
  readOnly,
  onUndo,
  onRedo,
  onSelectBlockStyle,
  onToggleBold,
  onToggleItalic,
  onToggleStrike,
  onToggleInlineCode,
  onOpenLink,
  onToggleBulletList,
  onToggleOrderedList,
  onToggleTaskList,
  onToggleBlockquote,
  onToggleCodeBlock,
  onInsertTable,
  onInsertHorizontalRule,
  onInsertMathBlock,
  onToggleSearch,
  onTableAddRowBefore,
  onTableAddRowAfter,
  onTableDeleteRow,
  onTableAddColumnBefore,
  onTableAddColumnAfter,
  onTableDeleteColumn,
  onTableAlign,
  onTableDelete,
}) => {
  const barRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState(640);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    const el = barRef.current;
    if (!el) return undefined;
    setBarWidth(el.clientWidth);
    const observer = new ResizeObserver(entries => {
      const next = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
      setBarWidth(prev => (prev === next ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!moreOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (moreRef.current && event.target instanceof Node && !moreRef.current.contains(event.target)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [moreOpen]);

  const isCompact = barWidth < COMPACT_WIDTH_THRESHOLD;
  const isUltraCompact = barWidth < ULTRA_COMPACT_WIDTH_THRESHOLD;
  const inCodeBlock = formatting.blockStyle === BlockStyle.CodeBlock;
  const inlineDisabled = readOnly || inCodeBlock;

  const toggleAlign = (target: TableAlign) => {
    onTableAlign(formatting.tableAlign === target ? null : target);
  };

  return (
    <div ref={barRef} className="mdw-toolbar-shell" data-md-editor-toolbar="true">
      <div className="mdw-toolbar" role="toolbar" aria-label={t('markdownToolbarLabel')}>
        <div className="mdw-toolbar-group">
          {!isUltraCompact && (
            <>
              <ToolbarBtn title={shortcutTitle('officeUndo', 'Z')} disabled={readOnly || !formatting.canUndo} onClick={onUndo}>
                <ArrowUturnLeftIcon className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn title={shortcutTitle('officeRedo', 'Shift+Z')} disabled={readOnly || !formatting.canRedo} onClick={onRedo}>
                <ArrowUturnRightIcon className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarSep />
            </>
          )}

          <select
            className="mdw-tb-select"
            aria-label={t('markdownToolbarBlockStyle')}
            title={t('markdownToolbarBlockStyle')}
            value={formatting.blockStyle}
            disabled={readOnly || formatting.inTable}
            onChange={event => onSelectBlockStyle(event.target.value as BlockStyle)}
          >
            <option value={BlockStyle.Paragraph}>{t('markdownStyleParagraph')}</option>
            <option value={BlockStyle.Heading1}>{t('markdownStyleH1')}</option>
            <option value={BlockStyle.Heading2}>{t('markdownStyleH2')}</option>
            <option value={BlockStyle.Heading3}>{t('markdownStyleH3')}</option>
            <option value={BlockStyle.Heading4}>{t('markdownStyleH4')}</option>
            <option value={BlockStyle.Heading5}>{t('markdownStyleH5')}</option>
            <option value={BlockStyle.Heading6}>{t('markdownStyleH6')}</option>
            <option value={BlockStyle.CodeBlock}>{t('markdownStyleCodeBlock')}</option>
          </select>

          <ToolbarSep />

          <ToolbarBtn title={shortcutTitle('officeBold', 'B')} active={formatting.bold} disabled={inlineDisabled} onClick={onToggleBold}>
            <BoldIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={shortcutTitle('officeItalic', 'I')} active={formatting.italic} disabled={inlineDisabled} onClick={onToggleItalic}>
            <ItalicIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={shortcutTitle('markdownToolbarStrike', 'Shift+X')} active={formatting.strike} disabled={inlineDisabled} onClick={onToggleStrike}>
            <StrikethroughIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={shortcutTitle('markdownToolbarInlineCode', 'E')} active={formatting.code} disabled={inlineDisabled} onClick={onToggleInlineCode}>
            <CodeBracketIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={shortcutTitle('markdownToolbarLink', 'K')} active={Boolean(formatting.link)} disabled={inlineDisabled} onClick={onOpenLink}>
            <LinkIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>

          {!isCompact && (
            <>
              <ToolbarSep />
              <ToolbarBtn title={t('wordBullet')} active={formatting.bulletList} disabled={readOnly || formatting.inTable} onClick={onToggleBulletList}>
                <ListBulletIcon className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn title={t('wordNumbered')} active={formatting.orderedList} disabled={readOnly || formatting.inTable} onClick={onToggleOrderedList}>
                <NumberedListIcon className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn title={t('markdownToolbarTaskList')} active={formatting.taskList} disabled={readOnly || formatting.inTable} onClick={onToggleTaskList}>
                <CheckListIcon />
              </ToolbarBtn>
              <ToolbarSep />
              <ToolbarBtn title={t('markdownToolbarQuote')} active={formatting.blockquote} disabled={readOnly || formatting.inTable} onClick={onToggleBlockquote}>
                <BlockquoteIcon />
              </ToolbarBtn>
              <ToolbarBtn title={t('markdownStyleCodeBlock')} active={inCodeBlock} disabled={readOnly || formatting.inTable} onClick={onToggleCodeBlock}>
                <CodeBlockIcon />
              </ToolbarBtn>
              <ToolbarBtn title={t('markdownToolbarInsertTable')} disabled={readOnly || formatting.inTable} onClick={onInsertTable}>
                <TableCellsIcon className="h-3.5 w-3.5" />
              </ToolbarBtn>
              <ToolbarBtn title={t('markdownToolbarDivider')} disabled={readOnly || formatting.inTable} onClick={onInsertHorizontalRule}>
                <DividerIcon />
              </ToolbarBtn>
              <ToolbarBtn title={t('markdownToolbarMathBlock')} disabled={readOnly || formatting.inTable} onClick={onInsertMathBlock}>
                <MathIcon />
              </ToolbarBtn>
            </>
          )}

          {isCompact && (
            <div ref={moreRef} className="relative">
              <ToolbarBtn
                title={t('artifactActionsMenu')}
                active={moreOpen}
                onClick={() => setMoreOpen(prev => !prev)}
              >
                <EllipsisHorizontalIcon className="h-4 w-4" />
              </ToolbarBtn>
              {moreOpen && (
                <div className="mdw-more-menu" role="menu">
                  {isUltraCompact && (
                    <>
                      <button type="button" className="mdw-more-item" disabled={readOnly || !formatting.canUndo} onMouseDown={keepFocus} onClick={() => { onUndo(); setMoreOpen(false); }}>
                        <ArrowUturnLeftIcon className="h-3.5 w-3.5" />
                        <span>{t('officeUndo')}</span>
                      </button>
                      <button type="button" className="mdw-more-item" disabled={readOnly || !formatting.canRedo} onMouseDown={keepFocus} onClick={() => { onRedo(); setMoreOpen(false); }}>
                        <ArrowUturnRightIcon className="h-3.5 w-3.5" />
                        <span>{t('officeRedo')}</span>
                      </button>
                      <div className="mdw-more-divider" />
                    </>
                  )}
                  <button type="button" className={`mdw-more-item${formatting.bulletList ? ' mdw-more-item-active' : ''}`} disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onToggleBulletList(); setMoreOpen(false); }}>
                    <ListBulletIcon className="h-3.5 w-3.5" />
                    <span>{t('wordBullet')}</span>
                  </button>
                  <button type="button" className={`mdw-more-item${formatting.orderedList ? ' mdw-more-item-active' : ''}`} disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onToggleOrderedList(); setMoreOpen(false); }}>
                    <NumberedListIcon className="h-3.5 w-3.5" />
                    <span>{t('wordNumbered')}</span>
                  </button>
                  <button type="button" className={`mdw-more-item${formatting.taskList ? ' mdw-more-item-active' : ''}`} disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onToggleTaskList(); setMoreOpen(false); }}>
                    <CheckListIcon />
                    <span>{t('markdownToolbarTaskList')}</span>
                  </button>
                  <div className="mdw-more-divider" />
                  <button type="button" className={`mdw-more-item${formatting.blockquote ? ' mdw-more-item-active' : ''}`} disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onToggleBlockquote(); setMoreOpen(false); }}>
                    <BlockquoteIcon />
                    <span>{t('markdownToolbarQuote')}</span>
                  </button>
                  <button type="button" className={`mdw-more-item${inCodeBlock ? ' mdw-more-item-active' : ''}`} disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onToggleCodeBlock(); setMoreOpen(false); }}>
                    <CodeBlockIcon />
                    <span>{t('markdownStyleCodeBlock')}</span>
                  </button>
                  <button type="button" className="mdw-more-item" disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onInsertTable(); setMoreOpen(false); }}>
                    <TableCellsIcon className="h-3.5 w-3.5" />
                    <span>{t('markdownToolbarInsertTable')}</span>
                  </button>
                  <button type="button" className="mdw-more-item" disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onInsertHorizontalRule(); setMoreOpen(false); }}>
                    <DividerIcon />
                    <span>{t('markdownToolbarDivider')}</span>
                  </button>
                  <button type="button" className="mdw-more-item" disabled={readOnly || formatting.inTable} onMouseDown={keepFocus} onClick={() => { onInsertMathBlock(); setMoreOpen(false); }}>
                    <MathIcon />
                    <span>{t('markdownToolbarMathBlock')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mdw-toolbar-right">
          <ToolbarBtn title={shortcutTitle('markdownSearchFind', 'F')} onClick={onToggleSearch}>
            <MagnifyingGlassIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
        </div>
      </div>

      {formatting.inTable && !readOnly && (
        <div className="mdw-table-bar" role="toolbar" aria-label={t('markdownTableControls')}>
          <span className="mdw-table-bar-label">{t('markdownTableLabel')}</span>
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableAddRowBefore}>
            {t('markdownTableAddRowAbove')}
          </button>
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableAddRowAfter}>
            {t('markdownTableAddRowBelow')}
          </button>
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableDeleteRow}>
            {t('markdownTableDeleteRow')}
          </button>
          <ToolbarSep />
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableAddColumnBefore}>
            {t('markdownTableAddColLeft')}
          </button>
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableAddColumnAfter}>
            {t('markdownTableAddColRight')}
          </button>
          <button type="button" className="mdw-table-pill" onMouseDown={keepFocus} onClick={onTableDeleteColumn}>
            {t('markdownTableDeleteCol')}
          </button>
          <ToolbarSep />
          <ToolbarBtn title={t('officeAlignLeft')} active={formatting.tableAlign === TableAlign.Left} onClick={() => toggleAlign(TableAlign.Left)}>
            <Bars3BottomLeftIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={t('officeAlignCenter')} active={formatting.tableAlign === TableAlign.Center} onClick={() => toggleAlign(TableAlign.Center)}>
            <Bars3CenterLeftIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarBtn title={t('officeAlignRight')} active={formatting.tableAlign === TableAlign.Right} onClick={() => toggleAlign(TableAlign.Right)}>
            <Bars3BottomRightIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          <ToolbarSep />
          <ToolbarBtn title={t('markdownTableDelete')} danger onClick={onTableDelete}>
            <TrashIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
        </div>
      )}
    </div>
  );
};

export default MarkdownWysiwygToolbar;
