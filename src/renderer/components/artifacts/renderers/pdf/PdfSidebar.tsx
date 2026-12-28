import {
  PDF_HIGHLIGHT_HEX,
  PdfAnnotationAuthor,
  PdfSidebarTab,
} from '@shared/pdf/constants';
import type {
  PdfAnnotationItem,
  PdfOutlineEntry,
  PdfSearchHit,
} from '@shared/pdf/types';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import type { PdfJsDocumentProxy } from './PdfPageViewport';

interface PdfSidebarProps {
  pdfDoc: PdfJsDocumentProxy | null;
  activeTab: PdfSidebarTab;
  onChangeTab: (tab: PdfSidebarTab) => void;
  pageCount: number;
  currentPage: number;
  estimatedAspectRatio: number;
  outline: readonly PdfOutlineEntry[];
  outlineSource: 'embedded' | 'generated' | null;
  annotations: readonly PdfAnnotationItem[];
  searchQuery: string;
  searchHits: readonly PdfSearchHit[];
  activeSearchHitIndex: number;
  searching: boolean;
  engineAvailable: boolean;
  onJumpToPage: (page: number, rects?: PdfAnnotationItem['rects'], label?: string) => void;
  onSearchQueryChange: (query: string) => void;
  onRunSearch: (query: string) => void;
  onSelectSearchHit: (index: number) => void;
  onUpdateAnnotationNote: (id: string, note: string) => void;
  onDeleteAnnotation: (id: string) => void;
  onExportNotesMarkdown: () => void;
  onEmbedHighlightsToPdf: () => void;
}

const t = (key: string) => i18nService.t(key);
const THUMB_WIDTH = 148;

const PdfThumbnailTile: React.FC<{
  pdfDoc: PdfJsDocumentProxy | null;
  pageNumber: number;
  isActive: boolean;
  estimatedAspectRatio: number;
  onClick: () => void;
}> = React.memo(({ pdfDoc, pageNumber, isActive, estimatedAspectRatio, onClick }) => {
  const containerRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(pageNumber <= 8);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const obs = new IntersectionObserver(
      entries => {
        if (entries.some(e => e.isIntersecting)) setVisible(true);
      },
      { rootMargin: '300px 0px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !pdfDoc || rendered) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;

    const draw = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = THUMB_WIDTH / base.width;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx || cancelled) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const renderTask = page.render({ canvasContext: ctx, viewport });
        task = renderTask;
        await renderTask.promise;
        if (!cancelled) setRendered(true);
      } catch {
        // Ignore cancelled thumbnail renders
      }
    };
    void draw();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pageNumber, pdfDoc, rendered, visible]);

  const estHeight = Math.round(THUMB_WIDTH * estimatedAspectRatio);

  return (
    <button
      ref={containerRef}
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col items-center gap-1.5 rounded-xl px-2 py-2 transition-colors hover:bg-surface-raised/70 focus:outline-none"
    >
      <div
        className={`relative overflow-hidden rounded-[5px] bg-white transition-shadow ${
          isActive
            ? 'dl-accent-ring shadow-md'
            : 'shadow-sm ring-1 ring-black/10 group-hover:ring-black/20 dark:ring-white/10'
        }`}
        style={{ width: THUMB_WIDTH, minHeight: estHeight }}
      >
        <canvas ref={canvasRef} className="block" />
      </div>
      <span
        className={`rounded-full px-2 py-0.5 text-[11px] tabular-nums ${
          isActive
            ? 'dl-btn-primary font-medium'
            : 'text-muted group-hover:text-foreground'
        }`}
      >
        {pageNumber}
      </span>
    </button>
  );
});

PdfThumbnailTile.displayName = 'PdfThumbnailTile';

