import { parentPort } from 'worker_threads';

import type { RemoteDisplayHealthInput } from './remoteDisplayHealth';
import { forkRemoteHistoryChild, RemoteHistoryCommand } from './remoteHistoryChild';
import type { OwnershipContentSyncInput } from './remoteOwnershipContentSync';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

export interface DisplayRequest {
  jobId: string;
  input: RemoteDisplayHealthInput | OwnershipContentSyncInput;
  deadline: number;
}
export type DisplayResponse = { workerPid: number } | { jobId: string; result: unknown };

// Windows can block synchronously in fork or kill. Only this thread owns the OS
// process. It starts with no account, database or task input and never opens SQLite.
const port = parentPort!;
const child = forkRemoteHistoryChild(remoteWorkerPath(RemoteWorkerFile.DisplayHealth),
  remoteWorkerPath(RemoteWorkerFile.HistoryGuard), 96);
let active: DisplayRequest | undefined;
let deadlineTimer: NodeJS.Timeout | undefined;
let stopping = false;

function stop(): void {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadlineTimer);
  if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

child.on('error', stop);
child.once('close', () => {
  clearTimeout(deadlineTimer);
  port.close();
});
port.once('close', stop);
port.on('message', (request: DisplayRequest | null) => {
  if (stopping) return;
  if (!request || active || request.deadline <= performance.now()) return stop();
  active = request;
  deadlineTimer = setTimeout(stop, Math.max(1, request.deadline - performance.now()));
  child.send({ type: RemoteHistoryCommand.Job, jobId: request.jobId, input: request.input, keepAlive: true },
    error => { if (error) stop(); });
});
child.on('message', (reply: { jobId?: string; error?: string; result?: unknown }) => {
  if (stopping) return;
  if (!active || !reply || reply.jobId !== active.jobId || reply.error || !Object.hasOwn(reply, 'result')) return stop();
  const limit = 'contentTaskId' in active.input ? 4096 : 64 * 1024;
  if (Buffer.byteLength(JSON.stringify(reply)) > limit) return stop();
  clearTimeout(deadlineTimer);
  active = undefined;
  port.postMessage({ jobId: reply.jobId, result: reply.result } satisfies DisplayResponse);
});
if (child.pid) port.postMessage({ workerPid: child.pid } satisfies DisplayResponse);
