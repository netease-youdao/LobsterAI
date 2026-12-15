import { collectRemoteDisplayHealth, RemoteDisplayHealthDetail, RemoteDisplayHealthFailure, type RemoteDisplayHealthInput, type RemoteDisplayHealthResult, RemoteDisplayHealthStatus } from './remoteDisplayHealth';
import { RemoteHistoryCommand } from './remoteHistoryChild';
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
let busy = false;
process.on('message', (request: { type?: string; jobId?: string; keepAlive?: boolean; input?: RemoteDisplayHealthInput | OwnershipContentSyncInput }) => {
  const { jobId, input } = request;
  if (busy || request.type !== RemoteHistoryCommand.Job || typeof jobId !== 'string' || !/^[a-f0-9-]{36}$/u.test(jobId) || !input) {
    process.send?.({ jobId, error: RemoteDisplayHealthFailure.Unavailable }, () => process.exit(1));
    return;
  }
  busy = true;
  void (async () => {
    try {
      // Each collector closes all handles before returning, even for an unknown result.
      const result = 'contentTaskId' in input ? collectOwnershipContentSync(input) : await runDisplayHealth(input);
      busy = false;
      process.send?.({ jobId, result }, error => {
        if (error || !request.keepAlive) process.exit(error ? 1 : 0);
      });
    } catch {
      process.send?.({ jobId, result: { status: RemoteDisplayHealthStatus.Unknown, observedAt: Date.now(), reason: RemoteDisplayHealthFailure.Unavailable } }, () => process.exit(1));
    }
  })();
});
