import type { CoworkPendingSteer } from '../../shared/cowork/steer';
import { MediaPreferenceMode, MediaType } from '../../shared/media/defaultPolicy';
import { resolveMediaTypeChoice } from '../components/cowork/mediaTypeChoice';

/** Changing the tool/provider configuration needs a new turn. */
export function requiresNewTurn(item: CoworkPendingSteer): boolean {
  return Boolean(item.skillPrompt || item.activeSkillIds?.length || item.selectedSkillIds?.length
    || item.runtimeSkillIds?.length || item.kitIds?.length || item.kitReferences?.length
    || item.hasMediaReferences || Object.values(MediaType).some(type =>
      resolveMediaTypeChoice(item.mediaSelection, type).preference === MediaPreferenceMode.Selected)
    || item.attachments?.some(attachment => attachment.imageEdit));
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
