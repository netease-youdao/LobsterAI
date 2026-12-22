import { ipcMain } from 'electron';
import { expect, it, vi } from 'vitest';

import { AgentId, DefaultAgentProfile } from '../../../shared/agent/constants';
import { CoworkIpcChannel, SubagentRunStatusValue } from '../../../shared/cowork/constants';
import { t } from '../../i18n';
import { type CoworkSubagentHandlerDeps, registerCoworkSubagentHandlers } from './handlers';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }));

it('matches visible display names before limiting results and ignores caller-supplied agent scope', async () => {
  const searchCrossAgentSubagentRuns = vi.fn(() => []);
  vi.mocked(ipcMain.handle).mockClear();
  registerCoworkSubagentHandlers({
    canViewAgent: (id: string) => id !== 'hidden',
    listVisibleAgents: () => [
      { id: AgentId.Main, name: DefaultAgentProfile.Name },
      { id: 'review', name: 'Review Bot' },
      { id: 'hidden', name: 'Review Bot' },
    ],
    owner: () => null,
    getSubagentSessions: () => ({ searchCrossAgentSubagentRuns }),
  } as unknown as CoworkSubagentHandlerDeps);
  const handle = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === CoworkIpcChannel.SubagentSearch)![1];
  const invoke = (query: string) => handle({} as Electron.IpcMainInvokeEvent, {
    query, limit: 25, status: SubagentRunStatusValue.Running, updatedSince: 10,
    allowedAgentIds: ['hidden'], matchingAgentIds: ['hidden'],
  });
  await invoke('  rEvIeW ');
  expect(searchCrossAgentSubagentRuns).toHaveBeenLastCalledWith('rEvIeW', 25, null, [AgentId.Main, 'review'], {
    matchingAgentIds: ['review'], status: SubagentRunStatusValue.Running, updatedSince: 10,
  });
  const mainName = t('defaultAgentDisplayName');
  await invoke(mainName);
  expect(searchCrossAgentSubagentRuns).toHaveBeenLastCalledWith(mainName, 25, null, [AgentId.Main, 'review'],
    expect.objectContaining({ matchingAgentIds: [AgentId.Main] }));
});

it('returns a structured list failure before a foreign read and after a pending read changes account', async () => {
  vi.mocked(ipcMain.handle).mockClear();
  let epoch = 1;
  let allowed = false;
  const listSubagentRuns = vi.fn(async () => { epoch++; return [{ id: 'private' }]; });
  registerCoworkSubagentHandlers({
    captureAccount: () => { const start = epoch; return () => start === epoch; },
    canRead: () => allowed,
    getSubagentSessions: () => ({ listSubagentRuns }),
  } as unknown as CoworkSubagentHandlerDeps);
  const handle = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === CoworkIpcChannel.SubagentList)![1];
  const invoke = () => handle({} as Electron.IpcMainInvokeEvent, { parentSessionId: 'parent' });
  await expect(invoke()).resolves.toEqual({ success: false, error: expect.any(String) });
  expect(listSubagentRuns).not.toHaveBeenCalled();
  allowed = true;
  await expect(invoke()).resolves.toEqual({ success: false, error: expect.any(String) });
  expect(listSubagentRuns).toHaveBeenCalledOnce();
});
