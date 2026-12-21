import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { type AppUpdateInfo } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import {
  formatVersionTransition,
  splitReleaseNotes,
} from './appUpdateStageModel';
import ReleaseNoteText from './ReleaseNoteText';

export const AppUpdateDialogTone = {
  Default: 'default',
  Error: 'error',
} as const;

export type AppUpdateDialogTone = typeof AppUpdateDialogTone[keyof typeof AppUpdateDialogTone];

interface AppUpdateDialogProps {
  titleId: string;
  /** Short status line above the title, e.g. "Update ready". */
  eyebrow: string;
  title: string;
  updateInfo: AppUpdateInfo;
  currentVersion?: string | null;
  showVersionTransition?: boolean;
  tone?: AppUpdateDialogTone;
  ariaBusy?: boolean;
  canDismiss?: boolean;
  onDismiss?: () => void;
  /** Warnings or errors shown between the header and the release notes. */
  callout?: React.ReactNode;
  /** Left side of the footer: status text or download progress. */
  footerStatus?: React.ReactNode;
  /** Right side of the footer: action buttons. */
  footerActions?: React.ReactNode;
}

const SCROLL_EDGE_THRESHOLD_PX = 6;

/**
 * Single-column release-notes dialog shared by the update prompt and the
 * post-restart "what's new" notice. Reading flows top to bottom and ends at a
 * sticky footer holding the status and the primary action.
 */
