import { ChildProcess, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';

import { shell } from 'electron';
import { expect, test, vi } from 'vitest';

import { CliConnectStage } from '../../shared/mcp/cliConnector';
import { resolveNodePackageCliCommand } from '../libs/nodeRuntime';
import { connectCliAccount } from './cliMarketplaceLogin';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('../libs/coworkUtil', () => ({
  getNodeToolEnv: async () => ({ ...process.env, FORCE_COLOR: '3' }),
  resolveUserShellPathAsync: async () => '',
}));
vi.mock('../libs/nodeRuntime', () => ({ resolveNodePackageCliCommand: vi.fn() }));

test('recognizes an unconfigured Feishu account when the Electron launcher forces color', async () => {
  // npm checks color depth before the CLI reports its status on stderr.
  const statusProbe = `
    require('node:tty').WriteStream.prototype.getColorDepth();
    console.error(JSON.stringify({ error: { subtype: 'not_configured' } }));
    process.exitCode = 3;
  `;
  vi.mocked(resolveNodePackageCliCommand).mockImplementation((_cli, env = process.env) => ({
    command: process.execPath,
    baseArgs: ['-e', statusProbe, '--'],
    env,
    shell: false,
  }));
  const controller = new AbortController();
  const stopBeforeLogin = new Error('Reached Feishu authorization');
  const login = connectCliAccount('connector-feishu', controller.signal, stage => {
    if (stage === CliConnectStage.Authorizing) controller.abort(stopBeforeLogin);
  });
  await expect(login).rejects.toBe(stopBeforeLogin);
});

test('cancels DingTalk authorization before the CLI closes its output pipes', async () => {
  vi.mocked(resolveNodePackageCliCommand).mockReturnValue({
    command: process.execPath, baseArgs: [], env: {}, shell: false,
  });
  const createChild = () => Object.assign(new ChildProcess(), {
    stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const status = createChild();
  const loginChild = createChild();
  const controller = new AbortController();
  const reason = new Error('Cancelled by user');
  const spawnMock = vi.mocked(spawn);
  spawnMock.mockImplementationOnce(() => {
    queueMicrotask(() => {
      status.stdout.end('{"authenticated":false}\n');
      status.emit('close', 0);
    });
    return status;
  }).mockImplementationOnce(() => {
    queueMicrotask(() => controller.abort(reason));
    return loginChild;
  });

  // The login child deliberately never emits close.
  await expect(connectCliAccount('connector-dingtalk', controller.signal, () => {})).rejects.toBe(reason);
});

test.each([0, 1])('WeCom reauthorization starts with QR login and requires its success (exit %s)', async code => {
  vi.mocked(resolveNodePackageCliCommand).mockReturnValue({
    command: process.execPath, baseArgs: [], env: {}, shell: false,
  });
  const commands: string[][] = [];
  const qr = 'https://work.weixin.qq.com/ai/qc/gen?code=test';
  vi.mocked(shell.openExternal).mockClear();
  vi.mocked(spawn).mockImplementation((_file, args) => {
    const child = Object.assign(new ChildProcess(), { stdout: new PassThrough(), stderr: new PassThrough() });
    const argv = Array.isArray(args) ? args : [];
    commands.push(argv);
    queueMicrotask(() => {
      child.stdout.end(argv.includes('show') ? 'Status: authorized\n' : qr + '\n');
      child.stderr.end();
      child.emit('close', argv.includes('init') ? code : 0);
    });
    return child;
  });
  try {
    const login = connectCliAccount('connector-wecom', new AbortController().signal, () => {}, true);
    if (code) await expect(login).rejects.toThrow();
    else await expect(login).resolves.toBeUndefined();
    expect(commands[0].slice(-4)).toEqual(['auth', 'init', '--noninteractive', '--no-browser']);
    expect(commands).toHaveLength(code ? 1 : 2);
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(qr);
  } finally {
    vi.mocked(spawn).mockReset();
  }
});
