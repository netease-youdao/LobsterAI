export const FeishuFeedbackPhase = {
  Start: 'start',
  Update: 'update',
  Finish: 'finish',
} as const;

export interface FeishuFeedbackState {
  cardMessageId?: string;
  reactionId?: string;
}

export interface FeishuFeedbackRequest extends FeishuFeedbackState {
  phase: typeof FeishuFeedbackPhase[keyof typeof FeishuFeedbackPhase];
  instanceId: string;
  chatId: string;
  replyContext: Record<string, unknown>;
  text: string;
}
