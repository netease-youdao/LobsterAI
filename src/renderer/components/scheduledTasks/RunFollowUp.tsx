import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import type { RunFollowUpResult } from '../../../scheduledTask/types';
import { AgentId } from '../../../shared/agent';
import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { type RootState, store } from '../../store';
import { setDraftPrompt } from '../../store/slices/coworkSlice';
import { CoworkUiEvent } from '../cowork/constants';
import { formatRunFollowUpPrompt } from './utils';

export const OpenRunConversation = 'scheduledTask:openConversation';
const t = (key: string) => i18nService.t(key);

export async function openScheduledConversation(
  sessionId: string,
  options: {
    isCurrent?: () => boolean;
    unsentDraft?: string;
    onClearDraft?: () => void;
    onClose: () => void;
  },
): Promise<boolean> {
  if (options.isCurrent?.() === false) return false;
  if (options.unsentDraft && !store.getState().cowork.draftPrompts[sessionId]) {
    store.dispatch(setDraftPrompt({ sessionId, draft: options.unsentDraft }));
    options.onClearDraft?.();
  }
  const initial = await coworkService.loadSession(sessionId, { isCurrent: options.isCurrent });
  if (!initial || options.isCurrent?.() === false) return false;
  const targetAgentId = initial.agentId?.trim() || AgentId.Main;
  if (targetAgentId !== store.getState().agent.currentAgentId) {
    agentService.switchAgent(targetAgentId, { targetSessionId: sessionId });
    await coworkService.loadSessions(targetAgentId);
    const reloaded = await coworkService.loadSession(sessionId, { isCurrent: options.isCurrent });
    if (!reloaded || options.isCurrent?.() === false) return false;
  } else {
    await coworkService.loadSessions();
    if (options.isCurrent?.() === false) return false;
  }
  window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
  options.onClose();
  window.dispatchEvent(new Event(OpenRunConversation));
  return true;
}

export function RunFollowUp({ runId, onClose }: { runId: string; onClose(): void }) {
  const key = 'scheduledRun:' + runId;
  const draft = useSelector((state: RootState) => state.cowork.draftPrompts[key] ?? '');
  const generation = useSelector((state: RootState) => state.auth.accountGeneration);
  const current = () => store.getState().auth.accountGeneration === generation;
  const [state, setState] = useState<RunFollowUpResult | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [refresh, retry] = useState(0);
  const setDraft = (value: string) => store.dispatch(setDraftPrompt({ sessionId: key, draft: value }));

  useEffect(() => {
    let cancelled = false;
    setState(null);
    window.electron.scheduledTasks.runFollowUp({ runId }).then(result => {
      if (!cancelled) setState(result);
    }).catch(() => { if (!cancelled) setState({ pending: true }); });
    return () => { cancelled = true; };
  }, [runId, refresh, generation]);

  if (!state) return null;
  const open = async (sessionId: string, unsent: string) => {
    const opened = await openScheduledConversation(sessionId, {
      isCurrent: current,
      unsentDraft: unsent,
      onClearDraft: () => setDraft(''),
      onClose,
    });
    if (!opened && current()) throw new Error('Session unavailable');
  };
  const submit = async () => {
    if (sending.current || !current()) return;
    sending.current = true;
    setBusy(true);
    try {
      if (state.sessionId) return await open(state.sessionId, draft);
      const question = draft.trim();
      if (!question) return;
      const next = await window.electron.scheduledTasks.runFollowUp({ runId, question });
      if (!current()) return;
      if (!next?.sessionId || !next.report || !next.submissionId) {
        setState({ ...next, pending: true });
        return;
      }
      const quoteHeader = t('scheduledRunQuote').replace('{time}', next.occurredAt ?? '');
      const prompt = formatRunFollowUpPrompt(question, quoteHeader, next.report);
      const accepted = await coworkService.continueSession({ sessionId: next.sessionId, submissionId: next.submissionId, prompt });
      if (!current()) return;
      if (!accepted) { setState({ pending: true }); return; }
      setDraft('');
      await open(next.sessionId, '');
    } catch { setState({ pending: true }); }
    finally { sending.current = false; setBusy(false); }
  };
  return (
    <div className="shrink-0 border-t border-border-subtle bg-surface/50 px-5 py-3">
      <div className="mb-2 text-xs text-secondary" role="status">
        {state.pending ? t(state.sessionId ? 'scheduledRunConflict' : 'scheduledRunPending') : t('scheduledRunHint')}
      </div>
      <div className="flex items-center gap-2">
        {(!state.sessionId || draft) && <textarea value={draft} disabled={busy} rows={2} maxLength={4000}
          className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-background p-2 text-sm text-foreground focus:border-accent"
          placeholder={t('scheduledRunAsk')} aria-label={t('scheduledRunAsk')}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === 'Enter' && !event.shiftKey && !state.pending) {
              event.preventDefault();
              void submit();
            }
          }} />}
        <button type="button" disabled={busy || (!state.sessionId && !state.pending && !draft.trim())}
          onClick={() => state.pending && !state.sessionId ? retry(value => value + 1) : void submit()}
          className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
          {t(state.sessionId ? 'scheduledRunOpen' : state.pending ? 'scheduledTasksSessionRetry' : 'scheduledRunSend')}
        </button>
      </div>
    </div>
  );
}
