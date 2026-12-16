import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { RemoteRead, type RemoteSettingsApi } from '../../shared/remote/constants';
import type { CoworkSession } from '../types/cowork';

const Message = { Assistant: 'assistant', User: 'user' } as const;

export function displayedRun(session: Pick<CoworkSession, 'status' | 'messages' | 'messagesOffset' | 'totalMessages'> | null): string | null {
  if (!session || session.status !== CoworkSessionStatusValue.Completed
    || (session.messagesOffset ?? 0) + session.messages.length < session.totalMessages) return null;
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index];
    if (message.type === Message.User) return null;
    if (message.type !== Message.Assistant || message.metadata?.isThinking) continue;
    const runId = message.metadata?.remoteRunId;
    return typeof runId === 'string' && runId && !message.metadata?.isStreaming && message.content.trim() ? runId : null;
  }
  return null;
}

let token: string | null = null;
let lastDisplayed: { sessionId: string; runId: string } | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const currentToken = () => token;
const completions = new Map<string, string>();
const early = new Set<string>();
const receiptKey = (id: string, runId: string) => JSON.stringify([id, runId]);

function setToken(value: string | null): void {
  // A catch-up request on the same connection must preserve receipts that beat the completion IPC.
  if (value === token) return;
  token = value;
  lastDisplayed = undefined;
  early.clear();
  if (!value) completions.clear();
  listeners.forEach(listener => listener());
}

// Main validates against SQLite before sending. Also compare with the turn
// actually rendered, since a completion IPC can cross a read notification.
export function recordSessionCompletion(id: string, runId?: string): boolean {
  if (!token) return false;
  const alreadyRead = !!runId && early.delete(receiptKey(id, runId));
  completions.delete(id);
  if (runId && !alreadyRead) {
    if (completions.size >= 1024) completions.delete(completions.keys().next().value!);
    completions.set(id, runId);
  }
  return alreadyRead;
}

export function listenForSessionReads(remote: Pick<RemoteSettingsApi, 'onReadEvent' | 'readRequest'> | undefined, unread: () => string[], clear: (id: string) => void): () => void {
  if (!remote?.onReadEvent || !remote.readRequest) return () => {};
  const unsubscribe = remote.onReadEvent(event => {
    if (event.kind === RemoteRead.Ready) {
      setToken(event.token);
      if (!token) return;
      const ids = unread();
      for (let i = 0; i < ids.length; i += 100) {
        remote.readRequest?.({ kind: RemoteRead.Query, token, sessionIds: ids.slice(i, i + 100) });
      }
    } else if (event.kind === RemoteRead.Applied && token && event.token === token) {
      const { sessionId, runId } = event;
      if (unread().includes(sessionId)) {
        const completed = completions.get(sessionId);
        if (completed && completed !== runId) return;
        completions.delete(sessionId);
        clear(sessionId);
      } else {
        if (early.size >= 256) early.delete(early.values().next().value!);
        early.add(receiptKey(sessionId, runId));
      }
    }
  });
  remote.readRequest({ kind: RemoteRead.Ready });
  return () => { unsubscribe(); setToken(null); };
}

export function useRemoteSessionRead(session: CoworkSession | null): void {
  const sessionId = session?.id;
  const activeToken = useSyncExternalStore(subscribe, currentToken);
  const runId = useMemo(() => activeToken ? displayedRun(session) : null, [activeToken, session]);
  useEffect(() => {
    if (!sessionId || !runId) return;
    const report = () => {
      if (!token || token !== activeToken || document.hidden || !document.hasFocus()) return;
      if (lastDisplayed?.sessionId === sessionId && lastDisplayed.runId === runId) return;
      window.electron.remote?.readRequest?.({ kind: RemoteRead.Displayed, token, sessionId, runId });
      lastDisplayed = { sessionId, runId };
    };
    report();
    window.addEventListener('focus', report);
    document.addEventListener('visibilitychange', report);
    return () => {
      window.removeEventListener('focus', report);
      document.removeEventListener('visibilitychange', report);
    };
  }, [activeToken, sessionId, runId]);
}
