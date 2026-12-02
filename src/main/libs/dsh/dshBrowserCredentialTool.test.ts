import { expect, test, vi } from 'vitest';

import { BrowserCredentialLoginTool } from '../../../shared/browserCredentials/constants';
import { AgentBrowserMcpToolPrefix } from '../../../shared/browserWebAccess/constants';
import { createDshBrowserCredentialProvider } from './dshBrowserCredentialTool';

test('binds the saved login to the executing session and cancels with that turn', async () => {
  const turn = new AbortController();
  const execute = vi.fn().mockResolvedValue({ content: [] });
  const tool = createDshBrowserCredentialProvider({
    session: () => ({ claudeSessionId: 'dsh:native' }), turnSignal: () => turn.signal, execute,
  });
  const name = AgentBrowserMcpToolPrefix + BrowserCredentialLoginTool.Name;
  const ctx = { agentId: 'main', sessionId: 'native', coworkSessionId: 'cowork', callId: 'call', signal: new AbortController().signal };
  await expect(tool.execute(name, {}, { ...ctx, sessionId: 'another' })).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  await tool.execute(name, { sessionId: 'untrusted' }, ctx);
  const [[request, sessionId]] = execute.mock.calls;
  expect(sessionId).toBe('cowork');
  expect(request.signal.aborted).toBe(false);
  turn.abort();
  expect(request.signal.aborted).toBe(true);
  await expect(tool.execute(name, {}, ctx)).rejects.toThrow();
  expect(execute).toHaveBeenCalledTimes(1);
});
