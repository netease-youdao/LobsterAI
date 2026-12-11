import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { type AppUpdateInfo } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import {
  formatVersionTransition,
  splitReleaseNotes,
} from './appUpdateStageModel';
import ReleaseNoteText from './ReleaseNoteText';

export const AppUpdateStageTone = {
  Default: 'default',
  Installing: 'installing',
  Error: 'error',
} as const;

export type AppUpdateStageTone = typeof AppUpdateStageTone[keyof typeof AppUpdateStageTone];

interface AppUpdateStageCardProps {
  titleId?: string;
  title: string;
  subtitle?: string | null;
  ariaLabel?: string;
  ariaBusy?: boolean;
  currentVersion?: string | null;
  updateInfo: AppUpdateInfo | null;
  tone?: AppUpdateStageTone;
  canDismiss?: boolean;
  onDismiss?: () => void;
  callout?: React.ReactNode;
  footer?: React.ReactNode;
  animateEntrance?: boolean;
}

const SCROLL_EDGE_THRESHOLD_PX = 6;

/**
 * Shared wide split-stage card for both the release-notes dialog and the
 * post-confirm install screen. Keeping both views on the same shell prevents
 * layout jumps when transitioning from ready confirmation into installation.
 */
const AppUpdateStageCard: React.FC<AppUpdateStageCardProps> = ({
  titleId,
  title,
  subtitle,
  ariaLabel,
  ariaBusy = false,
  currentVersion,
  updateInfo,
  tone = AppUpdateStageTone.Default,
  canDismiss = false,
  onDismiss,
  callout,
  footer,
  animateEntrance = true,
}) => {
  const lang = i18nService.getLanguage();
  const currentLog = updateInfo?.changeLog?.[lang];
  const {
    headline,
    items: releaseNotes,
    totalCount,
    hasReleaseNotes,
  } = splitReleaseNotes(currentLog);
  const versionTransition = formatVersionTransition(
    currentVersion,
    updateInfo?.latestVersion,
  );
  const notesCountLabel = totalCount === 1
    ? i18nService.t('updateReleaseNotesCountSingle')
    : i18nService.t('updateReleaseNotesCount').replace('{count}', String(totalCount));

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
  }, [releaseNotes.length, updateScrollFades]);

  const isInstalling = tone === AppUpdateStageTone.Installing;
  const isError = tone === AppUpdateStageTone.Error;
  const hasSplitLayout = updateInfo != null && hasReleaseNotes;

  return (
    <section
      data-app-update-stage="true"
      data-stage-tone={tone}
      role="dialog"
      aria-modal="true"
      aria-busy={ariaBusy || undefined}
      aria-labelledby={titleId}
      aria-label={titleId ? undefined : ariaLabel}
      className={[
        'app-update-stage-card relative mx-auto flex max-h-[min(520px,82vh)] w-full flex-col overflow-hidden rounded-[22px] border border-border bg-surface',
        hasSplitLayout ? 'max-w-[752px] md:min-h-[430px] md:flex-row' : 'max-w-[440px]',
        animateEntrance ? 'animate-fade-in-up motion-reduce:animate-none' : '',
      ].filter(Boolean).join(' ')}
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

      {/* Left brand & status column */}
      <div
        className={[
          'app-update-brand-ambient relative flex flex-col justify-between p-6 md:p-7',
          hasSplitLayout ? 'shrink-0 md:w-[278px]' : 'w-full',
        ].join(' ')}
      >
        <div className={canDismiss && !hasSplitLayout ? 'pr-8' : undefined}>
          <div className="relative inline-block">
            {isInstalling && (
              <div
                className="app-update-logo-aura motion-reduce:animate-none pointer-events-none absolute -inset-2 rounded-[20px]"
                aria-hidden="true"
              />
            )}
            <img
              src="logo.png"
              alt="LobsterAI"
              width={52}
              height={52}
              className="relative h-[52px] w-[52px] select-none rounded-[15px] shadow-card ring-1 ring-foreground/10 dark:ring-white/15"
              draggable={false}
            />
          </div>

          <div className="mt-5 flex items-start gap-2">
            {isError && (
              <ExclamationTriangleIcon
                className="mt-1 h-5 w-5 shrink-0 text-destructive"
                aria-hidden="true"
              />
            )}
            <h2
              id={titleId}
              className="app-update-editorial-title min-w-0 text-[22px] font-semibold leading-[1.28] tracking-[-0.02em] text-foreground"
            >
              {title}
            </h2>
          </div>

          {versionTransition && (
            <div className="mt-3 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-foreground/[0.045] px-2.5 py-1 text-xs font-medium tabular-nums text-secondary">
              {versionTransition.from && (
                <>
                  <span className="truncate opacity-75">{versionTransition.from}</span>
                  <span className="shrink-0 opacity-45" aria-hidden="true">→</span>
                </>
              )}
              <span className="truncate text-foreground">{versionTransition.to}</span>
            </div>
          )}

          {subtitle && (
            <p className="mt-3 text-[13px] leading-[1.6] text-secondary">
              {subtitle}
            </p>
          )}

          {callout && (
            <div className="mt-3.5 space-y-2">
              {callout}
            </div>
          )}
        </div>

        {footer && (
          <div className="mt-6 md:mt-auto md:pt-5">
            {footer}
          </div>
        )}
      </div>

      {/* Right editorial release-notes column */}
      {hasSplitLayout && (
        <div className="app-update-notes-surface relative flex min-h-0 min-w-0 flex-1 flex-col border-t border-border md:border-l md:border-t-0">
          <div
            className={[
              'flex shrink-0 items-center justify-between gap-3 px-6 pt-5 pb-3 md:px-7 md:pt-6',
              canDismiss ? 'pr-14 md:pr-14' : '',
            ].filter(Boolean).join(' ')}
          >
            <div className="flex min-w-0 items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
              <span className="truncate">{i18nService.t('updateWhatsNewEyebrow')}</span>
              {updateInfo.date && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0 tabular-nums">{updateInfo.date}</span>
                </>
              )}
            </div>
            {totalCount > 0 && (
              <span className="shrink-0 rounded-full border border-border bg-foreground/[0.04] px-2 py-0.5 text-[11px] tabular-nums text-secondary">
                {notesCountLabel}
              </span>
            )}
          </div>

          {headline && (
            <div className="shrink-0 px-6 pb-3 md:px-7">
              <div className="app-update-highlight-card rounded-xl px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="app-update-highlight-tag shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-4">
                    {i18nService.t('updateReleaseHighlightTag')}
                  </span>
                  <p className="min-w-0 text-[14.5px] font-semibold leading-snug text-foreground">
                    {headline}
                  </p>
                </div>
              </div>
            </div>
          )}

          {releaseNotes.length > 0 && (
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
                className="app-update-notes-scroll min-h-0 max-h-[240px] flex-1 space-y-2.5 overflow-y-auto px-6 pt-1 pb-7 md:max-h-none md:px-7"
              >
                {releaseNotes.map((item, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-2.5 text-[13px] leading-[1.68] text-foreground/80"
                  >
                    <span
                      className="mt-[10px] h-1 w-1 shrink-0 rounded-full bg-muted"
                      aria-hidden="true"
                    />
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
          )}
        </div>
      )}
    </section>
  );
};

export default AppUpdateStageCard;
