import { afterEach, expect, it, vi } from 'vitest';

import { RemoteConnectionSupervisor, RemoteRecoveryTrigger } from './remoteConnectionSupervisor';
import { RemoteSocketCloseReason } from './remoteNetworkProtocol';

afterEach(() => vi.useRealTimers());

function fixture() {
  vi.useFakeTimers();
  const wake = vi.fn(), canRecover = vi.fn(() => true), fail = vi.fn();
  const nextTick = vi.fn((): number | null => null);
  const supervisor = new RemoteConnectionSupervisor({ nextTick, wake, canRecover });
  const send = vi.fn((data: string) => { supervisor.pong(JSON.parse(data).id); });
  const live = { intervalMs: 25_000, expired: () => false, canConfirm: () => true, fail,
    socket: { readyState: WebSocket.OPEN, close: vi.fn(), send, addEventListener: vi.fn() } };
  supervisor.start(false);
  return { supervisor, wake, canRecover, nextTick, fail, live, send };
}

it('maintains one heartbeat and one watchdog across a simulated day with 96 socket rotations', () => {
  const { supervisor, wake, fail, live, send, canRecover } = fixture();
  for (let i = 0; i < 96; i++) {
    supervisor.connected({ ...live });
    supervisor.start(false);
    vi.advanceTimersByTime(15 * 60_000);
    expect(vi.getTimerCount()).toBe(2);
    supervisor.disconnect();
  }
  expect(send).toHaveBeenCalledTimes(96 * 36);
  expect(fail).not.toHaveBeenCalled();
  expect(wake).not.toHaveBeenCalled();
  expect(canRecover).not.toHaveBeenCalled();
  supervisor.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the negotiated cadence over a full day, including delayed replies', () => {
  const { supervisor, live, send, fail, wake } = fixture();
  send.mockImplementation(data => {
    const { id } = JSON.parse(data);
    setTimeout(() => supervisor.pong(id), 3500);
  });
  supervisor.connected({ ...live, intervalMs: 30_000 });
  vi.advanceTimersByTime(86_400_000 + 3500);
  expect(send).toHaveBeenCalledTimes(2880);
  expect(fail).not.toHaveBeenCalled();
  expect(wake).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(2);
  supervisor.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([0, 1])('accepts a late reply to either pending heartbeat (index %i) and caps extra frames across generations', index => {
  const { supervisor, live, send, fail } = fixture();
  send.mockImplementation(() => undefined);
  supervisor.connected({ ...live, intervalMs: 30_000 });
  vi.advanceTimersByTime(33_999);
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1001);
  expect(send).toHaveBeenCalledTimes(2);
  expect(supervisor.pong('stale')).toBe(false);
  expect(supervisor.pong(JSON.parse(send.mock.calls[index][0]).id)).toBe(true);
  vi.advanceTimersByTime(6000);
  expect(fail).not.toHaveBeenCalled();
  supervisor.connected({ ...live, intervalMs: 30_000 });
  vi.advanceTimersByTime(290_000);
  expect(send).toHaveBeenCalledTimes(11);
  expect(fail).not.toHaveBeenCalled();
  vi.advanceTimersByTime(20_000);
  expect(send).toHaveBeenCalledTimes(13);
  expect(fail).toHaveBeenCalledExactlyOnceWith(RemoteSocketCloseReason.HeartbeatUnanswered);
  supervisor.stop();
});

it('cancels early failure on inbound activity but requires a pong after an explicit wake', () => {
  const { supervisor, live, send, fail } = fixture();
  send.mockImplementation(() => undefined);
  supervisor.connected(live);
  vi.advanceTimersByTime(26_000);
  supervisor.inbound();
  vi.advanceTimersByTime(10_000);
  expect(send).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  supervisor.networkRestored();
  supervisor.inbound();
  vi.advanceTimersByTime(8000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(fail).toHaveBeenCalledExactlyOnceWith(RemoteSocketCloseReason.HeartbeatTimeout);
  supervisor.stop();
});

it.each([26_000, 31_000])('cancels a pending silence check on rotation or shutdown at %i', ms => {
  const { supervisor, live, send, fail } = fixture();
  send.mockImplementation(() => undefined);
  supervisor.connected(live);
  vi.advanceTimersByTime(ms);
  supervisor.connected({ ...live });
  vi.advanceTimersByTime(10_000);
  expect(fail).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(ms === 26_000 ? 1 : 2);
  supervisor.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('honors a backoff set between the periodic ping, confirmation and replacement', () => {
  const { supervisor, live, send, fail } = fixture();
  const canConfirm = vi.fn(() => true);
  send.mockImplementation(() => undefined);
  supervisor.connected({ ...live, canConfirm });
  vi.advanceTimersByTime(26_000);
  canConfirm.mockReturnValue(false);
  vi.advanceTimersByTime(15_000);
  expect(send).toHaveBeenCalledOnce();
  canConfirm.mockReturnValue(true);
  vi.advanceTimersByTime(15_000);
  expect(send).toHaveBeenCalledTimes(3);
  canConfirm.mockReturnValue(false);
  vi.advanceTimersByTime(10_000);
  expect(fail).not.toHaveBeenCalled();
  supervisor.stop();
});

it('does not interrupt active work, ignores early deadlines and only wakes eligible accounts', () => {
  const { supervisor, wake, canRecover, nextTick } = fixture();
  vi.advanceTimersByTime(60_000);
  const due = Date.now() + 9000;
  nextTick.mockReturnValue(due);
  vi.advanceTimersByTime(10_000);
  expect(canRecover).not.toHaveBeenCalled();
  canRecover.mockReturnValueOnce(false);
  vi.advanceTimersByTime(10_000);
  expect(wake).not.toHaveBeenCalled();
  vi.advanceTimersByTime(10_000);
  expect(wake).toHaveBeenCalledExactlyOnceWith(RemoteRecoveryTrigger.MissedTick);
  supervisor.stop();
});

it('cancels a pending probe on rotation, and drops all events after shutdown', () => {
  const { supervisor, wake, live, fail, send } = fixture();
  supervisor.connected(live);
  send.mockImplementationOnce(() => undefined);
  supervisor.networkRestored();
  supervisor.connected({ ...live });
  vi.advanceTimersByTime(10_000);
  expect(fail).not.toHaveBeenCalled();
  send.mockImplementationOnce(() => { throw new Error('unavailable'); });
  supervisor.networkRestored();
  expect(fail).toHaveBeenCalledExactlyOnceWith(RemoteSocketCloseReason.HeartbeatFailed);
  supervisor.stop();
  supervisor.networkRestored();
  vi.advanceTimersByTime(90_000);
  expect(wake).not.toHaveBeenCalled();
  expect(fail).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