const OutlineTree: React.FC<{
  entries: readonly PdfOutlineEntry[];
  currentPage: number;
  onJump: (page: number, title: string) => void;
}> = ({ entries, currentPage, onJump }) => (
  <ul className="space-y-0.5">
    {entries.map((entry, idx) => {
      const isCurrent = entry.page === currentPage;
      return (
        <li key={`${entry.title}-${entry.page ?? idx}-${idx}`}>
          <button
            type="button"
            onClick={() => {
              if (entry.page) onJump(entry.page, entry.title);
            }}
            disabled={!entry.page}
            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors disabled:opacity-45 ${
              isCurrent
                ? 'dl-accent-soft-bg font-medium'
                : 'text-foreground hover:bg-surface-raised'
            }`}
            style={{ paddingLeft: `${8 + Math.min(entry.level, 4) * 12}px` }}
            title={entry.title}
          >
            <span className="min-w-0 truncate">{entry.title}</span>
            {entry.page !== null && (
              <span className="shrink-0 text-[11px] tabular-nums opacity-70">{entry.page}</span>
            )}
          </button>
          {entry.children.length > 0 && (
            <OutlineTree entries={entry.children} currentPage={currentPage} onJump={onJump} />
          )}
        </li>
      );
    })}
  </ul>
);

export const PdfSidebar: React.FC<PdfSidebarProps> = ({
  pdfDoc,
  activeTab,
  onChangeTab,
  pageCount,
  currentPage,
  estimatedAspectRatio,
  outline,
  outlineSource,
  annotations,
  searchQuery,
  searchHits,
  activeSearchHitIndex,
  searching,
  engineAvailable,
  onJumpToPage,
  onSearchQueryChange,
  onRunSearch,
  onSelectSearchHit,
  onUpdateAnnotationNote,
  onDeleteAnnotation,
  onExportNotesMarkdown,
  onEmbedHighlightsToPdf,
}) => {
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState('');

  const tabs: { id: PdfSidebarTab; label: string; count?: number }[] = [
    { id: PdfSidebarTab.Thumbnails, label: t('pdfSidebarPages') },
    { id: PdfSidebarTab.Outline, label: t('pdfSidebarOutline') },
    { id: PdfSidebarTab.Notes, label: t('pdfSidebarNotes'), count: annotations.length || undefined },
    { id: PdfSidebarTab.Search, label: t('pdfSidebarSearch'), count: searchHits.length || undefined },
  ];

  return (
    <aside className="flex h-full w-[228px] shrink-0 flex-col border-r border-border/80 bg-surface text-foreground">
      {/* Darkline concentric segmented control */}
      <div className="shrink-0 border-b border-border/70 p-2">
        <div className="flex items-center rounded-full bg-surface-raised p-0.5">
          {tabs.map(tab => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onChangeTab(tab.id)}
                className={`flex-1 truncate rounded-full px-1.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-surface text-foreground shadow-sm'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {tab.label}
                {tab.count ? `·${tab.count}` : ''}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {activeTab === PdfSidebarTab.Thumbnails && (
          <div className="flex flex-col items-center gap-1 pb-6">
            {Array.from({ length: pageCount }, (_, i) => i + 1).map(page => (
              <PdfThumbnailTile
                key={page}
                pdfDoc={pdfDoc}
                pageNumber={page}
                isActive={page === currentPage}
                estimatedAspectRatio={estimatedAspectRatio}
                onClick={() => onJumpToPage(page)}
              />
            ))}
          </div>
        )}

        {activeTab === PdfSidebarTab.Outline && (
          <div>
            {outlineSource === 'generated' && outline.length > 0 && (
              <div className="mb-2 rounded-lg bg-surface-raised/70 px-2.5 py-1.5 text-[11px] text-muted">
                {t('pdfOutlineAutoGenerated')}
              </div>
            )}
            {outline.length > 0 ? (
              <OutlineTree
                entries={outline}
                currentPage={currentPage}
                onJump={(page, title) => onJumpToPage(page, undefined, title)}
              />
            ) : (
              <div className="py-10 text-center text-xs text-muted">
                {t('pdfOutlineEmpty')}
              </div>
            )}
          </div>
        )}

        {activeTab === PdfSidebarTab.Search && (
          <div className="space-y-2">
            <form
              onSubmit={e => {
                e.preventDefault();
                onRunSearch(searchQuery);
              }}
              className="flex gap-1"
            >
              <input
                type="text"
                value={searchQuery}
                onChange={e => onSearchQueryChange(e.target.value)}
                placeholder={t('pdfSearchPlaceholder')}
                className="min-w-0 flex-1 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted focus:border-[var(--dl-accent)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={searching || !searchQuery.trim() || !engineAvailable}
                className="dl-btn-primary shrink-0 rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-40"
              >
                {searching ? '…' : t('pdfSearchGo')}
              </button>
            </form>

            {!engineAvailable && (
              <div className="rounded-lg border border-border bg-surface-raised/60 p-2.5 text-[11px] text-muted">
                {t('pdfEngineRequiredHint')}
              </div>
            )}

            {searchHits.length > 0 ? (
              <div className="space-y-1.5">
                {searchHits.map((hit, idx) => (
                  <button
                    key={`${hit.page}-${idx}`}
                    type="button"
                    onClick={() => onSelectSearchHit(idx)}
                    className={`block w-full rounded-xl border p-2 text-left text-xs transition-colors ${
                      idx === activeSearchHitIndex
                        ? 'border-[var(--dl-accent)] bg-[var(--dl-accent-soft)]'
                        : 'border-border/60 bg-background hover:bg-surface-raised/70'
                    }`}
                  >
                    <div className="mb-0.5 flex items-center justify-between text-[11px] font-medium tabular-nums text-muted">
                      <span>P.{hit.page}</span>
                      <span>#{idx + 1}</span>
                    </div>
                    <div className="line-clamp-3 break-words text-[11px] leading-relaxed text-secondary">
                      {hit.before}
                      <mark className="rounded bg-amber-300/60 px-0.5 text-foreground">{hit.text}</mark>
                      {hit.after}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              searchQuery.trim() && !searching && (
                <div className="py-8 text-center text-xs text-muted">
                  {t('pdfSearchNoHits')}
                </div>
              )
            )}
          </div>
        )}

        {activeTab === PdfSidebarTab.Notes && (
          <div className="space-y-2">
            {annotations.length > 0 && (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={onExportNotesMarkdown}
                  className="flex-1 rounded-full border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-surface-raised"
                >
                  {t('pdfExportNotesMd')}
                </button>
                {engineAvailable && (
                  <button
                    type="button"
                    onClick={onEmbedHighlightsToPdf}
                    className="flex-1 rounded-full border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-surface-raised"
                    title={t('pdfEmbedHighlightsHint')}
                  >
                    {t('pdfEmbedHighlights')}
                  </button>
                )}
              </div>
            )}

            {annotations.length === 0 ? (
              <div className="py-10 text-center text-xs leading-relaxed text-muted">
                {t('pdfNotesEmpty')}
              </div>
            ) : (
              <div className="space-y-2">
                {annotations.map(item => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-border/80 bg-background p-2.5 text-xs shadow-subtle"
                  >
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => onJumpToPage(item.page, item.rects, `P.${item.page}`)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-semibold tabular-nums text-foreground hover:underline"
                      >
                        <span
                          className="inline-block h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: PDF_HIGHLIGHT_HEX[item.color] ?? '#facc15' }}
                        />
                        <span>P.{item.page}</span>
                        {item.author === PdfAnnotationAuthor.Agent && (
                          <span className="dl-accent-soft-bg rounded-full px-1.5 py-0.2 text-[10px] font-medium">
                            AI
                          </span>
                        )}
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(item.id);
                            setEditingNoteDraft(item.note ?? '');
                          }}
                          className="rounded-md px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-raised hover:text-foreground"
                        >
                          {t('pdfNoteEdit')}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteAnnotation(item.id)}
                          className="rounded-md px-1 py-0.5 text-[11px] text-muted hover:bg-red-500/10 hover:text-red-500"
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    {item.quote && (
                      <button
                        type="button"
                        onClick={() => onJumpToPage(item.page, item.rects, `P.${item.page}`)}
                        className="mb-1 block w-full border-l-2 pl-2 text-left text-[11px] italic text-secondary line-clamp-3"
                        style={{ borderColor: PDF_HIGHLIGHT_HEX[item.color] ?? '#facc15' }}
                      >
                        {item.quote}
                      </button>
                    )}

                    {editingNoteId === item.id ? (
                      <div className="mt-1.5 space-y-1.5">
                        <textarea
                          value={editingNoteDraft}
                          onChange={e => setEditingNoteDraft(e.target.value)}
                          rows={2}
                          placeholder={t('pdfNotePlaceholder')}
                          className="w-full rounded-lg border border-border bg-surface p-1.5 text-[11px] text-foreground focus:border-[var(--dl-accent)] focus:outline-none"
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="rounded-full px-2.5 py-0.5 text-[11px] text-muted hover:bg-surface-raised"
                          >
                            {t('cancel')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateAnnotationNote(item.id, editingNoteDraft);
                              setEditingNoteId(null);
                            }}
                            className="dl-btn-primary rounded-full px-2.5 py-0.5 text-[11px]"
                          >
                            {t('save')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      item.note && (
                        <div className="mt-1 whitespace-pre-wrap text-[11px] text-foreground">
                          {item.note}
                        </div>
                      )
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
