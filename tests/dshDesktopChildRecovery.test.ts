import { expect, test } from 'vitest';

import { DshRemoteTurnStatus as Status } from '../src/main/libs/dsh/dshRemoteTurnEvidence';
import { DshRemoteTurnUnknownReason } from '../src/shared/dshEngine/hostConstants';
import {
  abort, catalog, child, delayed, end, fixture, input, notice, params, prefix, queue, relay,
  remoteTurnOperation, row, sessionId, siblingReplyFixture, stamp, start, stopped, stoppedWithoutReply, target, task, user,
} from './fixtures/dshDesktopChildRecovery';

for (const live of [true, false]) {
  test(`only an explicit desktop stop can discard a settled local relay and notice once (live=${live})`, async () => {
    const f = fixture(stopped, live);
    expect(await f.observe()).toMatchObject({ hasActiveRun: true });
    await remoteTurnOperation(f.ctx, target, true);
    expect(await remoteTurnOperation(f.ctx, params, true, true)).toMatchObject({ canFinalizeChildren: true, turn: 2 });
    expect(f.events).toHaveLength(stopped.length);
    expect(await f.confirm()).toMatchObject({ status: Status.Cancelled, turn: 2, hasActiveRun: false });
    await f.confirm();
    expect(await f.observe()).toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
    expect(f.events).toHaveLength(stopped.length + 1);
    expect(f.events.at(-1)?.data).toEqual({ target: 'next-step', start: 0, inserted: [], removedCount: 2, outcome: 'canceled' });
    expect(live ? f.splice : f.append).toHaveBeenCalledOnce();
    expect(f.flush).toHaveBeenCalledOnce();
  });

  test(`a delayed internal reply can prove inactivity without attributing success or modifying history (live=${live})`, async () => {
    const f = fixture(delayed, live);
    expect(await f.observe()).toMatchObject({ status: Status.Unknown, hasActiveRun: false, foreignSourceKinds: ['agent-message', 'subagent-settled'] });
    expect(await f.confirm(false)).toMatchObject({ status: Status.Interrupted, turn: 2, hasActiveRun: false, idleChildrenConfirmed: true });
    expect(await f.observe()).toMatchObject({ status: Status.Unknown, canCancel: false });
    expect(f.events).toEqual(delayed.map(stamp));
    expect(f.append).not.toHaveBeenCalled();
    expect(f.splice).not.toHaveBeenCalled();
  });
}

test('a sibling reply requires both children to stay idle and grants only a desktop inactivity proof', async () => {
  const f = siblingReplyFixture();
  const original = structuredClone(f.events);
  const ambiguous = {
    status: Status.Unknown, unknownReason: DshRemoteTurnUnknownReason.AmbiguousChildren,
    hasActiveRun: false, foreignSourceKinds: [relay.source.kind, notice.source.kind],
  };
  expect(await f.observe()).toMatchObject(ambiguous);
  expect((await f.confirm(true)).status).toBe(Status.Unknown);
  expect((await remoteTurnOperation(f.ctx, target, false)).status).toBe(Status.Unknown);
  for (const agent of [f.agent, f.sibling]) {
    agent.status = Status.Running;
    expect((await f.confirm(false)).status).toBe(Status.Unknown);
    agent.status = 'idle';
  }
  f.flush.mockImplementationOnce(async () => {
    f.agent.status = Status.Running;
    return true;
  });
  expect((await f.confirm(false)).status).toBe(Status.Unknown);
  f.agent.status = 'idle';
  expect(await f.confirm(false)).toMatchObject({ status: Status.Interrupted, hasActiveRun: false, idleChildrenConfirmed: true });
  expect(await f.observe()).toMatchObject(ambiguous);
  expect(f.events).toEqual(original);
  expect(f.splice).not.toHaveBeenCalled();
});

test('both recovery paths fail closed on a busy, unverified or changed child or journal', async () => {
  for (const rows of [delayed, stopped, stoppedWithoutReply]) {
    for (const change of [
      f => { f.header.parentSession = 'other'; },
      f => { f.header.createdAt++; },
      f => { f.header.id = 'replaced'; },
      f => { f.childEvents.push(stamp(start(2), child.length)); },
      f => { f.childEvents.push(stamp(row('job/registered', { jobId: 'j' }), child.length)); },
      f => { f.childEvents.push(stamp(queue([task]), child.length)); },
      f => { f.events[0].seq = 5; },
      f => { f.handle.state.tornTruncateTo = 8; },
      f => { f.handle.access = 'read'; },
      f => { f.events.push(stamp(queue([input]), rows.length)); },
      f => { f.events.push(stamp(row('job/registered', { jobId: 'j' }), rows.length)); },
      f => { f.childHandle.read.mockImplementationOnce(async () => {
        f.agents.set(sessionId, f.parent);
        return { events: f.childEvents };
      }); },
    ] as Array<(f: ReturnType<typeof fixture>) => void>) {
      const f = fixture(rows);
      change(f);
      expect((await f.confirm(rows !== delayed)).status).toBe(Status.Unknown);
      expect(f.append).not.toHaveBeenCalled();
    }
  }
});

