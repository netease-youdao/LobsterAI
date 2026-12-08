import type { IpcMain } from 'electron';

import { CoworkIpcChannel, CoworkSubmissionReceiptState, desktopRequestId, desktopSubmissionMessageId } from '../../../shared/cowork/constants';
import type { CoworkMessage } from '../../coworkStore';

interface ReceiptAccess {
  canRead(sessionId: string): boolean;
  epoch(): string;
  getMessage(sessionId: string, messageId: string): CoworkMessage | null;
  preparing(sessionId: string): boolean;
  nativeAccepted(sessionId: string, requestId: string): Promise<boolean | undefined>;
  sanitize(message: CoworkMessage): unknown;
}

/** Only queried after an ambiguous desktop IPC failure. A stored user row precedes every native prompt. */
export async function readSubmissionReceipt(access: ReceiptAccess, sessionId: string, submissionId: string) {
  const epoch = access.epoch();
  const current = () => epoch === access.epoch() && access.canRead(sessionId);
  const unknown = { state: CoworkSubmissionReceiptState.Unknown };
  const requestId = desktopRequestId(submissionId);
  if (!desktopSubmissionMessageId(requestId) || !current()) return unknown;
  const read = () => access.getMessage(sessionId, submissionId);
  const row = read();
  if (!row) return { state: access.preparing(sessionId) ? CoworkSubmissionReceiptState.Pending : CoworkSubmissionReceiptState.Missing };
  if (row.type !== 'user' || row.metadata?.requestId !== requestId) return unknown;
  const accepted = !row.metadata?.dshDelivery && await access.nativeAccepted(sessionId, requestId).catch(() => false);
  if (!current()) return unknown;
  const latest = read();
  if (!latest || latest.metadata?.requestId !== requestId) return unknown;
  return { state: accepted ? CoworkSubmissionReceiptState.Accepted : CoworkSubmissionReceiptState.Stored, message: access.sanitize(latest) };
}

export function registerSubmissionReceipt(ipc: IpcMain, access: ReceiptAccess): void {
  ipc.handle(CoworkIpcChannel.GetSubmissionReceipt, (_event, sessionId: string, submissionId: string) =>
    readSubmissionReceipt(access, sessionId, submissionId));
}
