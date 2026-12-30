import type { RemoteConfigureRequest, RemoteSettingsApi, RemoteSettingsState } from '../../shared/remote/constants';

const Stage = { Requested: 'requested', Response: 'response', Failed: 'failed' } as const;
type Stage = typeof Stage[keyof typeof Stage];
const Scope = { Task: 'task', Files: 'files', Connection: 'connection', Control: 'control' } as const;
let sequence = 0;
let windowStarted = 0;
let attempts = 0;

/** User-initiated retries and control changes only. Never log the full request or IPC error. */
export async function configureRemoteWithRetryLog(api: Pick<RemoteSettingsApi, 'configure'>, changes: RemoteConfigureRequest): Promise<RemoteSettingsState> {
  const control = typeof changes.remoteControlEnabled === 'boolean';
  if (!control && !changes.retrySessionId && !changes.retry && !changes.retryFiles) return api.configure(changes);
  const request = sequence = sequence % 1_000_000_000 + 1;
  const scope = control ? Scope.Control : changes.retrySessionId ? Scope.Task : changes.retryFiles ? Scope.Files : Scope.Connection;
  const sessionId = typeof changes.retrySessionId === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(changes.retrySessionId) ? changes.retrySessionId : null;
  const write = (stage: Stage, result?: RemoteSettingsState): void => {
    try {
      const now = Date.now();
      if (now < windowStarted || now - windowStarted >= 60000) { windowStarted = now; attempts = 0; }
      if (attempts >= 40) return;
      attempts++;
      window.electron?.log?.fromRenderer?.('debug', control ? 'RemoteControl' : 'RemoteSyncRetry', JSON.stringify({
        request, scope, stage,
        ...(control ? { requested: changes.remoteControlEnabled, applied: result?.remoteControlEnabled } : { sessionId }),
        ...(result ? { accountChanged: result.accountEpoch !== changes.expectedAccountEpoch, initializationFailed: !!result.initializationFailure } : {}) }));
    } catch { /* Optional logging and older preload versions must not affect configuration. */ }
  };
  write(Stage.Requested);
  try {
    const result = await api.configure(changes);
    write(Stage.Response, result);
    return result;
  } catch (error) {
    write(Stage.Failed);
    throw error;
  }
}
