import type { CoworkPendingSteer } from '../../shared/cowork/steer';
import { MediaProtocol, TERMINAL_MEDIA_TASK_STATUSES } from '../../shared/media/constants';
import { MediaPreferenceMode, type MediaSelection, MediaSelectionMode, MediaType } from '../../shared/media/defaultPolicy';
import { isMediaGenerationToolName } from '../components/cowork/mediaTaskPresentation';
import { resolveMediaTypeChoice } from '../components/cowork/mediaTypeChoice';
import type { CoworkMessage, CoworkSession } from '../types/cowork';

export const NextTurnReason = {
  ImageEdit: 'coworkSteerImageEditNextTurn',
  MediaReference: 'coworkSteerReferenceNextTurn',
  Capability: 'coworkSteerCapabilityNextTurn',
  ModelChange: 'coworkSteerModelChange',
} as const;
export type NextTurnReason = typeof NextTurnReason[keyof typeof NextTurnReason];

export function activeTurnMessage(session: Pick<CoworkSession, 'messages' | 'messagesOffset' | 'totalMessages'>): CoworkMessage | undefined {
  const { messages, messagesOffset, totalMessages } = session;
  if (messagesOffset + messages.length < totalMessages) return undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type === 'user' && !message.metadata?.steer) return message;
  }
  return undefined;
}

// A desktop stop does not establish cancellation of a remote generation.
export function hasUnsettledMedia(messages: readonly CoworkMessage[]): boolean {
  const settled = new Set<string>();
  const pending = new Set<string>();
  const mediaCalls = new Set<string>();
  const unfinishedCalls = new Set<string>();
  for (const { id, type, metadata } of messages) {
    if (!metadata) continue;
    const callId = metadata.toolUseId;
    const mediaTool = typeof metadata.toolName === 'string' && isMediaGenerationToolName(metadata.toolName);
    if (mediaTool && type === 'tool_use') {
      mediaCalls.add(callId || id);
      if (!metadata.mediaStatusDetails) unfinishedCalls.add(callId || id);
    }
    if (type === 'tool_result' && callId && (!metadata.isStreaming || metadata.isFinal)) {
      unfinishedCalls.delete(callId);
    }
    const details = (metadata.mediaStatusDetails ?? metadata.toolResultDetails) as Record<string, unknown> | undefined;
    if (details?.taskId == null) continue;
    const task = String(details.taskId);
    // A background completion can update the original tool before a stale poll
    // in the transcript. Older results only carry the call ID and task ID.
    if (TERMINAL_MEDIA_TASK_STATUSES.has(String(details.status))) {
      settled.add(task);
      pending.delete(task);
    } else if (!settled.has(task) && (metadata.mediaStatusDetails || mediaTool || details.mediaType
      || details.protocolVersion === MediaProtocol.Durable || (callId && mediaCalls.has(callId)))) {
      pending.add(task);
    }
  }
  return !!(pending.size || unfinishedCalls.size);
}

export function getNextTurnReason(item: CoworkPendingSteer, turn?: CoworkMessage): NextTurnReason | undefined {
  if (item.attachments?.some(attachment => attachment.imageEdit)) return NextTurnReason.ImageEdit;
  if (item.hasMediaReferences) return NextTurnReason.MediaReference;
  if (item.skillPrompt || item.activeSkillIds?.length || item.selectedSkillIds?.length
    || item.runtimeSkillIds?.length || item.kitIds?.length || item.kitReferences?.length
  ) return NextTurnReason.Capability;

  // Compare user choices, not a policy refresh or a revision number. Legacy
  // messages can lack a snapshot; don't interrupt on an unproven change.
  const bound = (turn?.metadata?.editContext as { mediaSelection?: MediaSelection } | undefined)?.mediaSelection;
  // Plan mode and accounts without media access bind a disabled sentinel.
  if (bound?.mode === MediaSelectionMode.None && bound.preferencesRevision === undefined) return undefined;
  if (bound && item.mediaSelection) {
    for (const type of Object.values(MediaType)) {
      const before = resolveMediaTypeChoice(bound, type);
      const after = resolveMediaTypeChoice(item.mediaSelection, type);
      if (before.preference !== after.preference || (after.preference === MediaPreferenceMode.Selected
        && before.modelId !== after.modelId)) return NextTurnReason.ModelChange;
    }
  }
  return undefined;
}

/**
 * Selects the exact requested follow-up, or the queue head for normal FIFO
 * processing. A missing requested item must not fall back to another message.
 */
export const selectQueuedFollowUp = (
  pendingSteers: readonly CoworkPendingSteer[],
  requestedSteerId?: string | null,
): CoworkPendingSteer | undefined => {
  if (requestedSteerId !== undefined && requestedSteerId !== null) {
    return pendingSteers.find(steer => steer.id === requestedSteerId);
  }

  return pendingSteers.find(item => !item.delivery);
};
