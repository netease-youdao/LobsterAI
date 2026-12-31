import { DesktopStopTiming } from '@shared/cowork/desktopStop';
import type { AccountSwitchSession } from '@shared/enterpriseAccount/types';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { runAccountSwitch, SwitchStep } from './accountSwitch';
import { authService } from './auth';
import { coworkService } from './cowork';

vi.mock('./auth', () => ({ authService: { login: vi.fn(), exchangeSwitchTicket: vi.fn() } }));
vi.mock('./cowork', () => ({ coworkService: { stopSessionForSwitch: vi.fn() } }));

const target = { browser: false, enterpriseId: 8 } as const;
const a = { sessionId: 'a', target: { runId: 'r1' } };
const b = { sessionId: 'b', target: { userMessageId: 'm1' } };
function setup(sessions: AccountSwitchSession[]) {
  const getSwitchSessions = vi.fn(async (): Promise<AccountSwitchSession[] | null> => sessions);
  const prepareSwitch = vi.fn().mockResolvedValue({ success: true, code: 'ticket' });
  vi.stubGlobal('window', { electron: { enterpriseAccount: { getSwitchSessions, prepareSwitch } } });
  const update = vi.fn();
  const run = (confirmed: AccountSwitchSession[] = []) => runAccountSwitch(target, confirmed, () => true, update);
  return { getSwitchSessions, prepareSwitch, run, update };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('personal and team switch', () => {
  test('asks before stopping and does not touch a new task that started during authorization', async () => {
    const { run, update, prepareSwitch, getSwitchSessions } = setup([a]);
    await run();
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Confirm, sessions: [a] });
    expect(prepareSwitch).not.toHaveBeenCalled();
    getSwitchSessions.mockResolvedValueOnce([a]).mockResolvedValueOnce([a, b]);
    await run([a]);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Confirm, sessions: [a, b] });
    expect(coworkService.stopSessionForSwitch).not.toHaveBeenCalled();
  });

  test('reconfirms when a new run replaces the approved turn in the same session', async () => {
    const { run, update, getSwitchSessions } = setup([a]);
    const next = { ...a, target: { runId: 'r2' } };
    getSwitchSessions.mockResolvedValueOnce([a]).mockResolvedValueOnce([next]);
    await run([a]);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Confirm, sessions: [next] });
    expect(coworkService.stopSessionForSwitch).not.toHaveBeenCalled();
  });

  test('does not switch when ownership cannot be checked', async () => {
    const { run, update, prepareSwitch, getSwitchSessions } = setup([]);
    getSwitchSessions.mockResolvedValueOnce(null);
    await run();
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.StopFailed });
    expect(prepareSwitch).not.toHaveBeenCalled();
  });

  test('returns control on timeout and ignores late stop results', async () => {
    vi.useFakeTimers();
    const { run, update } = setup([a]);
    let finish!: (value: boolean) => void;
    vi.mocked(coworkService.stopSessionForSwitch).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const waiting = run([a]);
    await vi.advanceTimersByTimeAsync(DesktopStopTiming.Recovery);
    await waiting;
    finish(true);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.StopFailed, sessions: [a] });
    expect(authService.exchangeSwitchTicket).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('old servers cannot cause a running task to stop', async () => {
    const { run, update, prepareSwitch } = setup([a]);
    prepareSwitch.mockResolvedValueOnce({ success: false, unavailable: true });
    await run([a]);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Unavailable });
    expect(coworkService.stopSessionForSwitch).not.toHaveBeenCalled();
    expect(authService.exchangeSwitchTicket).not.toHaveBeenCalled();
  });

  test('requires all tasks to stop before exchange', async () => {
    const { run, update } = setup([a, b]);
    vi.mocked(coworkService.stopSessionForSwitch).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await run([a, b]);
    expect(coworkService.stopSessionForSwitch).toHaveBeenCalledWith('a', a.target);
    expect(coworkService.stopSessionForSwitch).toHaveBeenCalledWith('b', b.target);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.StopFailed, sessions: [a, b] });
    expect(authService.exchangeSwitchTicket).not.toHaveBeenCalled();
  });

  test('requires new confirmation for work started while another task was stopping', async () => {
    const { run, update, getSwitchSessions } = setup([b]);
    getSwitchSessions.mockResolvedValueOnce([a]).mockResolvedValueOnce([a]);
    vi.mocked(coworkService.stopSessionForSwitch).mockResolvedValue(true);
    await run([a]);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Confirm, sessions: [b] });
    expect(coworkService.stopSessionForSwitch).toHaveBeenCalledTimes(1);
    expect(authService.exchangeSwitchTicket).not.toHaveBeenCalled();
  });

  test('successful stop followed by exchange failure is distinguishable from stop failure', async () => {
    const { run, update, getSwitchSessions } = setup([]);
    getSwitchSessions.mockResolvedValueOnce([a]).mockResolvedValueOnce([a]);
    vi.mocked(coworkService.stopSessionForSwitch).mockResolvedValue(true);
    vi.mocked(authService.exchangeSwitchTicket).mockResolvedValue(false);
    await run([a]);
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Failed, stopped: true });
    vi.mocked(authService.exchangeSwitchTicket).mockResolvedValue(true);
    await run();
    expect(update).toHaveBeenLastCalledWith({ step: SwitchStep.Done, stopped: false });
    expect(coworkService.stopSessionForSwitch).toHaveBeenCalledTimes(1);
  });

  test('ignores stale results and delegates browser login without issuing a ticket', async () => {
    const { prepareSwitch, update } = setup([]);
    await runAccountSwitch(target, [], () => false, update);
    expect(update).not.toHaveBeenCalled();
    await runAccountSwitch({ browser: true }, [], () => true, update);
    expect(prepareSwitch).not.toHaveBeenCalled();
    expect(authService.login).toHaveBeenCalledWith({ switchAccount: true });
  });
});
