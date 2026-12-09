import { collectRemoteDisplayHealth, RemoteDisplayHealthDetail, RemoteDisplayHealthFailure, type RemoteDisplayHealthInput, type RemoteDisplayHealthResult, RemoteDisplayHealthStatus } from './remoteDisplayHealth';
import { collectOwnershipContentSync, type OwnershipContentSyncInput } from './remoteOwnershipContentSync';

const DATA_VERSION_RETRY_DELAY_MS = 25;

async function runDisplayHealth(input: RemoteDisplayHealthInput): Promise<RemoteDisplayHealthResult> {
  const first = collectRemoteDisplayHealth(input);
  if (first.status !== RemoteDisplayHealthStatus.Unknown
    || first.reason !== RemoteDisplayHealthFailure.Inconsistent
    || first.detail !== RemoteDisplayHealthDetail.DataVersionChanged) {
    return first;
  }
  await new Promise(resolve => setTimeout(resolve, DATA_VERSION_RETRY_DELAY_MS));
  return collectRemoteDisplayHealth(input);
}

// This process has no writer, network or credential API. Its supervisor owns the hard deadline.
process.once('message', (request: { type?: string; jobId?: string; input?: RemoteDisplayHealthInput | OwnershipContentSyncInput }) => {
  const jobId = request.jobId;
  if (request.type !== 'remote.history.job' || typeof jobId !== 'string' || !/^[a-f0-9-]{36}$/u.test(jobId) || !request.input) {
    process.send?.({ jobId, error: RemoteDisplayHealthFailure.Unavailable }, () => process.exit(1));
    return;
  }
  void (async () => {
    try {
      const result = 'contentTaskId' in request.input ? collectOwnershipContentSync(request.input) : await runDisplayHealth(request.input);
      process.send?.({ jobId, result }, () => process.exit(0));
    } catch {
      process.send?.({ jobId, result: { status: RemoteDisplayHealthStatus.Unknown, observedAt: Date.now(), reason: RemoteDisplayHealthFailure.Unavailable } }, () => process.exit(1));
    }
  })();
});
