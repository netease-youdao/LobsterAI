import { WECOM_CONNECTOR_ID } from '../../shared/mcp/cliConnector';
import { store } from '../store';
import { cliLoginVerified, readWecomRecovery } from '../store/slices/mcpSlice';

export function watchWecomRecovery(generation: number): () => void {
  const api = window.electron.mcp;
  let request: { abort: () => void } | undefined;
  const refresh = () => {
    if (store.getState().auth.accountGeneration !== generation) return;
    request?.abort();
    request = store.dispatch(readWecomRecovery());
  };
  const unsubscribe = api.onWecomRecoveryChanged?.(refresh);
  window.addEventListener('focus', refresh);
  refresh();
  return () => {
    request?.abort();
    unsubscribe?.();
    window.removeEventListener('focus', refresh);
  };
}

export async function reauthorizeWecom(): Promise<void> {
  const generation = store.getState().auth.accountGeneration;
  await window.electron.mcp.connectCli(WECOM_CONNECTOR_ID);
  if (store.getState().auth.accountGeneration === generation) {
    store.dispatch(cliLoginVerified({ id: WECOM_CONNECTOR_ID, checkedAt: Date.now() }));
  }
}

export const cancelWecomAuthorization = () => window.electron.mcp.cancelCli(WECOM_CONNECTOR_ID);