test('a child may wake a new turn before a delayed reply arrives, but each sender must still be idle', async () => {
  const wake = { ...notice, id: 'wake', source: { ...notice.source, senderSessionId: 'second' } };
  const second = row('subagent/catalog', { ...catalog.data, name: 'second', childId: 'second' });
  const f = fixture([start(1), catalog, end(1), ...prefix, second, end(2),
    queue([wake]), start(3), queue([], 1), user(wake), queue([relay, notice], 0, 'next-step'),
    queue([], 2, 'next-step'), user(relay), user(notice), end(3)], true);
  const sender = { ...f.agent, session: { ...f.agent.session, header: { ...f.header, id: 'second' } } };
  f.agents.set('second', sender);
  const confirm = () => remoteTurnOperation(f.ctx, { ...params, confirmChildren: { turn: 3 } }, false, true);
  expect(await f.observe()).toMatchObject({ status: Status.Unknown, hasActiveRun: false, turn: 3 });
  sender.status = Status.Running;
  expect((await confirm()).status).toBe(Status.Unknown);
  sender.status = 'idle';
  expect(await confirm()).toMatchObject({ status: Status.Interrupted, idleChildrenConfirmed: true, turn: 3 });
  expect(f.splice).not.toHaveBeenCalled();
});

test('never discard user, unpaired, unrecognized or changing inputs and never unblock another request', async () => {
  for (const message of [
    { ...relay, source: { ...relay.source, rpcId: 'foreign' } },
    { ...relay, source: { ...relay.source, senderSessionId: 'foreign' } },
    { ...relay, source: { ...relay.source, form: 'other' } },
    { ...relay, id: notice.id },
    { ...input, id: 'foreign', source: { ...input.source, rpcId: 'foreign' } },
  ]) {
    const pair = [queue([message, notice], 0, 'next-step')];
    const stop = fixture([...prefix, catalog, ...pair, abort]);
    await stop.confirm();
    expect(stop.append).not.toHaveBeenCalled();
    const idle = fixture([start(1), catalog, end(1), ...prefix, ...pair, queue([], 2, 'next-step'), user(message), user(notice), end(2)]);
    expect((await idle.confirm(false)).status).toBe(Status.Unknown);
  }
  const late = fixture(stopped, true);
  late.parent.inbox.nextStep[0] = { ...relay, content: ['changed'] };
  await late.confirm();
  expect(late.splice).not.toHaveBeenCalled();
  for (const rows of [
    [...delayed, start(3), end(3)],
    [...delayed.slice(0, -1), row('tool/call', { callId: 'pending', name: 'bash' }), end(2)],
    [...delayed.slice(0, -1), user(input), end(2)],
    delayed.map(event => event.data === input ? user({ ...input, content: relay.content }) : event),
    delayed.map(event => event.data === relay ? user({ ...relay, content: input.content }) : event),
    delayed.filter(event => event !== catalog),
    delayed.filter(event => event !== prefix.at(-1)),
    delayed.map(event => event === catalog ? row('subagent/catalog', { childId: 'child', mode: 'external' }) : event),
  ]) {
    expect((await fixture(rows).confirm(false)).status).toBe(Status.Unknown);
  }
});

test('a failed flush cannot release a stopped parent until a durable retry, even when its live inbox is empty', async () => {
  const f = fixture(stopped, true);
  f.flush.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
  expect((await f.confirm()).status).toBe(Status.Unknown);
  expect((await f.observe()).hasActiveRun).toBe(true);
  expect(await f.observe()).toMatchObject({ status: Status.Cancelled, hasActiveRun: false, childDiscardConfirmed: true });
  expect(f.flush).toHaveBeenCalledTimes(3);
  expect(f.splice).toHaveBeenCalledOnce();
});

test.each([true, false])('a child reactivating during flush blocks settlement (reply=%s)', async includeReply => {
  const f = fixture(includeReply ? stopped : stoppedWithoutReply, true);
  f.flush.mockImplementationOnce(async () => {
    f.agent.status = Status.Running;
    return true;
  });
  expect((await f.confirm()).status).toBe(Status.Unknown);
  expect((await f.observe()).hasActiveRun).toBe(true);
  expect((await remoteTurnOperation(f.ctx, params, true, true)).hasActiveRun).toBe(true);
  f.agent.status = 'idle';
  expect(await f.observe()).toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
  expect(f.splice).toHaveBeenCalledOnce();
});

test('rechecks a cold discard after a lost receipt without appending it twice', async () => {
  const f = fixture(stopped);
  await f.confirm();
  f.childEvents.push(stamp(start(2), child.length));
  expect((await f.observe()).hasActiveRun).toBe(true);
  f.childEvents.pop();
  f.events.push(stamp(row('job/registered', { jobId: 'new-job' }), f.events.length));
  expect((await f.observe()).hasActiveRun).toBe(true);
  f.events.push(stamp(row('job/settled', { jobId: 'new-job' }), f.events.length));
  expect(await f.observe()).toMatchObject({ status: Status.Cancelled, hasActiveRun: false });
  expect(f.append).toHaveBeenCalledOnce();
});

test('an occupied subagent slot prevents both read-only release and queue withdrawal', async () => {
  for (const rows of [stopped, delayed]) {
    const f = fixture(rows, true);
    const ctx = { get: (key: Parameters<typeof f.ctx.get>[0] | 'subagents') =>
      key === 'subagents' ? { capacityOf: () => ({ running: 1 }) } : f.ctx.get(key) };
    expect((await remoteTurnOperation(ctx, target, rows === stopped, true)).status).toBe(Status.Unknown);
    expect(f.splice).not.toHaveBeenCalled();
  }
});
