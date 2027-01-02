import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/46-win32-startup-sources.cjs`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'DSH 模块 # '));
const entry = 'lib/bin.js';
const payload = 'lib/lobsterai-startup.zst';
const sdkPayload = 'lib/lobsterai-openai.zst';
const api = 'node_modules/@earendil-works/pi-ai/dist/api/';
const providers = [
  ['openai-completions', 'openAICompletionsApi'],
  ['openai-responses', 'openAIResponsesApi'],
  ['azure-openai-responses', 'azureOpenAIResponsesApi'],
];
const plugin = 'node_modules/@deepseek-ai/dsh-fixture/lib/';
const client = 'node_modules/@deepseek-ai/dsh-client-modules/lib/index.js';
const json = 'node_modules/@earendil-works/pi-ai/dist/providers/data/model.json';
const cjs = 'node_modules/yaml/dist/probe.js';

function write(relative: string, text: string) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeAll(() => {
  write('package.json', '{"type":"module"}');
  write(entry, `async function runCli(options) {
    await (await import("./bin-BZbjGkn1.js")).runCli(options);
  }
  export { runCli };`);
  write('lib/bin-BZbjGkn1.js', `
    import { createRequire } from 'node:module';
    import assert from 'node:assert/strict';
    export async function runCli(fail) {
      const first = await import('../${plugin}index.js');
      const again = await import('../${plugin}index.js');
      assert.equal(first, again);
      assert.equal(first.url, new URL('../${plugin}index.js', import.meta.url).href);
      const query = await import('../${plugin}index.js?reload');
      assert.notEqual(query, first);
      const model = await import('../${json}', { with: { type: 'json' } });
      assert.equal(model.default.name, '模型');
      await assert.rejects(import('../${json}'), { code: 'ERR_IMPORT_ATTRIBUTE_MISSING' });
      assert.equal(createRequire(import.meta.url)('../${cjs}'), 42);
      assert.equal((await import('../profile/plugin.mjs')).value, 'profile');
      const ui = await import('../${client}');
      assert.equal(ui.read().toString(), 'export default 0;');
      if (fail) throw new Error('boot failed');
    }
  `);
  write(plugin + '../package.json', '{"type":"module"}');
  write(plugin + 'index.js', 'export const url = import.meta.url;');
  write(plugin + 'late.js', 'export const late = true;');
  write(plugin + 'client.js', 'export default 0;');
  write(plugin + 'client.lazy.js', 'export default 1;');
  write(path.dirname(client) + '/../package.json', '{"type":"module"}');
  write(client, `
    import { readFileSync as disk, statSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    export let reads = 0;
    const readFileSync = name => { reads++; return disk(name); };
    export function read() {
      const clientPath = fileURLToPath(new URL('../../dsh-fixture/lib/client.js', import.meta.url));
      const baseline = { path: clientPath, ...statSync(clientPath) };
      const getBundle = () => readFileSync(clientPath);
      return getBundle();
    }
  `);
  write(json, '{"name":"模型"}');
  write(cjs, 'module.exports = 42;');
  write(api + '../../package.json', '{"type":"module"}');
  write(api + 'lazy.js', 'export const lazyApi = load => load;');
  for (const [name, factory] of providers) {
    write(api + name + '.lazy.js', `import { lazyApi } from "./lazy.js";
export const ${factory} = () => lazyApi(() => import("./${name}.js"));`);
    write(api + name + '.js', 'export { default } from "openai";');
  }
  write('node_modules/openai/package.json', '{"exports":"./index.mjs"}');
  write('node_modules/openai/index.mjs', `
    if (process.argv[2] === 'sdk-fail') throw new Error('SDK failed');
    export { default } from './client.mjs';
  `);
  write('node_modules/openai/client.mjs', "export default 'fixture SDK';");
  write('node_modules/openai/after.mjs', 'export default true;');
  write('profile/plugin.mjs', "export const value = 'profile';");
  write('probe.mjs', `
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const disk = [];
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (String(file).endsWith('lobsterai-openai.zst')) disk.push('sdk archive');
      return read.call(this, file, ...args);
    };
    syncBuiltinESMExports();
    const observer = registerHooks({ load(url, context, next) {
      if (url.startsWith('file:') && (!url.endsWith('.json') || context.importAttributes?.type === 'json')) {
        disk.push(url.slice(url.lastIndexOf('/') + 1));
      }
      return next(url, context);
    } });
    const { runCli } = await import('./lib/bin.js');
    if (process.argv[2] === 'fail') await assert.rejects(runCli(true), /boot failed/);
    else await runCli(false);
    await import('./${plugin}late.js');
    const ui = await import('./${client}');
    if (ui.reads) disk.push('client.js');
    const before = ui.reads;
    ui.read();
    assert.equal(ui.reads, before + 1);
    if (process.argv[2] !== 'fail') {
      const provider = await import('./${api}' + process.argv[3] + '.lazy.js');
      const load = Object.values(provider)[0]();
      assert(!disk.includes('sdk archive'));
      if (process.argv[2] === 'sdk-fail') await assert.rejects(load(), /SDK failed/);
      else {
        const sdk = await load();
        assert.equal(sdk.default, 'fixture SDK');
        assert.equal(await load(), sdk);
      }
      await import('./node_modules/openai/after.mjs');
    }
    observer.deregister();
    console.log(JSON.stringify(disk));
  `);
  patch.apply(root);
  patch.apply(root);
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function run(cwd: string, { fail = false, embedded = true, provider = providers[0][0], sdkFails = false } = {}): string[] {
  const child = spawnSync(process.execPath, ['probe.mjs', fail ? 'fail' : sdkFails ? 'sdk-fail' : 'success', provider], {
    cwd, encoding: 'utf8', env: { ...process.env, LOBSTERAI_DSH_BRIDGE_URL: embedded ? 'fixture' : '' },
  });
  expect(child.status, child.error?.message ?? child.stderr).toBe(0);
  return JSON.parse(child.stdout);
}

describe('Windows loose DSH runtime sources', () => {
  test('keeps only selected dependency sources and applies the pinned transform once', () => {
    expect(patch.platform).toBe('win32');
    const contents = fs.readFileSync(path.join(root, entry), 'utf8');
    expect(contents.match(/enableStartupSources\(/g)).toHaveLength(1);
    const data = zstdDecompressSync(fs.readFileSync(path.join(root, payload)));
    const files = JSON.parse(data.toString('utf8', 0, data.indexOf(10)));
    const paths: string[] = files.map(([name]: [string]) => 'node_modules/' + name);
    expect(paths.filter(name => !name.startsWith(api))).toEqual([
      plugin + 'index.js', plugin + 'late.js', plugin + 'client.js', client, json, cjs,
    ].sort());
  });

  test('fails the build on a changed or ambiguous CLI entry', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-source-entry-'));
    try {
      fs.mkdirSync(path.join(dir, 'lib'));
      const source = fs.readFileSync(path.join(root, entry), 'utf8');
      for (const changed of [source.replace('function runCli', 'function command'), source + source]) {
        fs.writeFileSync(path.join(dir, entry), changed);
        expect(() => patch.apply(dir)).toThrow('Unexpected DSH CLI entry');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([true, false])('keeps module identity and releases the hook after boot, failure=%s', fail => {
    const reads = run(root, { fail });
    for (const name of ['index.js', 'model.json', 'probe.js', 'client.js']) expect(reads).not.toContain(name);
    for (const name of ['index.js?reload', 'plugin.mjs', 'late.js']) expect(reads).toContain(name);
  });

  test.each(providers)('loads the SDK once on demand for %s and releases the hook', provider => {
    const reads = run(root, { provider });
    expect(reads.filter(name => name === 'sdk archive')).toHaveLength(1);
    expect(reads).not.toContain('index.mjs');
    expect(reads).not.toContain('client.mjs');
    expect(reads).toContain('after.mjs');
  });

  test('releases the provider hook even when SDK evaluation fails', () => {
    const reads = run(root, { sdkFails: true });
    expect(reads).toContain('sdk archive');
    expect(reads).not.toContain('index.mjs');
    expect(reads).toContain('after.mjs');
  });

  test('uses the normal loader for a standalone CLI, packaged app, changed source or unusable cache', () => {
    const standalone = run(root, { embedded: false });
    expect(standalone).toContain('index.js');
    expect(standalone).toContain('client.js');
    expect(standalone).not.toContain('sdk archive');
    expect(standalone).toContain('index.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-source-fallback-'));
    try {
      const archived = path.join(dir, 'app.asar', 'dsh-runtime');
      fs.cpSync(root, archived, { recursive: true, preserveTimestamps: true });
      patch.apply(archived);
      const packaged = run(archived);
      expect(packaged).toContain('index.js');
      expect(packaged).toContain('client.js');
      expect(packaged).not.toContain('sdk archive');
      expect(packaged).toContain('index.mjs');
      const moved = path.join(dir, 'moved');
      fs.renameSync(archived, moved);
      const movedReads = run(moved);
      expect(movedReads).not.toContain('index.js');
      expect(movedReads).not.toContain('index.mjs');
      const changed = path.join(moved, plugin, 'index.js');
      fs.writeFileSync(changed, 'export const url = import.meta.url\n');
      fs.utimesSync(changed, 1_700_000_000, 1_700_000_000);
      fs.utimesSync(path.join(moved, plugin, 'client.js'), 1_700_000_000, 1_700_000_000);
      fs.utimesSync(path.join(moved, 'node_modules/openai/index.mjs'), 1_700_000_000, 1_700_000_000);
      const reads = run(moved);
      expect(reads).toContain('index.js');
      expect(reads).toContain('client.js');
      expect(reads).toContain('index.mjs');
      expect(reads).not.toContain('probe.js');
      const data = zstdDecompressSync(fs.readFileSync(path.join(moved, payload)));
      const other = Buffer.from(data.toString().replace('module.exports = 42', 'module.exports = 43'));
      expect(other).not.toEqual(data);
      fs.writeFileSync(path.join(moved, payload), zstdCompressSync(other));
      expect(run(moved)).toContain('probe.js');
      fs.writeFileSync(path.join(moved, payload), 'truncated');
      expect(run(moved)).toContain('probe.js');
      fs.unlinkSync(path.join(moved, payload));
      expect(run(moved)).toContain('probe.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('falls back to the SDK on disk when its own archive is corrupted or missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sdk-fallback-'));
    try {
      fs.cpSync(root, dir, { recursive: true });
      patch.apply(dir);
      const archive = path.join(dir, sdkPayload);
      const data = zstdDecompressSync(fs.readFileSync(archive));
      fs.writeFileSync(archive, zstdCompressSync(Buffer.from(data.toString().replace('fixture SDK', 'altered SDK'))));
      expect(run(dir)).toContain('index.mjs');
      fs.unlinkSync(archive);
      expect(run(dir)).toContain('index.mjs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
