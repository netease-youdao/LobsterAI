import { describe, expect, test, vi } from 'vitest';

import { SubagentSessionStatus } from '../../types/cowork';
import { watchSessionSubagents } from './useSessionSubagents';

const sessionId = 'parent';
const run = { id: 'child', agentId: null, task: null, label: null, sessionKey: null,
  createdAt: 1, endedAt: null, status: SubagentSessionStatus.Running };

function fixture() {
  const visibility = Object.assign(new EventTarget(), { hidden: false });
  const publish = vi.fn();
  const unsubscribe = vi.fn();
  const list = vi.fn(async (_id: string) => ({ success: true, runs: [run] }));
  let changed!: (event: { parentSessionId: string; agentIds: string[] }) => void;
  const watcher = watchSessionSubagents(sessionId, {
    listSubagentSessions: list,
    onSubagentsChanged: callback => { changed = callback; return unsubscribe; },
  }, publish, visibility);
  return { watcher, list, publish, visibility, unsubscribe,
    notify: (id = sessionId) => changed({ parentSessionId: id, agentIds: [] }) };
}

describe('session subagent refresh', () => {
  test('coalesces a burst of catalog changes and ignores other parents and overlapping ticks', async () => {
    const f = fixture();
    f.notify('other');
    for (let i = 0; i < 20; i++) f.watcher.poll();
    await Promise.resolve();
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.publish).toHaveBeenCalledWith([{ ...run, parentSessionId: sessionId }]);
    for (let i = 0; i < 20; i++) f.notify();
    expect(f.list).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.list).toHaveBeenCalledTimes(3);
    f.watcher.dispose();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  });

  test('defers hidden updates and discards late replies after switching sessions', async () => {
    const f = fixture();
    await Promise.resolve();
    f.visibility.hidden = true;
    f.notify();
    f.watcher.poll();
    expect(f.list).toHaveBeenCalledTimes(1);
    f.visibility.hidden = false;
    f.visibility.dispatchEvent(new Event('visibilitychange'));
    expect(f.list).toHaveBeenCalledTimes(2);
    f.notify();
    f.watcher.dispose();
    await Promise.resolve();
    expect(f.list).toHaveBeenCalledTimes(2);
    expect(f.publish).toHaveBeenCalledTimes(1);
  });
});
