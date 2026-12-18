import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { ImReplyFeedbackPhase, type ImReplyFeedbackRequest, type ImReplyFeedbackState } from '../../shared/im/replyFeedback';
import type { CoworkMessage } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { ImReplyMessageType, stripThinkingBlocks } from './imReplyGuard';
import { canDeliverImFiles } from './outboundFile';

type Feedback = (request: ImReplyFeedbackRequest) => Promise<ImReplyFeedbackState>;
const UPDATE_INTERVAL_MS = 700;
const FEISHU_CARDKIT_INTERVAL_MS = 100;
const FEISHU_MESSAGE_PATCH_INTERVAL_MS = 1_500;

export function withImReplyFooter(text: string, footer?: string): string {
  return text && footer ? `${text}\n\n${footer}` : text;
}

/** Serialize updates to one platform reply. Model execution never waits for intermediate edits. */
export function beginImReply(
  runtime: Pick<CoworkRuntime, 'on' | 'off'>,
  sessionId: string,
  route: Pick<ImReplyFeedbackRequest, 'platform' | 'chatId' | 'instanceId' | 'replyContext'>,
  feedback: Feedback,
  options?: { finalOnly: boolean },
) {
  const parts = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: ImReplyFeedbackState = {};
  let sent: string | undefined = '';
  let queued = false;
  let sequence = 0;
  const report = (error: unknown) => console.warn('[ImReply] Unable to update reply feedback', error);
  // QQ requires every frame to retain the previous prefix, including its first frame.
  let deferredStart = route.platform === RetainedImPlatform.QQ;
  const start = async (text: string) => { state = await feedback({ ...route, phase: ImReplyFeedbackPhase.Start, text }); };
  let pending = deferredStart ? Promise.resolve() : start(t('imReplyThinking')).catch(report);

  const update = () => {
    if (queued) return;
    queued = true;
    pending = pending.then(async () => {
      queued = false;
      const text = [...parts.values()].filter(Boolean).join('\n\n');
      if (!text || text === sent) return;
      // Native file delivery resolves local links and MEDIA lines before finalizing the reply.
      if (canDeliverImFiles(route.platform) && /MEDIA:|\]\((?!https?:\/\/|mailto:|#)/i.test(text)) return;
      if (deferredStart) {
        deferredStart = false;
        await start(text);
        if (state.messageId) sent = text;
        return;
      }
      if (!state.messageId) return;
      const result = await feedback({ ...route, ...state, phase: ImReplyFeedbackPhase.Update, text, previousText: sent, sequence: ++sequence });
      sent = result.acceptedText ?? text;
    }).catch(error => {
      // A lost acknowledgement leaves the platform's current text unknown.
      sent = undefined;
      report(error);
    });
  };
  const queueUpdate = () => {
    if (timer) return;
    let interval = UPDATE_INTERVAL_MS;
    if (route.platform === RetainedImPlatform.Feishu) {
      interval = state.messageId && !state.cardId ? FEISHU_MESSAGE_PATCH_INTERVAL_MS : FEISHU_CARDKIT_INTERVAL_MS;
    }
    timer = setTimeout(() => {
      timer = undefined;
      update();
    }, interval);
    timer.unref?.();
  };
  const remember = (messageId: string, content: string, streaming: unknown) => {
    // The legacy WeCom bot delivers completed blocks. Its initial placeholder stays visible until then.
    if (route.platform === RetainedImPlatform.WeCom && streaming) {
      if (!parts.has(messageId)) parts.set(messageId, '');
      return;
    }
    parts.set(messageId, stripThinkingBlocks(content).replace(/<(?:think|thinking)>[\s\S]*$/i, '').trim());
    if (route.platform === RetainedImPlatform.WeCom) update();
    else queueUpdate();
  };
  const onMessage = (id: string, message: CoworkMessage) => {
    if (id === sessionId && message.type === ImReplyMessageType.Assistant && !message.metadata?.isThinking) {
      remember(message.id, message.content, message.metadata?.isStreaming);
    }
  };
  const onUpdate = (id: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
    if (id === sessionId && parts.has(messageId) && !metadata?.isThinking) remember(messageId, content, metadata?.isStreaming);
  };
  if (!options?.finalOnly) {
    runtime.on('message', onMessage);
    runtime.on('messageUpdate', onUpdate);
  }
  function stopUpdates() {
    clearTimeout(timer);
    runtime.off('message', onMessage);
    runtime.off('messageUpdate', onUpdate);
  }
  async function finish(text: string): Promise<boolean> {
    stopUpdates();
    await pending;
    if (!state.messageId && !state.reactionId) return false;
    try {
      const result = await feedback({
        ...route, ...state, phase: ImReplyFeedbackPhase.Finish, previousText: sent,
        sequence: ++sequence, text: text || t('imReplyStopped'),
      });
      return Boolean(result.messageId);
    } catch (error) {
      report(error);
      return false;
    }
  }
  let final: Promise<boolean> | undefined;
  return { stopUpdates, finish: (text: string) => final ??= finish(text) };
}
