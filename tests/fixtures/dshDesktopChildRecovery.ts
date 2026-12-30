import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { vi } from 'vitest';

const { remoteTurnOperation } = await import(
  pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-turn.mjs')).href
);
const sessionId = 'session-browser';
const requestId = 'desktop-original';
const params = { sessionId, requestId };
const target = { ...params, confirmChildren: { turn: 2 } };
const content = (text: string) => [{ type: 'text', text }];
const input = { id: 'root', role: 'user', source: { kind: 'user', rpcId: requestId }, content: content('Original request marker') };
const relay = { role: 'user', id: 'relay', content: content('Child reply'), source: { kind: 'agent-message', senderSessionId: 'child', form: 'relay' } };
const notice = { role: 'user', id: 'notice', content: content('Child finished'),
  source: { kind: 'subagent-settled', senderSessionId: 'child', form: 'notice', stopReason: 'completed' } };
const task = { ...relay, id: 'task', source: { ...relay.source, senderSessionId: sessionId } };
const row = (type: string, data: object) => ({ type, data });
const catalog = row('subagent/catalog', { childId: 'child', childCreatedAt: 1000, mode: 'continuable', name: 'expert', label: 'Expert', version: 3 });
const start = (turn: number) => row('turn/start', { turn });
const end = (turn: number) => row('turn/end', { turn, reason: { kind: 'completed' } });
const abort = row('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } });
const user = (item: object) => row('user/message', item);
const queue = (inserted: object[], removedCount = 0, target = 'next-turn', start = 0) =>
  row('agent/inbox/spliced', { target, inserted, removedCount, start });
const prefix = [queue([input]), start(2), queue([], 1), row('step/start', { turn: 2, step: 1 }), user(input)];
const returns = [queue([relay], 0, 'next-step'), queue([notice], 0, 'next-step', 1)];
const stepEnd = row('step/end', { turn: 2, step: 1 });
const stopped = [start(1), end(1), ...prefix, catalog, ...returns, stepEnd, abort];
const delayed = [start(1), catalog, end(1), ...prefix, ...returns, queue([], 2, 'next-step'), user(relay), user(notice), stepEnd, end(2)];
const child = [row('subagent/descriptor', { version: 3, provider: 'spawn', mode: 'continuable', name: 'expert', label: 'Expert' }),
  queue([task]), start(1), queue([], 1), row('step/start', { turn: 1, step: 1 }), user(task), row('step/end', { turn: 1, step: 1 }), end(1)];
const stamp = (event: ReturnType<typeof row>, seq: number) => ({
  ...event, seq, time: 1000 + seq, ...(event.type === 'user/message' ? { surfaceOp: 'append' } : {}),
});

function fixture(rows = stopped, live = false, childRows = child) {
  const events = rows.map(stamp);
  const childEvents = childRows.map(stamp);
  const header = { id: 'child', createdAt: 1000, origin: 'subagent', parentSession: sessionId };
  const append = vi.fn(async (changes: typeof events) => { events.push(...changes); });
  const flush = vi.fn(async () => true);
  const childHandle = { id: 'child', access: 'write', header, inheritedEventCount: 0,
    read: vi.fn(async () => ({ events: childEvents.slice() })), close: vi.fn() };
  const handle = { ...childHandle, id: sessionId, state: {} as Record<string, unknown>, append, flush,
    read: vi.fn(async () => ({ events: events.slice() })), close: vi.fn() };
  const open = vi.fn(async (id: string) => id === sessionId ? handle : childHandle);
  const nextStep: object[] = rows.includes(abort) ? [relay, notice] : [];
  const splice = vi.fn((target: string, start: number, removedCount: number, inserted: object[]) => {
    events.push(stamp(row('agent/inbox/spliced', { target, start, inserted, removedCount, outcome: 'canceled' }), events.length));
    nextStep.splice(start, removedCount);
  });
  const parent = { status: 'idle', runMaintenance: (job: (signal: AbortSignal) => unknown) => job(new AbortController().signal),
    session: { snapshotEvents: () => events.slice(), inheritedEventCount: 0, get seq() { return events.length; } },
    inbox: { nextStep, nextTurn: [], get hasPending() { return nextStep.length > 0; }, splice } };
  const agent = { status: 'idle', session: { header, snapshotEvents: () => childEvents.slice(), inheritedEventCount: 0,
    get seq() { return childEvents.length; } }, inbox: { hasPending: false } };
  const agents = new Map<string, unknown>(live ? [[sessionId, parent], ['child', agent]] : []);
  const services = { agents, sessions: { flush, get: () => undefined }, sessionPersistence: { open } };
  const ctx = { get: (key: keyof typeof services) => services[key] };
  const confirm = (cancel = true) => remoteTurnOperation(ctx, target, cancel, true);
  const observe = () => remoteTurnOperation(ctx, params, false);
  return { ctx, events, childEvents, header, agent, parent, agents, append, flush, splice, handle, childHandle, open, confirm, observe };
}

// The first child settled in turn 1. A sibling created in turn 2 wakes it
// without a send_message call in the parent's own journal.
export function siblingReplyFixture() {
  const firstEnd = { ...notice, id: 'first-end' };
  const siblingId = 'sibling';
  const siblingCatalog = row(catalog.type, { ...catalog.data, childId: siblingId, name: siblingId });
  const siblingEnd = { ...notice, id: 'sibling-end', source: { ...notice.source, senderSessionId: siblingId } };
  const f = fixture([
    start(1), catalog, queue([firstEnd]), queue([], 1), user(firstEnd), end(1),
    ...prefix, siblingCatalog, queue([siblingEnd, relay, notice], 0, 'next-step'), queue([], 3, 'next-step'),
    user(siblingEnd), user(relay), user(notice), stepEnd, end(2),
  ], true);
  const { agent: sibling } = fixture();
  sibling.session.header.id = siblingId;
  f.agents.set(siblingId, sibling);
  return { ...f, sibling };
}

// The older child wakes during the request. The newly catalogued sibling
// only posts its settlement after the shared turn has already closed.
export function lateSettlementFixture(live = true) {
  const first = { ...notice, id: 'first-end' };
  const siblingId = 'sibling';
  const second = row(catalog.type, { ...catalog.data, childId: siblingId, name: siblingId });
  const wake = { ...notice, id: 'wake', source: { ...notice.source, senderSessionId: siblingId } };
  const f = fixture([
    start(1), catalog, queue([first]), queue([], 1), user(first), end(1),
    ...prefix, second, queue([notice], 0, 'next-step'), queue([], 1, 'next-step'), user(notice), stepEnd, end(2),
    queue([wake]), start(3), queue([], 1), user(wake), end(3),
  ], live);
  const { agent: sibling, childHandle, childEvents: siblingEvents } = fixture();
  sibling.session.header.id = childHandle.id = siblingId;
  if (live) f.agents.set(siblingId, sibling);
  else f.open.mockImplementation(async (id: string) => id === sessionId ? f.handle : id === siblingId ? childHandle : f.childHandle);
  return { ...f, sibling, siblingEvents, wake };
}

export { abort, catalog, child, delayed, end, fixture, input, notice, params, prefix, queue, relay, remoteTurnOperation, row, sessionId, stamp, start, stopped, target, task, user };
