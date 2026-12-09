import React from 'react';

import { i18nService } from '../../services/i18n';
import ForkBranchIcon from '../icons/ForkBranchIcon';
import { formatForkParentDisplayTitle, isForkedSession } from './forkDisplay';

export interface SessionForkBadgeProps {
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  onOpenParentSession?: () => void;
}

const SessionForkBadge: React.FC<SessionForkBadgeProps> = ({
  parentSessionId,
  parentSessionTitle,
  onOpenParentSession,
}) => {
  if (!isForkedSession(parentSessionId)) {
    return null;
  }

  const displayParentTitle = formatForkParentDisplayTitle(parentSessionTitle);

  if (displayParentTitle && onOpenParentSession) {
    const label = i18nService
      .t('coworkForkedFromHeaderLabel')
      .replace('{title}', displayParentTitle);
    const tooltip = i18nService
      .t('coworkForkOpenSourceTooltip')
      .replace('{title}', displayParentTitle);

    return (
      <button
        type="button"
        onClick={onOpenParentSession}
        title={tooltip}
        aria-label={tooltip}
        className="non-draggable inline-flex min-w-0 max-w-[200px] shrink items-center gap-1 rounded-full border border-border/70 bg-surface-raised/70 px-2 py-0.5 text-[11px] font-normal leading-4 text-secondary transition-colors hover:border-border hover:bg-surface-raised hover:text-foreground"
      >
        <ForkBranchIcon className="h-3 w-3 shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    );
  }

  return (
    <span
      title={displayParentTitle
        ? i18nService.t('coworkForkedFromSource').replace('{title}', displayParentTitle)
        : i18nService.t('coworkForkSourceDeleted')}
      className="non-draggable inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-raised px-2 py-0.5 text-[11px] font-normal leading-4 text-secondary"
    >
      <ForkBranchIcon className="h-3 w-3 shrink-0" />
      <span>{i18nService.t('coworkForkBadge')}</span>
    </span>
  );
};

export default SessionForkBadge;
