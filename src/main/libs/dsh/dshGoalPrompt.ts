import { AsyncLocalStorage } from 'node:async_hooks';

const goalSession = new AsyncLocalStorage<string>();
const pending = new Map<string, number>();

/** Native goal commands have no prompt RPC receipt. Their events must not allocate or settle a prompt run. */
export function inLocalGoalCommand(sessionId: string): boolean {
  return goalSession.getStore() === sessionId;
}

export function preparingLocalGoalCommand(sessionId: string): boolean {
  return pending.has(sessionId);
}

export async function withLocalGoalCommand<T>(sessionId: string, command: string, work: () => Promise<T>): Promise<T> {
  if (!isGoalCommandPrompt(command)) return work();
  pending.set(sessionId, (pending.get(sessionId) ?? 0) + 1);
  try { return await goalSession.run(sessionId, work); }
  finally {
    const remaining = (pending.get(sessionId) ?? 1) - 1;
    if (remaining) pending.set(sessionId, remaining);
    else pending.delete(sessionId);
  }
}

export function isGoalCommandPrompt(prompt: string): boolean {
  return /^\/goal(?=$|\s)/i.test(prompt.trim());
}
