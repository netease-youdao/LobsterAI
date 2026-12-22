import React from 'react';

import { i18nService } from '../../services/i18n';
import ExclamationTriangleIcon from '../icons/ExclamationTriangleIcon';
import type { SessionRecoveryNoticeKey } from './sessionRecoveryPresentation';

interface SessionRecoveryNoticeProps {
  noticeKey: SessionRecoveryNoticeKey;
  onCheck?: () => Promise<void>;
  onContinueLegacy?: () => void;
  onCreateFromHistory?: () => void;
  busy?: boolean;
  highlighted?: boolean;
}

const SessionRecoveryNotice: React.FC<SessionRecoveryNoticeProps> = ({
  noticeKey,
  onCheck,
  onContinueLegacy,
  onCreateFromHistory,
  busy = false,
  highlighted = false,
}) => {
  const [checking, setChecking] = React.useState(false);
  if (!onContinueLegacy && !onCreateFromHistory && !onCheck) return null;

  return (
    <div
      role="status"
      data-highlighted={highlighted ? 'true' : undefined}
      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-2.5 text-xs shadow-subtle transition-shadow duration-200 dark:border-amber-900/70 dark:bg-amber-950/35 ${
        highlighted ? 'ring-2 ring-amber-400/70 dark:ring-amber-400/50' : ''
      }`}
    >
      <div className="flex min-w-0 flex-[1_1_18rem] items-start gap-2">
        <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
        <span className="min-w-0 leading-5 text-amber-900 dark:text-amber-100">
          {i18nService.t(noticeKey)}
        </span>
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2">
        {(onContinueLegacy || onCheck) && (
          <button
            type="button"
            disabled={busy || checking}
            onClick={onContinueLegacy ?? (async () => {
              setChecking(true);
              try { await onCheck?.(); } finally { setChecking(false); }
            })}
            className="inline-flex h-7 items-center justify-center rounded-lg border border-amber-300 bg-amber-100 px-3 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-200/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/40 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700/80 dark:bg-amber-900/60 dark:text-amber-50 dark:hover:bg-amber-900/80"
          >
            {i18nService.t(onContinueLegacy ? 'coworkLegacyContinuationButton'
              : checking ? 'coworkHistoryRecoveryChecking' : 'coworkHistoryRecoveryCheck')}
          </button>
        )}
        {onCreateFromHistory && (
          <button
            type="button"
            disabled={busy || checking}
            onClick={onCreateFromHistory}
            className={`inline-flex h-7 items-center justify-center rounded-lg border px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/40 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
              onContinueLegacy || onCheck
                ? 'border-amber-200/90 bg-background/80 text-amber-900 hover:bg-amber-100/70 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-900/50'
                : 'border-amber-300 bg-amber-100 text-amber-950 hover:bg-amber-200/80 dark:border-amber-700/80 dark:bg-amber-900/60 dark:text-amber-50 dark:hover:bg-amber-900/80'
            }`}
          >
            {i18nService.t('coworkHistoryRecoveryButton')}
          </button>
        )}
      </div>
    </div>
  );
};

export default SessionRecoveryNotice;
