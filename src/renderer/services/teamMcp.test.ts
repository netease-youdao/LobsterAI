import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TeamMcpRequest } from '../../shared/enterpriseAccount/mcpPolicy';
import { changeTeamMcp } from './teamMcp';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(), log: vi.fn(), state: {
    auth: { accountGeneration: 1 }, enterpriseAccount: { context: { enterpriseId: 1, memberId: 2 } },
  },
}));
vi.mock('../store', () => ({ store: { getState: () => mocks.state } }));
vi.mock('../features/enterpriseAccount/context', () => ({ refreshEnterpriseAccountContext: mocks.refresh }));
vi.mock('../features/enterpriseAccount/diagnostics', () => ({ logEnterpriseAccountDiagnostic: mocks.log }));

const request: TeamMcpRequest = {
  enterpriseId: 1, memberId: 2, enabled: true, apiKey: 'fixture-secret',
  connector: { id: 'docs', name: 'private-name', description: '', department: '',
    auth: 'apiKey', transport: 'http', url: 'https://private.example', header: 'X-API-Key' },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('team connector actions', () => {
  it('omits credentials, metadata and raw IPC errors from diagnostics', async () => {
    const team = vi.fn().mockRejectedValue(new Error(JSON.stringify(request)));
    vi.stubGlobal('window', { electron: { mcp: { team } } });
    expect((await changeTeamMcp(request)).reason).toBe('sync');
    const logs = JSON.stringify(mocks.log.mock.calls);
    expect(logs).toContain('result=sync');
    expect(logs).not.toMatch(/fixture-secret|private-name|private.example/);
  });

  it('forwards cancellation only during an active request', async () => {
    const controller = new AbortController();
    const cancelTeam = vi.fn().mockResolvedValue(undefined);
    const team = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', { electron: { mcp: { team, cancelTeam } } });
    const pending = changeTeamMcp(request, controller.signal);
    controller.abort();
    await pending;
    expect(cancelTeam).toHaveBeenCalledWith('docs');
    const completed = new AbortController();
    await changeTeamMcp(request, completed.signal);
    completed.abort();
    expect(cancelTeam).toHaveBeenCalledTimes(1);
  });

  it('discards responses after an account switch', async () => {
    const team = async () => {
      mocks.state.auth.accountGeneration++;
      return { success: true };
    };
    vi.stubGlobal('window', { electron: { mcp: { team } } });
    expect((await changeTeamMcp(request)).reason).toBe('changed');
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
