import type { CoworkStagedAttachmentInput, DshImageAttachmentRef } from '../attachments/types';
import type { KitReference, ResolvedKitCapabilities } from '../kit/constants';
import type { MediaSelection } from '../media/defaultPolicy';
import type { CoworkBrowserAnnotationMessageBatch } from './browserAnnotations';
import type { CoworkImageAttachmentPayload } from './imageAttachments';
import type { CoworkCollaborationMode } from './planMode';
import type { CoworkSelectedTextSnippet } from './selectedText';

export interface RecoveredSteer {
  id: string;
  text: string;
  attachments: { name: string; image?: DshImageAttachmentRef }[];
}

export const CoworkSteerStatus = {
  Pending: 'pending',
  Accepted: 'accepted',
  Rejected: 'rejected',
} as const;
export type CoworkSteerStatus = typeof CoworkSteerStatus[keyof typeof CoworkSteerStatus];

export const CoworkSteerRejectReason = {
  StopPending: 'stop_pending',
  NoActiveTurn: 'no_active_turn',
  NotStreaming: 'not_streaming',
  ContextMaintenance: 'context_maintenance',
  RuntimeUnsupported: 'runtime_unsupported',
  RuntimeRejected: 'runtime_rejected',
  EmptyInput: 'empty_input',
  Unknown: 'unknown',
} as const;
export type CoworkSteerRejectReason =
  typeof CoworkSteerRejectReason[keyof typeof CoworkSteerRejectReason];

export const CoworkStopPhase = {
  Requesting: 'requesting',
  Unconfirmed: 'unconfirmed',
} as const;
export type CoworkStopPhase = typeof CoworkStopPhase[keyof typeof CoworkStopPhase];

export const CoworkSteerDelivery = {
  Sending: 'sending',
  Waiting: 'waiting',
} as const;
export type CoworkSteerDelivery = typeof CoworkSteerDelivery[keyof typeof CoworkSteerDelivery];

export interface CoworkSteerContent {
  imageAttachments?: CoworkImageAttachmentPayload[];
  stagedAttachments?: CoworkStagedAttachmentInput[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
}

export interface CoworkSteerRequest extends CoworkSteerContent {
  /** A local queued item keeps its own continuation and stop policy. */
  activeOnly?: boolean;
  sessionId: string;
  text: string;
  clientSteerId: string;
}

export interface CoworkSteerResponse {
  /** Accepted by the inbox but not yet appended to the transcript. */
  awaitingStep?: boolean;
  success: boolean;
  status: CoworkSteerStatus;
  clientSteerId: string;
  error?: string;
  reason?: CoworkSteerRejectReason;
}

export interface CoworkPendingSteer extends CoworkSteerContent {
  collaborationMode?: CoworkCollaborationMode;
  delivery?: CoworkSteerDelivery;
  id: string;
  sessionId: string;
  ownerAccountKey: string | null;
  accountGeneration: number;
  text: string;
  attachments?: CoworkSteerAttachment[];
  modelSupportsImage?: boolean;
  skillPrompt?: string;
  selectedSkillIds?: string[];
  activeSkillIds?: string[];
  runtimeSkillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  mediaSelection?: MediaSelection;
  hasMediaReferences?: boolean;
  status: CoworkSteerStatus;
  createdAt: number;
  updatedAt: number;
  error?: string;
  reason?: CoworkSteerRejectReason;
}

export interface CoworkSteerAttachment {
  imageEdit?: import('../imageEditing/types').ImageEditRequest;
  path: string;
  name: string;
  isImage?: boolean;
  isDirectory?: boolean;
  dataUrl?: string;
  pastedText?: string;
  stageId?: string;
  mimeType?: string;
  byteSize?: number;
  sourceLocalPath?: string;
}
