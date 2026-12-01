import { CloudArrowUpIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { OwnershipTargetKind } from '@shared/ownership/constants';
import React, { useState, useSyncExternalStore } from 'react';

import { i18nService } from '../../services/i18n';
import { ownershipService, OwnershipView } from '../../services/ownership';
import { remoteSettingsService } from '../../services/remoteSettings';
import { isCloudSyncEnabled } from '../settings/remoteControlState';
import { useOwnershipDetail } from './useOwnershipDetail';

interface LegacyTaskSyncBannerProps {
  sessionId: string;
}

const LegacyTaskSyncBanner: React.FC<LegacyTaskSyncBannerProps> = ({ sessionId }) => {
  const { state } = useSyncExternalStore(
    remoteSettingsService.subscribe,
    remoteSettingsService.getSnapshot,
    remoteSettingsService.getSnapshot,
  );
  const cloudSyncOn = isCloudSyncEnabled(state);
  const target = { kind: OwnershipTargetKind.Task, id: sessionId } as const;
  const detail = useOwnershipDetail(target, cloudSyncOn);
  const [dismissedSessionId, setDismissedSessionId] = useState<string | null>(null);

  if (!cloudSyncOn || dismissedSessionId === sessionId) return null;
  if (detail?.ownership.kind !== 'anonymous' || !detail.canAssociate) return null;

  return (
    <div className="flex items-center justify-between gap-3 border-b border-border bg-surface/70 px-4 py-2 text-xs text-secondary">
      <div className="flex min-w-0 items-center gap-2">
        <CloudArrowUpIcon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate">{i18nService.t('legacyTaskBannerText')}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => void ownershipService.open(target, OwnershipView.Preview)}
          className="rounded-md bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
        >
          {i18nService.t('legacyTaskBannerAction')}
        </button>
        <button
          type="button"
          aria-label={i18nService.t('close')}
          onClick={() => setDismissedSessionId(sessionId)}
          className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default LegacyTaskSyncBanner;
