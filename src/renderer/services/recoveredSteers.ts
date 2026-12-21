import type { RecoveredSteer } from '../../shared/cowork/steer';
import { buildCoworkContinuationSystemPrompt } from '../components/cowork/skillSystemPrompt';
import { store } from '../store';
import { accountBoundRequest } from './accountBoundRequest';
import { coworkService } from './cowork';

const sending = new Set<string>();

export function watchRecoveredSteers(sessionId: string, receive: (rows: RecoveredSteer[]) => void) {
  let version = 0;
  const refresh = async () => {
    const current = ++version;
    const rows = await accountBoundRequest(() => window.electron.cowork.listRecoveredSteers(sessionId)).catch(() => null);
    if (version === current && rows) receive(rows);
  };
  const off = window.electron.cowork.onRecoveredSteersChanged(id => {
    if (id === sessionId) void refresh();
  });
  void refresh();
  return () => { version++; off(); };
}

export async function sendRecoveredSteer(sessionId: string, id: string, prompt: string): Promise<boolean> {
  if (sending.has(id)) return false;
  sending.add(id);
  try {
    const stagedAttachments = await accountBoundRequest(() => window.electron.cowork.prepareRecoveredSteer(sessionId, id));
    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) {
      for (const { stageId } of stagedAttachments) void window.electron.attachments.discardStaged({ stageId }).catch(() => undefined);
      return false;
    }
    // The durable draft ID is also the ordinary submission receipt. A lost IPC
    // acknowledgement, double click or reload cannot create a second request.
    return await coworkService.continueSession({ sessionId, submissionId: id, prompt, stagedAttachments,
      systemPrompt: buildCoworkContinuationSystemPrompt(undefined, state.config.systemPrompt) });
  } finally {
    sending.delete(id);
  }
}

export function deleteRecoveredSteer(sessionId: string, id: string) {
  return accountBoundRequest(() => window.electron.cowork.deleteRecoveredSteer(sessionId, id));
}
