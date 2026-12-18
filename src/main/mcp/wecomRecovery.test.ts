import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { CoworkStore } from '../coworkStore';
import { SqliteStore } from '../sqliteStore';
import { invokesWecomCli, isWecomExpiryResult, WecomRecoveryStore } from './wecomRecovery';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

test('retains a failed WeCom task across restart until a verified scan and a follow-up in that task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wecom-recovery-'));
  let storage = await SqliteStore.create(dir);
  try {
    const sessions = new CoworkStore(storage.getDatabase());
    const { id } = sessions.createSession('WeCom example', dir);
    const { id: otherId } = sessions.createSession('Other task', dir);
    const toolUseId = 'call-1';
    sessions.addMessage(id, { type: 'tool_use', content: '', metadata: {
      toolName: 'bash', toolUseId, toolInput: { command: 'npx --yes @wecom/cli@1.3.4 message send' },
    } }, 1);
    const failure = sessions.addMessage(id, { type: 'tool_result', content: 'Output:\n{\n  "errcode": 853004,\n  "errmsg": "cli token expired"\n}\n',
      metadata: { toolUseId, isError: false } });
    const open = (owner = 'account') => new WecomRecoveryStore(() => storage, () => owner, vi.fn());
    open().observe(otherId, failure);
    expect(open().snapshot().expired).toBe(false);
    open().observe(id, failure);
    storage.close();
    storage = await SqliteStore.create(dir);
    const recovery = open();
    const tasks = [{ sessionId: id, failureId: failure.id }];
    expect(recovery.snapshot()).toEqual({ expired: true, tasks });
    expect(open('other account').snapshot()).toEqual({ expired: false, tasks: [] });
    recovery.verified();
    recovery.observe(id, failure); // late result from the old credentials
    expect(recovery.snapshot()).toEqual({ expired: false, tasks });
    const followUp = { id: 'next', type: 'user' as const, content: 'Continue', timestamp: Date.now() };
    recovery.observe(otherId, followUp);
    expect(recovery.snapshot().tasks).toEqual(tasks);
    recovery.observe(id, followUp);
    expect(open().snapshot()).toEqual({ expired: false, tasks: [] });
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only treats an API error envelope from the WeCom CLI as expired', () => {
  expect(isWecomExpiryResult('{"errcode":853004}')).toBe(true);
  expect(isWecomExpiryResult('{"errcode":0,"message":{"errcode":853004}}')).toBe(false);
  expect(isWecomExpiryResult('Timeout 853004')).toBe(false);
  expect(invokesWecomCli('npx.cmd -y @wecom/cli@1.3.4 message send')).toBe(true);
  expect(invokesWecomCli('npx -y @wecom/cli-other message send')).toBe(false);
});
