import { ArrowPathIcon, CloudArrowUpIcon, InformationCircleIcon, LinkIcon } from '@heroicons/react/24/outline';
import { AgentId } from '@shared/agent';
import { OwnershipBatchScope, OwnershipContentSyncReason, OwnershipContentSyncState, OwnershipSyncState, OwnershipTargetKind } from '@shared/ownership/constants';
import type { OwnershipTarget } from '@shared/ownership/types';
import React from 'react';

import { i18nService } from '../../services/i18n';
import { ownershipService, OwnershipView } from '../../services/ownership';
import { LegacyBatchModalMode, ownershipBatchService } from '../../services/ownershipBatch';
import { useOwnershipDetail } from './useOwnershipDetail';

const OwnershipMenuItems: React.FC<{ target: OwnershipTarget; onAction: () => void; className: string }> = ({ target, onAction, className }) => {
  const detail = useOwnershipDetail(target, true);
  const open = (view: OwnershipView) => { onAction(); void ownershipService.open(target, view); };
  const canBatchSyncMainTasks = target.kind === OwnershipTargetKind.Agent
    && target.id === AgentId.Main
    && (detail?.unassociatedTaskCount ?? 0) > 0;
  const retryable = detail?.ownership.kind === 'owned' && (target.kind === OwnershipTargetKind.Task
    ? detail.contentSync?.state === OwnershipContentSyncState.Failed && detail.contentSync.retryable
      && (detail.contentSync.reason === OwnershipContentSyncReason.Content || detail.contentSync.reason === OwnershipContentSyncReason.History)
    : detail.syncState === OwnershipSyncState.Failed);
  return <>
    <button type="button" role="menuitem" className={className} onClick={event => { event.stopPropagation(); open(OwnershipView.Detail); }}>
      <InformationCircleIcon className="h-3.5 w-3.5" />
      {i18nService.t(target.kind === OwnershipTargetKind.Task ? 'ownershipDetails' : 'ownershipAgentDetails')}
    </button>
    {detail?.canAssociate && <button type="button" role="menuitem" className={className} onClick={event => { event.stopPropagation(); open(OwnershipView.Preview); }}>
      <LinkIcon className="h-3.5 w-3.5" />{i18nService.t('ownershipAssociate')}
    </button>}
    {canBatchSyncMainTasks && <button
      type="button" role="menuitem" className={className} onClick={event => {
        event.stopPropagation();
        onAction();
        void ownershipBatchService.openBatch({
          mode: LegacyBatchModalMode.Manual,
          scope: OwnershipBatchScope.AgentTasks,
          agentId: AgentId.Main,
        });
      }}>
      <CloudArrowUpIcon className="h-3.5 w-3.5" />
      {i18nService.t('ownershipSyncAgentHistoryTasks').replace('{count}', String(detail?.unassociatedTaskCount ?? 0))}
    </button>}
    {retryable && <button
      type="button" role="menuitem" className={className} onClick={event => {
        event.stopPropagation(); onAction(); void ownershipService.retrySync(target);
      }}>
      <ArrowPathIcon className="h-3.5 w-3.5" />{i18nService.t('ownershipRetrySync')}
    </button>}
  </>;
};
export default OwnershipMenuItems;
