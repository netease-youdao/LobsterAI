import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/26-shell-environment.cjs`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-shell-'));
const scope = path.join(root, 'node_modules/@deepseek-ai');
const file = (name: string) => path.join(scope, name);
const launcher = 'dsh-subprocess-local/lib/index.js';
const runner = 'dsh-sandbox-windows-acl/lib/runner.js';
const binary = 'C:\\App Files\\electron.exe';
const acl = [binary, 'C:\\app.asar\\node_modules\\@deepseek-ai\\dsh-sandbox-windows-acl\\lib\\runner.js', '--workspace', 'C:\\work'];
const shell = ['pwsh.exe', '-Command', 'exit 7'];
const embedded = { platform: 'win32', versions: { electron: '43' }, execPath: binary };
const initial = { ELECTRON_RUN_AS_NODE: '1', KEEP: 'yes' };

function fixture(name: string, source: string) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), source);
}

beforeAll(() => {
  for (const pkg of ['dsh-pwsh-local', 'dsh-bash-local']) {
    fixture(pkg + '/lib/index.js', '({ ...ENV_OVERRIDES, ...spec.env, ...spec.dshEnv })');
  }
  fixture(launcher, `
    function job() {
      const containmentMode = this.selectContainmentMode("ordinary");
    }
    function terminal() {
      const activity = prepareShellActivity(spec, env, platform);
    }
    if (useTerminal) terminal(); else job();
  `);
  fixture(runner, 'const child = sandbox.spawn({ command: "pwsh.exe" });');
  patch.apply(root);
  patch.apply(root);
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function prepare(argv: string[], useTerminal: boolean, extra: NodeJS.ProcessEnv = {}, runtime = embedded) {
  const spec = { argv, env: extra };
  const overrides = useTerminal ? extra : runInNewContext(fs.readFileSync(file('dsh-pwsh-local/lib/index.js'), 'utf8'), {
    process: runtime, ENV_OVERRIDES: {}, spec,
  });
  const env = Object.fromEntries(Object.entries({ ...initial, ...overrides }).filter(([, value]) => value !== undefined));
  runInNewContext(fs.readFileSync(file(launcher), 'utf8'), {
    process: runtime, platform: runtime.platform, env, spec, useTerminal,
    prepareShellActivity() {}, selectContainmentMode() {},
  });
  return env;
}

describe('embedded DSH shell environment', () => {
  test.each([false, true])('keeps Node mode only through the ACL runner, terminal=%s', useTerminal => {
    const env = prepare([...acl, '--mode', 'workspace-write', '--', ...shell], useTerminal);
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    const spawn = () => expect(env).toEqual({ KEEP: 'yes' });
    runInNewContext(fs.readFileSync(file(runner), 'utf8'), { process: { ...embedded, env }, sandbox: { spawn } });
    expect(prepare(shell, useTerminal)).toEqual({ KEEP: 'yes' });
  });

  test.each(['0', '1', ''])('restores the explicit child value %j right before spawn', value => {
    const env = prepare([...acl, '--mode', 'read-only', '--', ...shell], false, { ELECTRON_RUN_AS_NODE: value });
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    const spawn = () => expect(env).toEqual({ ...initial, ELECTRON_RUN_AS_NODE: value });
    runInNewContext(fs.readFileSync(file(runner), 'utf8'), { process: { ...embedded, env }, sandbox: { spawn } });
  });

  test('does not turn an unrelated Electron invocation into an ACL runner', () => {
    expect(prepare([binary, 'C:\\work\\runner.js', '--workspace'], true)).toEqual({ KEEP: 'yes' });
    expect(prepare(acl, false, {}, { ...embedded, versions: { electron: '' } })).toEqual(initial);
    expect(prepare(acl, false, {}, { ...embedded, platform: 'darwin' })).toEqual({ KEEP: 'yes' });
  });
});
