import { FeishuFeedbackPhase, type FeishuFeedbackRequest, type FeishuFeedbackState } from '../../shared/im/feishuReplyFeedback';
import type { CoworkMessage } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { stripThinkingBlocks } from './imReplyGuard';

type Feedback = (request: FeishuFeedbackRequest) => Promise<FeishuFeedbackState>;
const UPDATE_INTERVAL_MS = 700;

/** Serialize updates to one Feishu reply. Model execution never waits for intermediate edits. */
export function beginFeishuReply(
  runtime: Pick<CoworkRuntime, 'on' | 'off'>,
  sessionId: string,
  route: Pick<FeishuFeedbackRequest, 'chatId' | 'instanceId' | 'replyContext'>,
  feedback: Feedback,
) {
  const parts = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let state: FeishuFeedbackState = {};
  let sent = '';
  const report = (error: unknown) => console.warn('[FeishuReply] Unable to update reply feedback', error);
  let pending = feedback({ ...route, phase: FeishuFeedbackPhase.Start, text: t('imFeishuThinking') })
    .then(result => { state = result; }).catch(report);

  const queueUpdate = () => {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      pending = pending.then(async () => {
        if (closed || !state.cardMessageId) return;
        const text = [...parts.values()].filter(Boolean).join('\n\n');
        if (!text || text === sent) return;
        await feedback({ ...route, ...state, phase: FeishuFeedbackPhase.Update, text });
        sent = text;
      }).catch(report);
    }, UPDATE_INTERVAL_MS);
    timer.unref?.();
  };
  const clean = (content: string) => stripThinkingBlocks(content).replace(/<(?:think|thinking)>[\s\S]*$/i, '').trim();
  const onMessage = (id: string, message: CoworkMessage) => {
    if (id !== sessionId || message.type !== 'assistant' || message.metadata?.isThinking) return;
    parts.set(message.id, clean(message.content));
    queueUpdate();
  };
  const onUpdate = (id: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
    if (id !== sessionId || !parts.has(messageId) || metadata?.isThinking) return;
    parts.set(messageId, clean(content));
    queueUpdate();
  };
  runtime.on('message', onMessage);
  runtime.on('messageUpdate', onUpdate);
  return {
    async finish(text: string): Promise<boolean> {
      closed = true;
      clearTimeout(timer);
      runtime.off('message', onMessage);
      runtime.off('messageUpdate', onUpdate);
      await pending;
      if (!state.cardMessageId && !state.reactionId) return false;
      try {
        const result = await feedback({ ...route, ...state, phase: FeishuFeedbackPhase.Finish, text: text || t('imFeishuStopped') });
        return Boolean(result.cardMessageId);
      } catch (error) {
        report(error);
        return false;
      }
    },
  };
}
