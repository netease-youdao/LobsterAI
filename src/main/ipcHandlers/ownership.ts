import type { WebContents } from 'electron';

import { OwnershipErrorCode, OwnershipIpc } from '../../shared/ownership/constants';
import type {
  OwnershipBatchCommitRequest,
  OwnershipBatchPreviewRequest,
  OwnershipCommitRequest,
  OwnershipPreviewRequest,
  OwnershipResponse,
  OwnershipTarget,
} from '../../shared/ownership/types';
import { OwnershipAssociationError, type OwnershipAssociationService } from '../ownershipAssociation';
import type { OwnershipBatchAssociationService } from '../ownershipBatchAssociation';
import { OwnershipAssociationError as ScopeAssociationError } from '../ownershipScopeResolver';
import { mainWindowHandler } from './mainWindowIpc';

const isOwnershipError = (error: unknown): error is { code: OwnershipErrorCode } =>
  error instanceof OwnershipAssociationError || error instanceof ScopeAssociationError;

export function registerOwnershipHandlers(
  service: () => OwnershipAssociationService | null,
  sender: () => WebContents | undefined,
  batchService?: () => OwnershipBatchAssociationService | null,
): void {
  const handle = mainWindowHandler(sender);
  const invoke = <T>(operation: (current: OwnershipAssociationService) => T): OwnershipResponse<T> => {
    try {
      const current = service();
      if (!current) return { success: false, error: { code: OwnershipErrorCode.NotAvailable } };
      return { success: true, data: operation(current) };
    } catch (error) {
      if (!isOwnershipError(error)) console.error('[Ownership] Operation failed', error);
      return { success: false, error: { code: isOwnershipError(error) ? error.code : OwnershipErrorCode.LocalCommitFailed } };
    }
  };
  const invokeBatch = async <T>(
    operation: (current: OwnershipBatchAssociationService) => T | Promise<T>,
  ): Promise<OwnershipResponse<T>> => {
    try {
      const current = batchService?.() ?? null;
      if (!current) return { success: false, error: { code: OwnershipErrorCode.NotAvailable } };
      return { success: true, data: await operation(current) };
    } catch (error) {
      if (!isOwnershipError(error)) console.error('[OwnershipBatch] Operation failed', error);
      return { success: false, error: { code: isOwnershipError(error) ? error.code : OwnershipErrorCode.LocalCommitFailed } };
    }
  };
  handle(OwnershipIpc.GetDetail, (_event, target: OwnershipTarget) => invoke(current => current.getDetail(target)));
  handle(OwnershipIpc.Preview, (_event, target: OwnershipPreviewRequest) => invoke(current => current.preview(target)));
  handle(OwnershipIpc.Commit, (_event, input: OwnershipCommitRequest) => invoke(current => current.commit(input)));
  handle(OwnershipIpc.GetResult, (_event, input: { requestId: string }) => invoke(current => current.getResult(input)));

  handle(OwnershipIpc.GetLegacySummary, () => invokeBatch(current => current.getLegacySummary()));
  handle(OwnershipIpc.PreviewBatch, (_event, request: OwnershipBatchPreviewRequest) =>
    invokeBatch(current => current.previewBatch(request)));
  handle(OwnershipIpc.CommitBatch, (_event, input: OwnershipBatchCommitRequest) =>
    invokeBatch(current => current.commitBatch(input)));
  handle(OwnershipIpc.GetBatchResult, (_event, input: { requestId: string }) =>
    invokeBatch(current => current.getBatchResult(input)));
  handle(OwnershipIpc.DismissLegacyPrompt, (_event, input: { accountGeneration: string }) =>
    invokeBatch(current => current.dismissLegacyPrompt(input)));
}
