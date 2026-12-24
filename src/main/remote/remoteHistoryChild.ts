import { type ChildProcess, fork, type ForkOptions } from 'child_process';

export const RemoteHistoryCommand = { Job: 'remote.history.job' } as const;

/** The guard watches fd 4 for the exact parent lifetime, including while SQLite blocks. */
export function forkRemoteHistoryChild(workerPath: string, guardPath: string, memoryMb: number): ChildProcess {
  return fork(workerPath, [], historyChildOptions(guardPath, memoryMb));
}

export function historyChildOptions(guardPath: string, memoryMb: number): ForkOptions {
  return {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    execArgv: [`--max-old-space-size=${memoryMb}`, '--require', guardPath],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'overlapped'], serialization: 'json',
    windowsHide: true,
  };
}
