import React, { useCallback, useEffect, useRef, useState } from 'react';

import { type AppUpdateRuntimeState, AppUpdateStatus } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import ReleaseNoteText from './ReleaseNoteText';

interface AppUpdateBlockingPanelProps {
  updateState: AppUpdateRuntimeState;
}

const SCROLL_BOTTOM_THRESHOLD_PX = 6;

const logBlockingPanelStatus = (status: string, version: string): void => {
  const message = `blocking panel rendered status=${status} version=${version}`;
  console.debug(`[AppUpdatePanel] ${message}`);
  try {
    window.electron?.log?.fromRenderer?.('debug', 'AppUpdatePanel', message);
  } catch {
    // Best-effort diagnostic only.
  }
};

/**
 * Full-screen panel shown from the moment the user confirms an install until
 * the app quits for the installer.
 */
const AppUpdateBlockingPanel: React.FC<AppUpdateBlockingPanelProps> = ({ updateState }) => {
  const updateInfo = updateState.info;
  const isInstalling = updateState.status === AppUpdateStatus.Installing;
  const title = isInstalling
    ? i18nService.t('updateInstallingTitle')
    : i18nService.t('updateReadyCardTitle');
  const hint = i18nService.t('updateInstallingHint');
  const currentLog = updateInfo?.changeLog?.[i18nService.getLanguage()];
  const releaseNotes = (currentLog?.content ?? []).filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0,
  );
  const customNotesTitle = currentLog?.title?.trim() ?? '';
  const hasReleaseNotesSection = updateInfo != null
    && (customNotesTitle.length > 0 || releaseNotes.length > 0);
  const notesLabel = customNotesTitle || i18nService.t('updateReleaseNotesLabel');
  const notesCountLabel = releaseNotes.length === 1
    ? i18nService.t('updateReleaseNotesCountSingle')
    : i18nService.t('updateReleaseNotesCount').replace('{count}', String(releaseNotes.length));
  const version = updateInfo?.latestVersion ?? 'unknown';

  const notesListRef = useRef<HTMLUListElement>(null);
  const [showBottomFade, setShowBottomFade] = useState(false);

  const updateScrollFade = useCallback(() => {
    const list = notesListRef.current;
    if (!list) {
      setShowBottomFade(false);
      return;
    }
    const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
    setShowBottomFade(remaining > SCROLL_BOTTOM_THRESHOLD_PX);
  }, []);

  useEffect(() => {
    logBlockingPanelStatus(updateState.status, version);
  }, [updateState.status, version]);

  useEffect(() => {
    const list = notesListRef.current;
    updateScrollFade();
    if (!list || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(updateScrollFade);
    observer.observe(list);
    return () => observer.disconnect();
  }, [releaseNotes.length, updateScrollFade]);

  return (
    <section
      className="mx-auto flex max-h-full w-full max-w-[480px] animate-fade-in-up motion-reduce:animate-none flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-elevated"
      aria-label={updateInfo ? `${title} v${updateInfo.latestVersion}` : title}
      aria-busy="true"
      aria-modal="true"
      role="dialog"
    >
      {/* Upper status section */}
      <div className={`shrink-0 px-6 pt-6 ${hasReleaseNotesSection ? 'pb-5' : 'pb-6'}`}>
        <div className="flex items-start gap-3.5">
          <img
            src="logo.png"
            alt="LobsterAI"
            width={44}
            height={44}
            className="mt-0.5 h-11 w-11 shrink-0 select-none rounded-[12px] shadow-subtle ring-1 ring-border"
            draggable={false}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2.5">
              <h2 className="min-w-0 truncate text-[17px] font-semibold leading-6 tracking-[-0.01em] text-foreground">
                {title}
              </h2>
              {updateInfo && (
                <span className="shrink-0 rounded-md border border-border bg-surface-raised px-2 py-0.5 text-xs font-medium tabular-nums text-secondary">
                  v{updateInfo.latestVersion}
                </span>
              )}
            </div>
            <p className="mt-1 text-[13px] leading-[1.55] text-secondary">{hint}</p>
          </div>
        </div>

        {/* Monochrome indeterminate progress: the installer takes over from here */}
        <div className="mt-5">
          <div
            className="app-update-progress"
            role="progressbar"
            aria-label={title}
          />
          <div className="mt-2.5 flex items-center justify-between gap-3 text-xs text-muted">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <svg
                className="h-3.5 w-3.5 shrink-0 animate-spin text-secondary motion-reduce:animate-none"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3.5" />
                <path className="opacity-85" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="truncate">{i18nService.t('updateInstallingShort')}</span>
            </span>
            {updateInfo?.date && (
              <span className="shrink-0 tabular-nums">{updateInfo.date}</span>
            )}
          </div>
        </div>
      </div>

      {/* Split lower release-notes section */}
      {hasReleaseNotesSection && (
        <div className="app-update-notes-surface flex min-h-0 flex-1 flex-col border-t border-border px-6 py-4">
          <div className="flex shrink-0 items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {notesLabel}
            </span>
            {releaseNotes.length > 0 && (
              <span className="shrink-0 text-xs tabular-nums text-muted">
                {notesCountLabel}
              </span>
            )}
          </div>
          {releaseNotes.length > 0 && (
            <div className="relative mt-2.5 flex min-h-0 flex-1 flex-col">
              <ul
                ref={notesListRef}
                onScroll={updateScrollFade}
                className="min-h-0 max-h-[min(280px,40vh)] space-y-2 overflow-y-auto pr-1.5 pb-3"
              >
                {releaseNotes.map((item, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-2.5 text-[13px] leading-[1.65] text-foreground/80"
                  >
                    <span
                      className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-muted"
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
                  className="app-update-notes-fade pointer-events-none absolute inset-x-0 bottom-0 h-8"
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

export default AppUpdateBlockingPanel;
