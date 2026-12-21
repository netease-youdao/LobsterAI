import { buildCoworkImageAttachmentPreviews } from '../../../shared/cowork/imageAttachments';
import {
  type CoworkSteerContent,
  CoworkSteerRejectReason,
  type CoworkSteerResponse,
  CoworkSteerStatus,
} from '../../../shared/cowork/steer';
import type { CoworkAttachmentStageService, ResolvedPromptStagedAttachments } from '../attachments/coworkAttachmentStageService';
import { submitDshPromptWithStagedAttachments } from '../attachments/dshPromptAttachmentHelper';
import { admitDshPrompt } from '../dsh/dshTurnRecovery';
import type { DshPromptPart, DshTypertClient } from '../dsh/dshTypertClient';

interface SteerOptions {
  client: DshTypertClient;
  ready: () => Promise<DshTypertClient>;
  sessionId: string;
  requestId: string;
  clientSteerId: string;
  clientTimeZone?: string;
  content?: CoworkSteerContent;
  parts: DshPromptPart[];
  stageService?: CoworkAttachmentStageService;
  signal: AbortSignal;
  checkAccess?: () => void;
  canSubmit: () => boolean;
  isCurrent: () => boolean;
  commit: (metadata: Record<string, unknown>) => string;
  followWake: (messageId: string) => Promise<void>;
}

class SteerTurnClosed extends Error {}

export function noActiveSteer(clientSteerId: string, stopping = false): CoworkSteerResponse {
  const reason = stopping ? CoworkSteerRejectReason.StopPending : CoworkSteerRejectReason.NoActiveTurn;
  return { success: false, status: CoworkSteerStatus.Rejected, clientSteerId, reason };
}

/** One instance per turn. Admission and the user/message event can arrive in either order. */
export class DshTurnSteers {
  private readonly pending = new Map<string, () => string>();
  private readonly submissions = new Map<string, Promise<CoworkSteerResponse>>();

  consume(requestId: unknown): string | undefined {
    if (typeof requestId !== 'string') return;
    const commit = this.pending.get(requestId);
    if (!commit) return;
    const messageId = commit();
    this.pending.delete(requestId);
    return messageId;
  }

  submit(options: SteerOptions): Promise<CoworkSteerResponse> {
    const previous = this.submissions.get(options.requestId);
    if (previous) return previous;
    const result = this.deliver(options).catch(error => {
      this.submissions.delete(options.requestId);
      if (error instanceof SteerTurnClosed) return noActiveSteer(options.clientSteerId);
      throw error;
    });
    this.submissions.set(options.requestId, result);
    return result;
  }

  private async deliver(options: SteerOptions): Promise<CoworkSteerResponse> {
    const { requestId, clientSteerId, content, stageService, sessionId, signal } = options;
    const accepted = { success: true, status: CoworkSteerStatus.Accepted, clientSteerId };
    const check = () => {
      options.checkAccess?.();
      if (signal.aborted || !options.canSubmit()) throw new SteerTurnClosed();
    };
    check();
    if (content?.stagedAttachments?.length && !stageService) throw new Error('Attachment service unavailable');
    let staged: ResolvedPromptStagedAttachments | undefined;
    this.pending.set(requestId, () => {
      const previews = [
        ...(buildCoworkImageAttachmentPreviews(content?.imageAttachments) ?? []),
        ...(staged?.imagePreviews ?? []),
      ];
      return options.commit({
        ...(previews.length ? { imageAttachmentPreviews: previews } : {}),
        ...(staged?.persistedRefs.length ? { dshAttachments: staged.persistedRefs } : {}),
        ...(content?.selectedTextSnippets?.length ? { selectedTextSnippets: content.selectedTextSnippets } : {}),
        ...(content?.browserAnnotations?.length ? { browserAnnotations: content.browserAnnotations } : {}),
      });
    });
    try {
      const { admission } = await submitDshPromptWithStagedAttachments({
        stageService,
        stagedAttachments: content?.stagedAttachments,
        dshSessionId: sessionId,
        modelSupportsImage: true,
        uploader: options.client,
        baseParts: options.parts,
        signal,
        onResolved: resolved => { staged = resolved; },
        submit: parts => {
          check();
          if (!parts.length) throw new Error('Empty steer input');
          return admitDshPrompt(options.client, {
            sessionId, requestId, content: parts, mode: 'steer',
            ...(options.clientTimeZone ? { clientTimeZone: options.clientTimeZone } : {}),
          }, options.ready, signal, options.checkAccess, () => check);
        },
      });
      if (!admission.accepted) throw new Error('DSH did not accept the steer input.');
    } catch (error) {
      // A durable user/message is stronger evidence than a failed admission response.
      if (this.pending.delete(requestId)) throw error;
    }
    options.checkAccess?.();
    if (staged?.consumedStageIds.length) void stageService?.discardMany(staged.consumedStageIds);
    if (!this.pending.has(requestId)) return accepted;
    if (options.isCurrent()) return { ...accepted, awaitingStep: true };
    // A prompt admitted across natural completion may have woken a new native turn.
    if (!signal.aborted) {
      const id = this.consume(requestId);
      if (id) await options.followWake(id);
    }
    return accepted;
  }
}
