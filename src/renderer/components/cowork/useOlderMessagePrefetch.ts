import { useCallback, useLayoutEffect, useRef } from 'react';

import { coworkService } from '../../services/cowork';
import type { CoworkMessage } from '../../types/cowork';
import { scheduleIdleWork } from '../../utils/idleWork';
import { MAX_CACHED_MESSAGE_CHARS } from '../../utils/settledMessageMarkdown';
import { prepareHistoryMarkdown } from '../MarkdownContent';
import { getAssistantMessageParts } from './AssistantMessageItem';
import { isSilentAssistantMessage } from './messageDisplayUtils';

function* preparePage(messages: CoworkMessage[]): Generator<void> {
  // The newest edge of the previous page is what the reader will encounter first.
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type !== 'assistant' || message.metadata?.isThinking || message.metadata?.isStreaming
      || message.content.length > MAX_CACHED_MESSAGE_CHARS || isSilentAssistantMessage(message)) continue;
    const { displayContent } = getAssistantMessageParts(message.content);
    yield* prepareHistoryMarkdown(message.id, displayContent);
  }
}

interface StagedPage {
  pending: ReturnType<typeof coworkService.prepareOlderMessages>;
  isReady?: () => boolean;
  cancelPreparation?: () => void;
}

export function useOlderMessagePrefetch(sessionId: string | undefined, offset: number) {
  const staged = useRef<StagedPage | null>(null);
  const windowGeneration = useRef(0);
  const clear = useCallback(() => {
    staged.current?.cancelPreparation?.();
    staged.current = null;
  }, []);
  useLayoutEffect(() => () => {
    windowGeneration.current++;
    clear();
  }, [sessionId, offset, clear]);

  const prefetch = useCallback(() => {
    if (!sessionId || offset <= 0 || staged.current) return;
    // A speculative failure can be retried by the real load at the edge.
    const entry: StagedPage = { pending: coworkService.prepareOlderMessages(sessionId).catch(() => null) };
    staged.current = entry;
    void entry.pending.then(page => {
      if (staged.current !== entry || !page || !page.isCurrent()) return;
      entry.isReady = page.isCurrent;
      const blocks = preparePage(page.messages);
      entry.cancelPreparation = scheduleIdleWork(() => page.isCurrent() && !blocks.next().done);
    });
  }, [offset, sessionId]);

  const load = useCallback(async (beforePrepend: (newOffset: number) => boolean) => {
    if (!sessionId) return false;
    const generation = windowGeneration.current;
    const entry = staged.current;
    clear();
    const page = entry && await entry.pending;
    if (generation !== windowGeneration.current) return false;
    if (page?.isCurrent()) return page.prepend(beforePrepend);
    return coworkService.loadMoreMessages(sessionId, beforePrepend);
  }, [clear, sessionId]);

  const isReady = useCallback(() => staged.current?.isReady?.() ?? false, []);
  return { prefetch, load, isReady };
}
