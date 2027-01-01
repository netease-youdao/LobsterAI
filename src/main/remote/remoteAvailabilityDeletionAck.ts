import { payloadHash } from './canonical';
import type { Tombstone } from './remoteLocalGc';

export const AvailabilityDeletion = { Prefix: 'localGcDeleted:', Binding: 'availabilityDeletionBinding:', Protocol: 'control_facts_v1' } as const;
export interface AvailabilityDeletionBinding {
  scope: string; sessionId: string; deviceId: string; writerGeneration: string; controlEpoch: string;
}
export interface AvailabilityDeletionAck extends AvailabilityDeletionBinding {
  protocol: typeof AvailabilityDeletion.Protocol; eventId: string; batchId: string; factSeq: string; serverSeq: string;
  requestHash: string; receiptDigest: string; confirmedAt: number; receipt: Record<string, any>;
}
const digits = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/u.test(value);

export function validAvailabilityDeletionAck(tombstone: Tombstone): boolean {
  try { return validateAvailabilityDeletionAck(tombstone); } catch { return false; }
}
function validateAvailabilityDeletionAck(tombstone: Tombstone): boolean {
  const ack = tombstone.availabilityAck, saved = tombstone.availabilityBinding, receipt = ack?.receipt;
  const deletion = Array.isArray(receipt?.deletionReceipts) ? receipt.deletionReceipts.find((item: any) => item?.eventId === tombstone.deleteEventId) : null;
  return !!ack && !!saved && ack.protocol === AvailabilityDeletion.Protocol && ack.eventId === tombstone.deleteEventId
    && ['scope', 'sessionId', 'deviceId', 'writerGeneration', 'controlEpoch'].every(key => (ack as any)[key] === (saved as any)[key])
    && !!receipt && Number.isFinite(ack.confirmedAt) && ack.receiptDigest === payloadHash(receipt) && receipt.state === 'committed'
    && receipt.operationId === ack.batchId && receipt.batchId === ack.batchId && receipt.sessionId === saved.sessionId && receipt.writerGeneration === saved.writerGeneration
    && receipt.controlEpoch === saved.controlEpoch && receipt.requestHash === ack.requestHash
    && digits(ack.factSeq) && digits(ack.serverSeq) && receipt.firstFactSeq === ack.factSeq && receipt.lastFactSeq === ack.factSeq
    && receipt.committedSeq === ack.serverSeq && deletion?.factSeq === ack.factSeq && deletion.serverSeq === ack.serverSeq
    && deletion.deletedAt === new Date(tombstone.deletedAt).toISOString();
}
