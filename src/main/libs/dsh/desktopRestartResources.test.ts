import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { expect, test, vi } from 'vitest';

import type { SupervisedProcess } from '../supervisedProcess';
import { privateHostGroups, readWindowsProcessTable, remainingResources, windowsCommandsExited } from './desktopRestartResources';

const host = { pid: 101, parent: process.pid, group: 90, birth: '639336951280000000' };
const shell = { pid: 120, parent: host.pid, group: 120, birth: '639336951280000020' };
const child = { ...shell, pid: 121, parent: shell.pid };
const foreign = { ...shell, pid: 130, parent: 100, group: 130 };

test('only descendants of the witnessed service can be considered for recovery', () => {
  const rows = [foreign, host, child, shell];
  const captured = privateHostGroups(rows, host.pid);
  expect(captured).toContainEqual(child);
  expect(captured).toContainEqual(shell);
  expect(captured).not.toContainEqual(foreign);
  expect(() => privateHostGroups(rows, foreign.pid)).toThrow();
  expect(remainingResources(captured, [foreign])).toEqual([]);
  expect(remainingResources(captured, [{ ...child, parent: 1 }])).toEqual([child]);
});

test('Windows excludes stale parent IDs at each generation without rounding ticks', () => {
  const beforeHost = { ...shell, pid: 151, birth: '639336951279999990' };
  const beforeShell = { ...child, pid: 152, birth: '639336951280000010' };
  const unrelated = { ...child, parent: beforeShell.pid, pid: 153 };
  const rows = [child, beforeHost, beforeShell, unrelated, shell, host];
  expect(privateHostGroups(rows, host.pid, true)).toEqual([child, shell]);
  expect(() => privateHostGroups([{ ...child, birth: 'invalid' }, host, shell], host.pid, true)).toThrow();
});

test('Windows fast exit check requires ESRCH for every member and sends no signal', () => {
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
  });
  try {
    expect(windowsCommandsExited([shell, child])).toBe(true);
    expect(probe.mock.calls).toEqual([[shell.pid, 0], [child.pid, 0]]);
    probe.mockReturnValueOnce(true);
    expect(windowsCommandsExited([shell])).toBe(false);
    probe.mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    expect(windowsCommandsExited([shell])).toBe(false);
  } finally {
    probe.mockRestore();
  }
});

test.skipIf(process.platform === 'win32')('shared groups and reused PIDs cannot authorize a process signal', () => {
  const shared = { ...shell, group: host.group };
  expect(privateHostGroups([host, shared], host.pid)).toEqual([]);
  expect(() => remainingResources([shell], [{ ...shell, birth: 'later' }])).toThrow();
});

function queryProcess() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), closed: false, kill: vi.fn(),
  }) as unknown as SupervisedProcess;
}

test.each([
  ['120 101 0 123456\r\nEND\r\n', 0, true],
  ['120 101 0 123456\r\n', 0, false],
  ['120 101 0 123456\r\nEND\r\n', 1, false],
  ['120 101\r\nEND\r\n', 0, false],
  ['END\r\n', 0, false],
] as const)('only a complete successful Windows query is exit evidence (%s, %s)', async (body, code, accepted) => {
  const query = queryProcess();
  const result = readWindowsProcessTable(query);
  query.closed = true;
  query.emit('exit', code);
  // The worker can finish before the last message on its stdout port.
  (query.stdout as PassThrough).end(body);
  if (accepted) await expect(result).resolves.toBe('120 101 0 123456');
  else await expect(result).rejects.toThrow('Incomplete Windows process table');
  expect(query.kill).not.toHaveBeenCalled();
});

test('a stalled Windows inspection kills only the helper and cannot authorize a restart', async () => {
  const query = queryProcess();
  await expect(readWindowsProcessTable(query, 20)).rejects.toMatchObject({ name: 'AbortError' });
  expect(query.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  (query.stdout as PassThrough).end();
});
