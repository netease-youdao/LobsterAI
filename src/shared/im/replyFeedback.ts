import { RetainedImPlatform } from '../dshEngine/hostConstants';

export const IM_REPLY_FEEDBACK_PLATFORMS = new Set<RetainedImPlatform>([
  RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk, RetainedImPlatform.WeCom, RetainedImPlatform.Popo, RetainedImPlatform.QQ,
]);

export const ImReplyFeedbackPhase = {
  Start: 'start',
  Update: 'update',
  Finish: 'finish',
} as const;

export interface ImReplyFeedbackState {
  messageId?: string;
  reactionId?: string;
  cardId?: string;
  msgSeq?: number;
  acceptedText?: string;
}

export interface ImReplyFeedbackRequest extends ImReplyFeedbackState {
  phase: typeof ImReplyFeedbackPhase[keyof typeof ImReplyFeedbackPhase];
  platform: RetainedImPlatform;
  sequence?: number;
  previousText?: string;
  instanceId: string;
  chatId: string;
  replyContext: Record<string, unknown>;
  text: string;
}
