import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, test, vi } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patchDir = path.resolve('scripts/dsh-patches', dsh.version);
const patch = require(path.join(patchDir, '28-win32-stdio.cjs'));
const scope = 'node_modules/@deepseek-ai';
const acl = 'dsh-sandbox-windows-acl/lib';
const host = path.resolve('vendor/dsh-runtime/current', scope);
const runner = path.join(host, acl, 'runner.js');
const marker = 'TEST-中';
const workspace = 'workspace-write';

describe('Windows ACL child stdio', () => {
  test('keeps existing Node options and quotes the unpacked path once', () => {
    const options = { NODE_OPTIONS: '--trace-warnings' };
    const file = 'C:\\App Files\\app.asar.unpacked\\dsh-runtime\\lib\\lobster-stdio.cjs';
    patch.prepareNodeOptions(options, file);
    patch.prepareNodeOptions(options, file);
    expect(options.NODE_OPTIONS).toBe('--require="C:/App Files/app.asar.unpacked/dsh-runtime/lib/lobster-stdio.cjs" --trace-warnings');
  });

  test('reapplies the pinned patch without duplicating the launch adapter', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-stdio-'));
    const lib = path.join(dir, scope, acl);
    const pwsh = path.join(dir, scope, 'dsh-tool-pwsh/lib/index.js');
    const file = path.join(lib, 'runner.js');
    try {
      fs.mkdirSync(lib, { recursive: true });
      fs.mkdirSync(path.dirname(pwsh), { recursive: true });
      fs.writeFileSync(file, 'const child = sandbox.spawn({});');
      fs.writeFileSync(pwsh, 'const note = "In both confined modes, programs cannot open named pipes, avoid capturing output.";\n'
        + 'const standingPolicy = sandboxPolicy?.resolve({\n'
        + '\t\t\t\t\t...exec.agent === void 0 ? {} : { session: exec.agent.session },\n'
        + '\t\t\t\t\t...exec.parent === void 0 ? {} : { parent: exec.parent.token }\n'
        + '\t\t\t\t});');
      patch.apply(dir);
      patch.apply(dir);
      expect(fs.readFileSync(file, 'utf8').split('prepareNodeOptions(process.env')).toHaveLength(2);
      const tool = fs.readFileSync(pwsh, 'utf8');
      expect(tool.match(/function electronLaunch\(/g)).toHaveLength(1);
      expect(tool).toContain('parent: exec.parent.token');
      const boot = fs.readFileSync(path.join(lib, 'lobster-stdio.cjs'), 'utf8');
      const load = vi.fn(() => ({ installPipes: vi.fn(), installSync: vi.fn() }));
      const base = { platform: 'win32', versions: { node: '24.23.0', electron: '43' }, execArgv: [], env: {} };
      const embedded = { ...base, env: { ELECTRON_RUN_AS_NODE: '1' } };
      for (const proc of [base, { ...embedded, platform: 'darwin' }, { ...embedded, permission: {} },
        { ...embedded, versions: { node: '22.0.0' } }, { ...embedded, execArgv: ['--no-addons'] }]) {
        runInNewContext(boot, { process: proc, require: load });
      }
      expect(load).not.toHaveBeenCalled();
      for (const proc of [embedded, { ...base, versions: { node: '24.19.0' } }]) {
        runInNewContext(boot, { process: proc, require: load });
      }
      expect(load).toHaveBeenCalledTimes(2);
      fs.writeFileSync(file, 'version drift');
      expect(() => patch.apply(dir)).toThrow(/patch site/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ['& "C:\\app files\\electron.exe" .', true],
    ['node .\\node_modules\\electron\\cli.js ./app', true],
    ['npm run electron:dev', true],
    ['Get-Content electron.js', false],
    ['node build.js', false],
    ['electron --version', false],
    ['echo electron.exe', false],
    ['electron .; npm run build', false],
    ['npm run dev', false],
  ])('recognizes a standalone preview in %s', (command, preview) => {
    expect(patch.electronLaunch(command)).toBe(preview);
  });

  test('sync capture drains both streams, keeps binary data, enforces limits and propagates errors', () => {
    const helper = path.join(patchDir, 'windows-stdio.mjs');
    // Use a separate process. Vitest and the parent must retain their native child_process.
    const program = [
      "const cp = require('node:child_process'), assert = require('node:assert/strict');",
      'const adapter = require(' + JSON.stringify(helper) + ');',
      "if (process.platform === 'win32') adapter.installPipes();",
      'adapter.installSync();',
      'const node = process.execPath;',
      "const input = Buffer.alloc(192 * 1024, 0xd8);",
      "const copy = 'process.stdin.on(\"data\", d => {process.stdout.write(d); process.stderr.write(d)})';",
      "const result = cp.spawnSync(node, ['-e',copy], {input});",
      'assert.equal(result.status, 0); assert.deepEqual(result.stdout,input); assert.deepEqual(result.stderr,input);',
      'assert.equal(cp.execFileSync(node, ["-e","console.log(7)"], {encoding:"utf8"}).trim(), "7");',
      'assert.throws(() => cp.execFileSync(node, ["-e","process.exit(7)"]), e => e.status === 7);',
      'assert.equal(cp.spawnSync(node, ["-e","console.log(75)"], {maxBuffer:1}).error.code, "ENOBUFS");',
      'assert.equal(cp.spawnSync(node, ["-e","setTimeout(()=>{},60000)"], {timeout:100}).error.code, "ETIMEDOUT");',
      'assert.equal(cp.spawnSync("lobster-qa-no-such-command-42").error.code, "ENOENT");',
      'assert.equal(cp.spawnSync(node, ["-e","process.exit(0)"], {stdio:"ignore"}).status, 0);',
    ].join('\n');
    const result = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 45000 });
    expect(result.status, String(result.error ?? result.stderr)).toBe(0);
  }, 50000);

  test.runIf(process.platform === 'win32' && fs.existsSync(runner))('confined stdio captures without expanding write access', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-stdio-'));
    const work = path.join(dir, 'work space');
    const temp = path.join(dir, 'temp');
    const outside = path.join(dir, 'not-granted');
    try {
      for (const folder of [work, temp, outside]) fs.mkdirSync(folder);
      for (const mode of [workspace, 'read-only']) {
        const code = [
          "const cp = require('node:child_process'), fs = require('node:fs'), assert = require('node:assert/strict');",
          'const msg = ' + JSON.stringify(marker) + ';',
          "const args = ['-e','process.stdin.pipe(process.stdout)'];",
          "const probe = () => fs.writeFileSync('blocked.txt', msg);",
          'assert.throws(() => fs.writeFileSync(' + JSON.stringify(path.join(outside, 'out.txt')) + ', msg));',
          mode === workspace ? 'probe();' : 'assert.throws(probe);',
          'assert.equal(cp.execFileSync(process.execPath,args,{input:msg, encoding:"utf8"}),msg);',
          'const child = cp.execFile(process.execPath,args,(err,out) => {assert.ifError(err); assert.equal(out,msg); console.log(msg);});',
          'child.stdin.end(msg);',
        ].join('\n');
        const result = spawnSync(process.execPath, [runner, '--mode', mode, '--workspace', work, '--temp', temp,
          '--', process.execPath, '-e', code], { cwd: work, encoding: 'utf8', timeout: 45000 });
        expect(result.status, String(result.error ?? result.stderr)).toBe(0);
        expect(result.stdout).toContain(marker);
        expect(fs.readdirSync(outside)).toEqual([]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 100000);
});
