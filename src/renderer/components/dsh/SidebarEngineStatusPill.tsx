import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { OpenClawEngineStatus } from '../../types/cowork';
import { isEngineBlockingError } from './engineRecoveryViewModel';

export interface SidebarEngineStatusPillProps {
  /** Only shown when the user is away from the Cowork view (where ComposerEngineDock owns the surface). */
  visible: boolean;
  onRecoverClick: () => void;
}

export const SidebarEngineStatusPill: React.FC<SidebarEngineStatusPillProps> = ({
  visible,
  onRecoverClick,
}) => {
  const [status, setStatus] = useState<OpenClawEngineStatus | null>(
    () => coworkService.getOpenClawEngineStatusSnapshot(),
  );

  useEffect(() => {
    coworkService.getOpenClawEngineStatus()
      .then((next) => { if (next) setStatus(next); })
      .catch(() => { /* keep snapshot */ });
    return coworkService.onOpenClawEngineStatus((next) => {
      setStatus(next);
    });
  }, []);

  if (!visible || !isEngineBlockingError(status)) return null;

  return (
    <div className="px-2.5 pb-1.5">
      <button
        type="button"
        onClick={onRecoverClick}
        role="status"
        className="flex h-8 w-full items-center justify-between gap-2 rounded-xl border border-amber-400/45 bg-amber-50/75 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-amber-100/75 dark:border-amber-500/35 dark:bg-amber-950/30 dark:hover:bg-amber-950/50"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
          <span className="truncate">{i18nService.t('dshSidebarEngineOffline')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-secondary">
          <span>{i18nService.t('dshSidebarEngineRecover')}</span>
          <ChevronRightIcon className="h-3 w-3" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
};

export default SidebarEngineStatusPill;
