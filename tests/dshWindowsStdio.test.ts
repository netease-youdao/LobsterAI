import { execFileSync, spawnSync } from 'node:child_process';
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

function windowsCommand(command: string) {
  // Git Bash puts GNU whoami ahead of the Windows command on CI.
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root) throw new Error('Missing Windows system root');
  return path.join(root, 'System32', command);
}

// Recreate the inherited Modify permissions even on machines whose TEMP
// grants Full Control. Only change directories created by this test.
function modifyOnlyRoot(directory: string) {
  const user = execFileSync(windowsCommand('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
  const sid = user.match(/S-1-[\d-]+/)?.[0];
  if (!sid) throw new Error('Could not identify the Windows test user');
  execFileSync(windowsCommand('icacls.exe'), [directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)M`]);
}

describe('Windows ACL child stdio', () => {
  test('patches both private temp owners once and rejects unexpected upstream creation sites', () => {
    const transform = require(path.join(patchDir, '45-win32-private-directory.cjs'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'win-acl-'));
    const lib = path.join(root, scope, acl);
    const local = path.join(root, scope, 'dsh-sandbox-local/lib/index.js');
    const standalone = path.join(lib, 'runner.js');
    try {
      fs.mkdirSync(lib, { recursive: true });
      fs.mkdirSync(path.dirname(local), { recursive: true });
      fs.writeFileSync(path.join(lib, 'index.js'), '');
      fs.writeFileSync(standalone, 'ownedTempDir = mkdtempSync(join(parsed.temp, "dsh-"));');
      fs.writeFileSync(local, [
        'import { AclWriteGrant, workspaceWriteSid } from "@deepseek-ai/dsh-sandbox-windows-acl";',
        'tempDir = mkdtempSync(join(tmpdir(), "dsh-"));',
        'check that the current user can change permissions on the workspace and temp directories, or run with danger-full-access.',
      ].join('\n'));
      transform.apply(root);
      transform.apply(root);
      const files = [standalone, local, path.join(lib, 'index.js')].map(file => fs.readFileSync(file, 'utf8'));
      expect(files[0].match(/import \{ createPrivateTemp \}/g)).toHaveLength(1);
      expect(files[0]).toContain('ownedTempDir = createPrivateTemp(parsed.temp);');
      expect(files[1]).toContain('tempDir = createPrivateTemp(tmpdir());');
      expect(files[1]).toContain('WRITE_DAC and WRITE_OWNER');
      expect(files[2].match(/export \{ createPrivateTemp \}/g)).toHaveLength(1);
      expect(typeof require(path.join(lib, 'windows-private-directory.mjs')).createPrivateTemp).toBe('function');
      fs.writeFileSync(local, 'unrecognised version');
      expect(() => transform.apply(root)).toThrow(/patch site/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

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
      modifyOnlyRoot(dir);
      const { createPrivateDirectory } = require(path.join(host, acl, 'windows-private-directory.mjs'));
      createPrivateDirectory(work);
      fs.mkdirSync(temp);
      fs.mkdirSync(outside);
      expect(() => createPrivateDirectory(outside)).toThrow(/CreateDirectoryW/);
      for (const mode of [workspace, 'read-only']) {
        const code = [
          "const cp = require('node:child_process'), fs = require('node:fs'), assert = require('node:assert/strict');",
          'const msg = ' + JSON.stringify(marker) + ';',
          "const args = ['-e','process.stdin.pipe(process.stdout)'];",
          "const probe = () => fs.writeFileSync('blocked.txt', msg);",
          'assert.throws(() => fs.writeFileSync(' + JSON.stringify(path.join(outside, 'out.txt')) + ', msg));',
          mode === workspace ? 'probe();' : 'assert.throws(probe);',
          mode === workspace ? "fs.writeFileSync(require('node:path').join(require('node:os').tmpdir(), 'owned.txt'), msg);" : '',
          'assert.equal(cp.execFileSync(process.execPath,args,{input:msg, encoding:"utf8"}),msg);',
          'const child = cp.execFile(process.execPath,args,(err,out) => {assert.ifError(err); assert.equal(out,msg); console.log(msg);});',
          'child.stdin.end(msg);',
        ].join('\n');
        const result = spawnSync(process.execPath, [runner, '--mode', mode, '--workspace', work, '--temp', temp,
          '--', process.execPath, '-e', code], { cwd: work, encoding: 'utf8', timeout: 45000 });
        expect(result.status, String(result.error ?? result.stderr)).toBe(0);
        expect(result.stdout).toContain(marker);
        expect(fs.readdirSync(outside)).toEqual([]);
        expect(fs.readdirSync(temp)).toEqual([]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 100000);

  test.runIf(process.platform === 'win32' && fs.existsSync(runner))('managed grants isolate sessions and cannot expand an existing sandbox', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-acl-'));
    const temp = path.join(dir, 'temp');
    const work = path.join(dir, 'work space');
    const existing = path.join(dir, 'existing');
    try {
      modifyOnlyRoot(dir);
      fs.mkdirSync(temp);
      fs.mkdirSync(existing);
      require(path.join(host, acl, 'windows-private-directory.mjs')).createPrivateDirectory(work);
      // Give the provider a real Modify-only TEMP without changing Vitest's
      // environment. Exercise the published provider and its actual runner.
      const setup = `
        import assert from 'node:assert/strict';
        import { execFileSync } from 'node:child_process';
        import { existsSync } from 'node:fs';
        import { dirname } from 'node:path';
        import { Context } from '@deepseek-ai/cordis';
        import { LocalSandboxProvider } from '@deepseek-ai/dsh-sandbox-local';
        const ctx = new Context();
        const provider = new LocalSandboxProvider(ctx, {runnerCommand: [], runnerFailureSignatures: [], probeTimeoutMs: 10000});
        const confine = (workspaceRoot, sessionId) => provider.confine(
          [process.execPath, '-e', "require('node:fs').writeFileSync(require('node:path').join(process.env.TEMP, 'ok'), '1')"],
          {workspaceRoot, mode: 'workspace-write', sessionId});
      `;
      const options = {
        cwd: path.resolve('vendor/dsh-runtime/current'),
        env: { ...process.env, TEMP: temp, TMP: temp },
        timeout: 30000,
      };
      // A hosted administrator can grant access even when Modify is the
      // only inherited permission. Use the actual confined token and try
      // to grant a sibling directory outside both writable roots.
      const denied = setup + `
        try {
          await assert.rejects(confine(process.argv[1], 'blocked'), /workspace grant.*Win32.*WRITE_OWNER/);
        } finally {
          await ctx.fiber.dispose();
        }
      `;
      execFileSync(process.execPath, [runner, '--mode', workspace, '--workspace', work, '--temp', temp,
        '--', process.execPath, '--input-type=module', '-e', denied, existing], options);
      expect(fs.readdirSync(existing)).toEqual([]);
      const allowed = setup + `
        const dirs = new Set();
        try {
          for (const id of ['first', 'first', 'second']) {
            const { argv } = await confine(process.argv[1], id);
            const owned = argv[argv.indexOf('--temp') + 1];
            assert.equal(dirname(owned), process.env.TEMP);
            dirs.add(owned);
            execFileSync(argv[0], argv.slice(1), { cwd: process.argv[1], timeout: 15000 });
          }
          assert.equal(dirs.size, 2);
        } finally {
          await ctx.fiber.dispose();
        }
        for (const owned of dirs) assert.ok(!existsSync(owned));
      `;
      execFileSync(process.execPath, ['--input-type=module', '-e', allowed, work], {
        ...options, timeout: 60000,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 100000);
});
