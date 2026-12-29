import { TranscriptView } from '@shared/dshEngine/transcriptView';
import { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';

export function workStepDuration(milliseconds: number) {
  const seconds = Math.max(1, Math.floor(milliseconds / 1000));
  const key = seconds >= 3600 ? 'coworkRunHours' : seconds >= 60 ? 'coworkRunMinutes' : 'coworkDurationSecondsOnly';
  return i18nService.t(key)
    .replace('{hours}', String(Math.floor(seconds / 3600)))
    .replace('{minutes}', String(Math.floor(seconds / 60) % 60))
    .replace('{seconds}', String(seconds % 60));
}

// The optimistic turn has no DSH session yet. Keep its status ephemeral so
// handoff, cancellation and history replay never duplicate a process row.
export function WorkStepStatus({
  view, startTimestamp, awaitingRunStart, hasContent, override,
}: {
  view: TranscriptView;
  startTimestamp: number | null;
  awaitingRunStart: boolean;
  hasContent: boolean;
  override?: string | null;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startTimestamp == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startTimestamp]);

  const elapsed = startTimestamp == null ? 0 : Math.max(0, now - startTimestamp);
  const grouped = view === TranscriptView.Compact || view === TranscriptView.Standard;
  const showStep = grouped && !hasContent && !override;
  const preparing = awaitingRunStart && !override;
  const waiting = preparing && elapsed >= 2000;
  const step = i18nService.t(preparing ? 'coworkPreparingRequest' : 'coworkAnalyzingRequest');
  const showTimer = !showStep || !preparing || waiting;
  const status = override ?? (preparing
    ? i18nService.t(waiting ? 'coworkPreparingEngine' : 'coworkPreparingRequest')
    : i18nService.t('coworkDeepDiving'));
  const label = elapsed < 1000 ? status : i18nService.t('coworkRunElapsed')
    .replace('{status}', status).replace('{duration}', workStepDuration(elapsed));

  return (
    <div data-work-step-status={view}>
      {showStep && (
        <div className="flex items-center gap-1.5 py-1.5 text-sm text-secondary">
          <svg aria-hidden="true" className="size-[1em] text-muted" viewBox="0 0 16 16" fill="none" stroke="currentColor">
            <ellipse cx="8" cy="8" rx="7.3" ry="3.5" transform="rotate(45 8 8)" />
            <ellipse cx="8" cy="8" rx="7.3" ry="3.5" transform="rotate(-45 8 8)" />
            <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
          </svg>
          <span className="shimmer-text">{step}</span>
        </div>
      )}
      <div
        role="status"
        aria-label={status}
        className={`flex items-center gap-1.5 py-2.5 text-[13px] text-blue-700 dark:text-blue-400
          ${showTimer ? '' : 'invisible'} ${showStep || hasContent ? 'border-t border-border/60' : ''}`}
      >
        <svg aria-hidden="true" className="size-[1em] shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round">
          <path d="M5 14c0-2 1-4 1-5C3 8 1 6 1 2c3 1 5 0 7 3 2-1 4 1 7 1-1 2-3 3-6 3l-1 5" />
        </svg>
        <span aria-hidden="true" className="tabular-nums">{label}</span>
      </div>
    </div>
  );
}
