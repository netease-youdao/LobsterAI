import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

const url = pathToFileURL(resolve('dsh-bundles/lobsterai-host/plugins/goal-round-context.mjs'));
const goal = { id: 'a', roundsStarted: 3 };
const ctx = { get: () => ({ get: () => goal }) };
const goalMessage = (round: number, goalId = goal.id) => ({
  type: 'user/message', data: { source: { kind: 'goal', goalId, round } },
});
const end = (kind: string) => ({ type: 'turn/end', data: { reason: { kind } } });
const closing = { source: { kind: 'tool-goal' }, content: [{ type: 'text', text: '<goal_complete>\n' }] };

describe('DSH goal progress context', () => {
  test('preserves reservation messages and limits the initial reminder to autonomous rounds', async () => {
    const { goalRoundReminder } = await import(url.href);
    const initial = Object.freeze(goalMessage(1).data);
    expect(await goalRoundReminder(ctx, {}, [initial])).toContain('file-tools-only');
    expect(await goalRoundReminder(ctx, {}, [{ ...closing, source: { kind: 'user' } }])).toBeUndefined();
  });

  test('grounds the closing summary in the driver count and records a paused round after restart', async () => {
    const { goalRoundReminder } = await import(url.href);
    const readEvents = vi.fn(async () => [
      goalMessage(1, 'another'), end('aborted'), goalMessage(1), end('completed'),
      goalMessage(2), end('aborted'), goalMessage(3),
    ]);
    const notice = await goalRoundReminder(ctx, { session: { seq: 700, readEvents } }, [closing]);
    expect(readEvents).toHaveBeenCalledWith(188);
    expect(notice).toContain('goal round 3');
    expect(notice).toContain('Interrupted rounds: 2.');
    expect(notice).not.toContain('Interrupted rounds: 1');
  });
});
