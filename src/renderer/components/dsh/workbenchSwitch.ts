import { CoworkSessionSource, CoworkSessionStatusValue } from '@shared/cowork/constants';
import type { PreviewRequest, WorkbenchApi, WorkbenchResult } from '@shared/dshEngine/workbench';

import type { RootState } from '@/store';
import type { CoworkSession } from '@/types/cowork';

import { extractDshSessionId } from '../cowork/sessionObservability';

type Selection = Pick<CoworkSession, 'id' | 'agentId' | 'source' | 'status' | 'claudeSessionId' | 'imPlatform'
  | 'readOnlyHistory' | 'legacyContinuationToken' | 'historyRecoveryToken'>;
interface SwitchState {
  agent: Pick<RootState['agent'], 'currentAgentId'>;
  auth: Pick<RootState['auth'], 'accountGeneration'>;
  cowork: Pick<RootState['cowork'], 'currentSessionId' | 'remoteManaged' | 'pendingPermissions'> & {
    currentSession: Selection | null;
  };
}

export interface PreparedSwitch {
  viewId: string;
  sessionId: string;
  result: Promise<WorkbenchResult>;
}

export function isWorkbenchPreviewSession(
  session: Pick<
    CoworkSession,
    'claudeSessionId' | 'imPlatform' | 'readOnlyHistory' | 'legacyContinuationToken' | 'historyRecoveryToken' | 'source'
  > | null | undefined,
): boolean {
  if (!session || !extractDshSessionId(session.claudeSessionId)) return false;
  if (session.imPlatform || session.readOnlyHistory || session.legacyContinuationToken || session.historyRecoveryToken) {
    return false;
  }
  if (session.source && session.source !== CoworkSessionSource.Desktop) return false;
  return true;
}

function selectedDesktopTask({ cowork }: SwitchState) {
  const session = cowork.currentSession;
  if (!session || session.id !== cowork.currentSessionId || !session.agentId
    || !isWorkbenchPreviewSession(session)
    || session.status === CoworkSessionStatusValue.Running
    || cowork.remoteManaged || cowork.pendingPermissions.length) return null;
  return session;
}

// Cowork has accepted the requested task by this point. Start DSH selection
// while React renders its local transcript. Only the matching layout effect
// can commit the hidden child. Never start work from a hover or sidebar hint.
export function watchWorkbenchSwitch(
  store: { getState(): SwitchState; subscribe(listener: () => void): () => void },
  api: Pick<WorkbenchApi, 'preview' | 'hide'> & Partial<Pick<WorkbenchApi, 'commitPreview'>>,
  request: PreviewRequest | (() => Omit<PreviewRequest, 'viewId'> | null),
  pending: { current: PreparedSwitch | null },
  restore: () => void,
) {
  // A Vite refresh can update React while the window still uses the previous preload.
  if (typeof api.commitPreview !== 'function') return;
  const initial = store.getState();
  const home = typeof request === 'function';
  const origin = selectedDesktopTask(initial);
  if (home ? initial.cowork.currentSessionId || initial.cowork.currentSession
    : !origin || request.nativeInput || origin.id !== request.currentSessionId) return;
  const agentId = origin?.agentId ?? initial.agent.currentAgentId;
  const generation = initial.auth.accountGeneration;
  return store.subscribe(() => {
    const state = store.getState();
    const next = selectedDesktopTask(state);
    const eligible = next && next.agentId === agentId && state.agent.currentAgentId === agentId && state.auth.accountGeneration === generation;
    if (pending.current) {
      if (eligible && next.id === pending.current.sessionId) return;
      api.hide(pending.current.viewId);
      pending.current = null;
      // React can coalesce A → B → A into a single commit with the original ID.
      if (origin && state.cowork.currentSessionId === origin.id) restore();
    }
    if (!eligible || next.id === origin?.id) return;
    const options = home ? request() : request;
    if (!options || options.nativeInput) return;
    const viewId = crypto.randomUUID();
    const result = api.preview({ ...options, viewId, currentSessionId: next.id, staged: true })
      .catch(() => ({ ok: false }));
    pending.current = { viewId, sessionId: next.id, result };
  });
}
