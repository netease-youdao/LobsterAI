import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(path.resolve('scripts/dsh-patches', dsh.version, '29-win32-electron-foreground.cjs'));
const target = 'node_modules/@deepseek-ai/dsh-pwsh-local/lib/index.js';
const original = 'const argv = spec => [executable, "-Command", `${ENCODING_PREAMBLE}${spec.command}`];';
const preamble = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ';
const direct = String.raw`& 'C:\Program Files (x86)\electron.exe' '--user-data-dir=C:\预览 数据' '.'`;
const fullAccess = 'danger-full-access';

function patchedExecutor() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pwsh-preview-'));
  const file = path.join(temp, target);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, original);
    patch.apply(temp);
    const source = fs.readFileSync(file, 'utf8');
    patch.apply(temp);
    expect(fs.readFileSync(file, 'utf8')).toBe(source);
    fs.writeFileSync(file, original + original);
    expect(() => patch.apply(temp)).toThrow(/PowerShell/);
    fs.writeFileSync(file, 'changed upstream');
    expect(() => patch.apply(temp)).toThrow(/PowerShell/);
    return source;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

describe('Windows PowerShell foreground Electron previews', () => {
  let source: string;
  beforeAll(() => { source = patchedExecutor(); });

  function invoke(command: string, platform = 'win32', mode = fullAccess) {
    const spec = Object.freeze({ command, sandboxPolicy: Object.freeze({ mode }) });
    const argv = runInNewContext(source + '\nargv(spec)', {
      spec, process: { platform }, ENCODING_PREAMBLE: preamble, executable: 'pwsh',
    });
    expect(argv.slice(0, 2)).toEqual(['pwsh', '-Command']);
    expect(spec.command).toBe(command);
    return argv[2];
  }

  test.each([
    direct, 'electron.exe .', String.raw`& ".\node_modules\Electron.EXE" "本地预览"`,
    String.raw`& 'C:\O''Brien\electron.exe' 'C:\A & B'`,
  ])('waits for the GUI without re-quoting %s', command => {
    const result = invoke(command);
    expect(result.startsWith(preamble + command + ' | Microsoft.PowerShell.Core\\Out-Default;')).toBe(true);
    expect(result.endsWith('exit $LASTEXITCODE')).toBe(true);
  });

  test.each([
    'node .\\electron\\cli.js .', 'npm run electron:dev', 'electron.cmd .', 'my-electron.exe .',
    'electron.exe --version', 'electron.exe "-h"', '"electron.exe"', 'Get-Item electron.exe',
    'electron.exe . &', 'electron.exe . | Out-String', 'electron.exe .; echo next',
    'electron.exe . > file', 'electron.exe . # comment', 'electron.exe .\nWrite-Output next',
    'electron.exe --% .', 'electron.exe $args', 'electron.exe "unterminated', 'electron.exe `',
    'Start-Process electron.exe', 'electron.exe $(Get-Location)', '',
  ])('leaves CLI, explicit shell syntax and non-preview input unchanged for %s', command => {
    expect(invoke(command)).toBe(preamble + command);
  });

  test('does not change a confined invocation or another operating system', () => {
    for (const mode of ['workspace-write', 'read-only']) expect(invoke(direct, 'win32', mode)).toBe(preamble + direct);
    for (const platform of ['darwin', 'linux']) expect(invoke(direct, platform)).toBe(preamble + direct);
  });

  test.runIf(process.platform === 'win32')('returns the actual Electron exit code after the GUI process exits', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foreground preview-'));
    try {
      const file = path.join(root, 'main.cjs');
      fs.writeFileSync(file, "const { app } = require('electron'); app.whenReady().then(() => app.exit(7));");
      const args = [require('electron') as string, '--user-data-dir=' + path.join(root, 'profile'), file];
      const command = '& ' + args.map(arg => "'" + arg.replaceAll("'", "''") + "'").join(' ');
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const execute = (exe: string) => spawnSync(exe,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', invoke(command)],
        { cwd: root, windowsHide: true, timeout: 45000, encoding: 'utf8', env });
      const result = execute('pwsh.exe');
      const actual = (result.error as NodeJS.ErrnoException)?.code === 'ENOENT' ? execute('powershell.exe') : result;
      expect(actual.status, String(actual.error ?? actual.stderr)).toBe(7);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 50000);
});
