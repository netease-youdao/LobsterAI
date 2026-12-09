import React from 'react';

import { i18nService } from '../../services/i18n';
import ForkBranchIcon from '../icons/ForkBranchIcon';
import { formatForkParentDisplayTitle } from './forkDisplay';

export interface ForkBoundaryDividerProps {
  parentSessionTitle?: string | null;
  onOpenParentSession?: () => void;
}

const ForkBoundaryDivider: React.FC<ForkBoundaryDividerProps> = ({
  parentSessionTitle,
  onOpenParentSession,
}) => {
  const displayParentTitle = formatForkParentDisplayTitle(parentSessionTitle);
  const label = displayParentTitle
    ? i18nService.t('coworkForkBoundaryDivider').replace('{title}', displayParentTitle)
    : i18nService.t('coworkForkBoundaryDividerNoSource');

  return (
    <div className="py-3 text-xs text-muted select-none" role="status" data-export-role="fork-divider">
      <div className="flex items-center gap-3">
        <span className="h-px min-w-4 flex-1 bg-border-subtle" aria-hidden="true" />
        {displayParentTitle && onOpenParentSession ? (
          <button
            type="button"
            onClick={onOpenParentSession}
            title={i18nService.t('coworkForkOpenSourceTooltip').replace('{title}', displayParentTitle)}
            className="inline-flex min-w-0 max-w-[340px] items-center gap-1.5 rounded-full px-2 py-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
          >
            <ForkBranchIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        ) : (
          <span className="inline-flex min-w-0 max-w-[340px] items-center gap-1.5 text-secondary">
            <ForkBranchIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{label}</span>
          </span>
        )}
        <span className="h-px min-w-4 flex-1 bg-border-subtle" aria-hidden="true" />
      </div>
    </div>
  );
};

export default ForkBoundaryDivider;
