import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const electronState = vi.hoisted(() => ({ isPackaged: false, name: 'LobsterAI' }));

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return electronState.isPackaged; },
    getName: () => electronState.name,
    getPath: () => appContents,
    getAppPath: () => hostProcess.cwd(),
  },
}));
vi.mock('./claudeSettings', () => ({}));
vi.mock('./coworkLogger', () => ({ coworkLog: vi.fn() }));
vi.mock('./pythonRuntime', () => ({}));
vi.mock('./systemProxy', () => ({}));

const hostProcess = process;
let appContents: string;

beforeEach(() => {
  vi.resetModules();
  electronState.isPackaged = false;
  electronState.name = 'LobsterAI';
  appContents = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai electron runtime '));
  vi.stubGlobal('process', {
    ...hostProcess,
    platform: 'darwin',
    resourcesPath: path.join(appContents, 'Resources'),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(appContents, { recursive: true, force: true });
});

function createHelper(name: string): string {
  const executable = path.join(appContents, 'Frameworks', `${name}.app`, 'Contents', 'MacOS', name);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, '');
  return executable;
}

describe('getElectronNodeRuntimePath', () => {
  test('uses the background Electron Helper in macOS development despite the product app name', async () => {
    createHelper('Electron Helper (Renderer)');
    const helper = createHelper('Electron Helper');
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(helper);
  });

  test('keeps the product-specific helper for packaged macOS apps', async () => {
    electronState.isPackaged = true;
    electronState.name = 'Lobster AI';
    createHelper('Lobster AI Helper (Renderer)');
    const helper = createHelper('Lobster AI Helper');
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(helper);
  });

  test('falls back to the current executable when no macOS helper is bundled', async () => {
    const { getElectronNodeRuntimePath } = await import('./coworkUtil');

    expect(getElectronNodeRuntimePath()).toBe(hostProcess.execPath);
  });

  test.each<NodeJS.Platform>(['win32', 'linux'])(
    'keeps the current executable on %s',
    async platform => {
      vi.stubGlobal('process', { ...process, platform });
      createHelper('Electron Helper');
      const { getElectronNodeRuntimePath } = await import('./coworkUtil');

      expect(getElectronNodeRuntimePath()).toBe(hostProcess.execPath);
    },
  );
});

test('both Windows npx shims apply the preload only to the requested connector package', async () => {
  vi.stubGlobal('process', { ...hostProcess, platform: 'win32' });
  const npmDir = path.join(appContents, '安装 目录', 'bin');
  fs.mkdirSync(npmDir, { recursive: true });
  const npx = path.join(npmDir, 'npx-cli.js');
  fs.writeFileSync(npx, `
    console.log(JSON.stringify({
      argv: process.argv.slice(1),
      nodeOptions: process.env.NODE_OPTIONS,
      npmOptions: process.env.npm_config_node_options,
    }));
  `);
  const { ensureElectronNodeShim } = await import('./coworkUtil');
  const shim = ensureElectronNodeShim(hostProcess.execPath, npmDir)!;
  expect(fs.readFileSync(path.join(shim, 'npx.cmd'), 'utf8')).toContain('"%~dp0npx.cjs" %*');
  expect(fs.readFileSync(path.join(shim, 'npx'), 'utf8')).toContain('"$SCRIPT_DIR/npx.cjs" "$@"');
  function invoke(args: string[]) {
    const output = execFileSync(hostProcess.execPath, [path.join(shim, 'npx.cjs'), ...args], {
      env: { ...hostProcess.env, NODE_OPTIONS: '--no-warnings', npm_config_node_options: '--trace-warnings' },
      encoding: 'utf8',
    });
    return JSON.parse(output);
  }
  for (const pkg of ['@wecom/cli@1.3.4', '@larksuite/cli@1.0.100', 'dingtalk-workspace-cli@1.0.70']) {
    const args = ['--yes', pkg, 'arg with spaces', '中文'];
    const result = invoke(args);
    expect(result.argv).toEqual([npx, ...args]);
    expect(result.nodeOptions).toMatch(/^--no-warnings .*windows-hide\.cjs"/);
    expect(result.npmOptions).toMatch(/^--trace-warnings .*windows-hide\.cjs"/);
  }
  const args = ['--yes', 'other-cli', '@wecom/cli@1.3.4'];
  expect(invoke(args)).toEqual({ argv: [npx, ...args], nodeOptions: '--no-warnings', npmOptions: '--trace-warnings' });
});

test('the Node shim keeps CLI arguments and Electron launch mode separate', async () => {
  const { ensureElectronNodeShim } = await import('./coworkUtil');
  const dir = ensureElectronNodeShim(hostProcess.execPath)!;
  const preload = path.join(dir, 'node-argv.cjs');
  // Exercise both layouts without starting a child CLI. In the broken case
  // yargs.hideBin returns the CLI itself as the first command.
  const emulate = path.join(appContents, 'simulate.cjs');
  fs.writeFileSync(emulate, 'Object.defineProperty(process.versions, "electron", { value: "43" });');
  const entry = path.join(appContents, 'cli.cjs');
  const check = `
    const { hideBin } = require(${JSON.stringify(require.resolve('yargs/helpers'))});
    console.log(JSON.stringify([hideBin(process.argv), process.env.ELECTRON_RUN_AS_NODE]));
  `;
  const args = ['--kill-others', 'first command', 'second command'];
  const run = (file: string, simulated: boolean) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, check);
    return JSON.parse(execFileSync(hostProcess.execPath,
      [...simulated ? ['--require', emulate] : [], '--require', preload, file, ...args],
      { encoding: 'utf8', env: { ...hostProcess.env, ELECTRON_RUN_AS_NODE: '1' } }));
  };
  expect(run(entry, true)).toEqual([args, '1']);
  expect(run(entry, false)).toEqual([args, '1']);
  expect(run(path.join(appContents, 'electron', 'cli.js'), true)).toEqual([args, null]);
  expect(run(path.join(appContents, '.bin', 'electron'), true)).toEqual([args, null]);
});
