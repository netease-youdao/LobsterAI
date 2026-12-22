import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

const plugin = (name: string) => import(pathToFileURL(resolve('dsh-bundles/lobsterai-host/plugins', name + '.mjs')).href);
const { interruptedTurnNotice, needsInterruptedTurnNotice } = await plugin('interrupted-turn-context');
const { inspectRemoteTurn } = await plugin('remote-turn');

const Event = {
  Start: 'turn/start', End: 'turn/end', User: 'user/message', Attempt: 'assistant/attempt',
  Inbox: 'agent/inbox/spliced', Receipt: 'plugin:lobsterai/passive-context',
} as const;
const Role = { User: 'user', Assistant: 'assistant', Tool: 'tool' } as const;
const stopped = { kind: 'aborted', reason: { kind: Role.User } };
const interrupted = { kind: 'interrupted' };
const input = (id: string) => ({ id, role: Role.User, source: { kind: Role.User, rpcId: id } });
const prior = input('desktop-steer-previous');
const current = input('desktop-current');
const bound = { coworkSessionId: 'local', requestId: current.id };
const step = { turn: 2, step: 1, messages: [current] };
const event = (type: string, data: object) => ({ type, data });

function history(reason: object, tail: object = prior, padding = 0) {
  const events = [
    event(Event.Start, { turn: 1 }),
    event(Event.User, prior),
    event(Event.Attempt, { turn: 1, step: 2 }),
    ...Array.from({ length: padding }, () => event('plugin:record', {})),
    event(Event.End, { turn: 1, reason }),
    event(Event.Start, { turn: 2 }),
  ];
  return {
    seq: events.length, inheritedEventCount: 0,
    deriveMessages: () => [tail, { role: Role.User, source: { kind: 'runtime-context' } }],
    readEvents: vi.fn(async (from: number, to: number) => events.slice(from, to)),
  };
}

describe('desktop model input after an unanswered request', () => {
  test.each([stopped, interrupted])('separates a new prompt from a $kind turn across journal pages', async reason => {
    const session = history(reason, prior, 40);
    expect(await needsInterruptedTurnNotice(session, bound, step)).toBe(true);
    expect(session.readEvents).toHaveBeenCalledTimes(2);
    expect(await needsInterruptedTurnNotice({ ...session, inheritedEventCount: 2 }, bound, step)).toBe(false);
  });

  test.each([{ kind: 'completed' }, { kind: 'error' }, { kind: 'max-tokens' },
    { kind: 'aborted', reason: { kind: 'dispose' } }])('ignores other endings including $kind', async reason => {
    expect(await needsInterruptedTurnNotice(history(reason), bound, step)).toBe(false);
  });

  test('does not relabel answers, tool results, or a different projected prompt', async () => {
    for (const tail of [{ role: Role.Assistant }, { role: Role.Tool }, input('desktop-other'), input('remote')]) {
      expect(await needsInterruptedTurnNotice(history(stopped, tail), bound, step)).toBe(false);
    }
  });

  test('does not affect a live steer, stale binding, remote command, noninteractive session or child', async () => {
    const session = history(interrupted);
    for (const override of [{ requestId: 'other' }, { remoteRequestId: 'remote' },
      { remoteAllowedAgentIds: [] }, { userQuestionsDisabled: true }]) {
      expect(await needsInterruptedTurnNotice(session, { ...bound, ...override }, step)).toBe(false);
    }
    expect(await needsInterruptedTurnNotice(session, bound, { ...step, step: 2 })).toBe(false);
    expect(await needsInterruptedTurnNotice(session, bound, { ...step, messages: [] })).toBe(false);
    expect(await needsInterruptedTurnNotice({ ...session, header: { origin: 'subagent' } }, bound, step)).toBe(false);
    expect(session.readEvents).not.toHaveBeenCalled();
  });

  test('only the attested, exact step notice preserves stop authority', () => {
    const notice = { ...interruptedTurnNotice, role: Role.User, id: 'notice' };
    const proof = { ...event(Event.Receipt, { id: notice.id, kind: notice.source.kind }), ignorable: true };
    const inbox = { target: 'next-turn', start: 0 };
    const inspect = (message: object, receipts: object[]) => inspectRemoteTurn([
      event(Event.Inbox, { ...inbox, inserted: [current], removedCount: 0 }),
      event(Event.Start, { turn: 1 }),
      event(Event.Inbox, { ...inbox, inserted: [], removedCount: 1 }),
      ...receipts, event(Event.User, message), event(Event.User, current),
    ].map((row, seq) => ({ ...row, seq })), 0, current.id);
    expect(inspect(notice, [proof]).canCancel).toBe(true);
    expect(inspect(notice, []).canCancel).toBe(false);
    expect(inspect({ ...notice, content: [{ type: 'text', text: 'unrelated input' }] }, [proof]).canCancel).toBe(false);
    expect(inspect({ ...notice, source: { ...notice.source, rpcId: 'other' } }, [proof]).canCancel).toBe(false);
  });
});