const AppUpdateDialog: React.FC<AppUpdateDialogProps> = ({
  titleId,
  eyebrow,
  title,
  updateInfo,
  currentVersion,
  showVersionTransition = true,
  tone = AppUpdateDialogTone.Default,
  ariaBusy = false,
  canDismiss = false,
  onDismiss,
  callout,
  footerStatus,
  footerActions,
}) => {
  const { headline, items, totalCount, hasReleaseNotes } = splitReleaseNotes(
    updateInfo.changeLog?.[i18nService.getLanguage()],
  );
  const versionTransition = showVersionTransition
    ? formatVersionTransition(currentVersion, updateInfo.latestVersion)
    : null;
  const countLabel = totalCount === 1
    ? i18nService.t('updateReleaseNotesCountSingle')
    : i18nService.t('updateReleaseNotesCount').replace('{count}', String(totalCount));
  const metaParts: React.ReactNode[] = [];
  if (versionTransition) {
    metaParts.push(
      <span key="version" className="tabular-nums">
        {versionTransition.from && <>{versionTransition.from} → </>}
        <span className="text-foreground">{versionTransition.to}</span>
      </span>,
    );
  }
  if (updateInfo.date) {
    metaParts.push(
      <span key="date" className="tabular-nums">
        {i18nService.t('updateReleasedOn').replace('{date}', updateInfo.date)}
      </span>,
    );
  }
  if (totalCount > 0) {
    metaParts.push(<span key="count" className="tabular-nums">{countLabel}</span>);
  }

  const notesListRef = useRef<HTMLUListElement>(null);
  const [showTopFade, setShowTopFade] = useState(false);
  const [showBottomFade, setShowBottomFade] = useState(false);

  const updateScrollFades = useCallback(() => {
    const list = notesListRef.current;
    if (!list) {
      setShowTopFade(false);
      setShowBottomFade(false);
      return;
    }
    setShowTopFade(list.scrollTop > SCROLL_EDGE_THRESHOLD_PX);
    const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
    setShowBottomFade(remaining > SCROLL_EDGE_THRESHOLD_PX);
  }, []);

  useEffect(() => {
    const list = notesListRef.current;
    updateScrollFades();
    if (!list || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(updateScrollFades);
    observer.observe(list);
    return () => observer.disconnect();
  }, [items.length, updateScrollFades]);

  const isError = tone === AppUpdateDialogTone.Error;

  return (
    <section
      data-app-update-dialog="true"
      data-dialog-tone={tone}
      data-has-notes={hasReleaseNotes ? 'true' : 'false'}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={ariaBusy || undefined}
      className="app-update-dialog relative mx-auto flex w-full flex-col overflow-hidden rounded-[22px] border border-border animate-fade-in-up motion-reduce:animate-none"
    >
      {canDismiss && onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={i18nService.t('close')}
          title={i18nService.t('close')}
          className="absolute right-4 top-4 z-10 inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <XMarkIcon className="h-4 w-4" aria-hidden="true" />
        </button>
      )}

      <header className="app-update-dialog-header shrink-0 px-8 pt-7 pb-5">
        <div className={`flex items-center gap-4 ${canDismiss ? 'pr-8' : ''}`}>
          <img
            src="logo.png"
            alt="LobsterAI"
            width={48}
            height={48}
            className="h-12 w-12 shrink-0 select-none rounded-[14px] shadow-card ring-1 ring-foreground/10 dark:ring-white/15"
            draggable={false}
          />
          <div className="min-w-0">
            <p
              className={`flex items-center gap-1.5 text-xs font-medium ${isError ? 'text-destructive' : 'text-secondary'}`}
            >
              {isError && <ExclamationTriangleIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              <span className="truncate">{eyebrow}</span>
            </p>
            <h2
              id={titleId}
              className="app-update-editorial-title mt-0.5 truncate text-[24px] font-semibold leading-tight tracking-[-0.02em] text-foreground"
            >
              {title}
            </h2>
          </div>
        </div>
        {metaParts.length > 0 && (
          <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            {metaParts.map((part, index) => (
              <React.Fragment key={index}>
                {index > 0 && <span aria-hidden="true">·</span>}
                {part}
              </React.Fragment>
            ))}
          </p>
        )}
      </header>

      {callout && (
        <div className="shrink-0 space-y-2 px-8 pb-3">
          {callout}
        </div>
      )}

      {headline && (
        <div className="shrink-0 px-8 pb-2">
          <div className="app-update-highlight-card rounded-2xl px-5 py-4">
            <span className="app-update-highlight-tag rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-4">
              {i18nService.t('updateReleaseHighlightTag')}
            </span>
            <p className="mt-2 text-[18px] font-semibold leading-snug text-foreground">
              {headline}
            </p>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <p className="shrink-0 px-8 pt-4 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
            {i18nService.t('updateAllChangesLabel')}
          </p>
          <div className="relative flex min-h-0 flex-1 flex-col">
            {showTopFade && (
              <div
                className="app-update-notes-fade-top pointer-events-none absolute inset-x-0 top-0 z-[1] h-6"
                aria-hidden="true"
              />
            )}
            <ul
              ref={notesListRef}
              onScroll={updateScrollFades}
              className="app-update-notes-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto px-8 pb-6"
            >
              {items.map((item, index) => (
                <li
                  key={index}
                  className="flex items-start gap-3 text-[14px] leading-[1.7] text-foreground/80"
                >
                  <span className="mt-[11px] h-1 w-1 shrink-0 rounded-full bg-muted" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    <ReleaseNoteText text={item} />
                  </span>
                </li>
              ))}
            </ul>
            {showBottomFade && (
              <div
                className="app-update-notes-fade pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-10"
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      )}

      {(footerStatus || footerActions) && (
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border px-8 py-4">
          <div className="min-w-0 flex-1">{footerStatus}</div>
          {footerActions && (
            <div className="flex shrink-0 items-center gap-2">{footerActions}</div>
          )}
        </footer>
      )}
    </section>
  );
};

export const AppUpdateDialogStatusTone = {
  Info: 'info',
  Success: 'success',
  Busy: 'busy',
} as const;

export type AppUpdateDialogStatusTone =
  typeof AppUpdateDialogStatusTone[keyof typeof AppUpdateDialogStatusTone];

const STATUS_DOT_CLASS: Record<AppUpdateDialogStatusTone, string> = {
  [AppUpdateDialogStatusTone.Info]: 'bg-primary',
  [AppUpdateDialogStatusTone.Success]: 'bg-emerald-500',
  [AppUpdateDialogStatusTone.Busy]: 'bg-foreground animate-pulse motion-reduce:animate-none',
};

export const AppUpdateDialogStatus: React.FC<{
  tone: AppUpdateDialogStatusTone;
  children: React.ReactNode;
}> = ({ tone, children }) => (
  <span className="flex min-w-0 items-center gap-2 text-xs text-secondary">
    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[tone]}`} aria-hidden="true" />
    <span className="truncate">{children}</span>
  </span>
);

export const APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME =
  'inline-flex h-9 items-center justify-center rounded-xl bg-action px-5 text-[13px] font-medium text-action-foreground transition-all hover:bg-action-hover active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 focus-visible:ring-offset-surface';
export const APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME =
  'inline-flex h-9 items-center justify-center rounded-xl px-4 text-[13px] font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';

export default AppUpdateDialog;
