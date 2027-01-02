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
const boot = 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js';
const manifest = 'node_modules/plain/package.json';
const scoped = 'node_modules/@fixture/plain/package.json';
const nested = 'node_modules/other/node_modules/plain/package.json';
const profile = 'profile/node_modules/plain/package.json';
const manifests = [manifest, scoped, nested, profile];
const json = 'node_modules/@earendil-works/pi-ai/dist/providers/data/model.json';
const cjs = 'node_modules/yaml/dist/probe.js';
const receiver = 'node_modules/ws/lib/receiver.js';
const unknown = 'node_modules/yaml/dist/fallback.js';
const queue = 'node_modules/yocto-queue/index.js';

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
    import { existsSync, readFileSync } from 'node:fs';
    import { createRequire } from 'node:module';
    import { fileURLToPath } from 'node:url';
    import assert from 'node:assert/strict';
    export async function runCli(fail) {
      const { readItem } = await import('../${boot}');
      for (const name of ${JSON.stringify(manifests)}) {
        const anchor = fileURLToPath(new URL('../' + name, import.meta.url));
        if (!existsSync(anchor)) await assert.rejects(readItem({ anchor }), { code: 'ENOENT' });
        else assert.deepEqual(await readItem({ anchor }), JSON.parse(readFileSync(anchor, 'utf8')));
      }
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
      assert.equal((await import('../${receiver}')).default, 17);
      assert.equal((await import('../${unknown}')).default, 19);
      assert.equal((await import('../${queue}')).source, new URL('../${queue}', import.meta.url).href);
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
  for (const [i, name] of manifests.entries()) write(name, JSON.stringify({ version: '1.0.' + i }));
  write(path.dirname(boot) + '/../package.json', '{"type":"module"}');
  write(boot, `
    import { readFile as disk } from 'node:fs/promises';
    export const reads = [];
    const readFile = (file, encoding) => { reads.push(file); return disk(file, encoding); };
    export async function readItem(item) {
      if (item.manifest === void 0) item.manifest = JSON.parse(await readFile(item.anchor, "utf8"));
      return item.manifest;
    }
  `);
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
  write('node_modules/yaml/package.json', '{}');
  write(cjs, 'module.exports = 42;');
  write(unknown, 'module.exports = 19;');
  write('node_modules/ws/package.json', '{}');
  write(receiver, 'module.exports = 17;');
  write('node_modules/yocto-queue/package.json', '{"type":"module"}');
  write(queue, 'export const source = import.meta.url;');
  write(api + '../../package.json', '{"type":"module"}');
  write(api + 'lazy.js', 'export const lazyApi = load => load;');
  for (const [name, factory] of providers) {
    write(api + name + '.lazy.js', `import { lazyApi } from "./lazy.js";
export const ${factory} = () => lazyApi(() => import("./${name}.js"));`);
    write(api + name + '.js', 'export { default } from "openai";');
  }
  write('node_modules/openai/package.json', '{"exports":"./index.mjs"}');
  write('node_modules/openai/index.mjs', `
    if (process.env.FIXTURE_MODE === 'sdk-fail') throw new Error('SDK failed');
    export { default } from './client.mjs';
  `);
  write('node_modules/openai/client.mjs', "export default 'fixture SDK';");
  write('node_modules/openai/after.mjs', 'export default true;');
  write('profile/plugin.mjs', "export const value = 'profile';");
  write('probe.mjs', `
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    import fs from 'node:fs';
    import { fileURLToPath } from 'node:url';
    import assert from 'node:assert/strict';
    const disk = [];
    const { open, close } = fs;
    const active = new Set();
    let closed = 0;
    fs.open = function (file, flags, callback) {
      if (!(file instanceof URL) || !file.pathname.endsWith('/package.json')) return open.apply(this, arguments);
      assert(file.href.startsWith(new URL('./node_modules/', import.meta.url).href));
      assert.equal(flags, 'r');
      if (file.pathname.endsWith('/yaml/package.json')) disk.push('prime manifest');
      return open(file, flags, (error, fd) => {
        if (!error) active.add(fd);
        callback(error, fd);
      });
    };
    fs.close = function (fd, done) {
      if (active.delete(fd)) closed++;
      return close(fd, done);
    };
    process.once('beforeExit', () => {
      assert.equal(active.size, 0);
      assert.equal(closed > 0, disk.includes('prime manifest'));
    });
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (String(file).endsWith('lobsterai-startup.zst')) disk.push('startup archive');
      if (String(file).endsWith('lobsterai-openai.zst')) disk.push('sdk archive');
      return read.call(this, file, ...args);
    };
    syncBuiltinESMExports();
    const observer = registerHooks({ load(url, context, next) {
      if (url.startsWith('file:') && (!url.endsWith('.json') || context.importAttributes?.type === 'json')) {
        disk.push(url.endsWith('/${queue}') ? '${queue}' : url.slice(url.lastIndexOf('/') + 1));
      }
      return next(url, context);
    } });
    const { runCli } = await import('./lib/bin.js');
    if (process.env.FIXTURE_MODE === 'fail') await assert.rejects(runCli(true), /boot failed/);
    else await runCli(false);
    const boot = await import('./${boot}');
    const anchor = name => fileURLToPath(new URL('./' + name, import.meta.url));
    for (const name of ${JSON.stringify(manifests)}) {
      if (boot.reads.includes(anchor(name))) disk.push(name);
    }
    const count = boot.reads.length;
    await boot.readItem({ anchor: anchor('${scoped}') });
    assert.equal(boot.reads.length, count + 1);
    await import('./${plugin}late.js');
    const ui = await import('./${client}');
    if (ui.reads) disk.push('client.js');
    const before = ui.reads;
    ui.read();
    assert.equal(ui.reads, before + 1);
    if (process.env.FIXTURE_MODE !== 'fail') {
      const provider = await import('./${api}' + process.env.FIXTURE_PROVIDER + '.lazy.js');
      const load = Object.values(provider)[0]();
      assert(!disk.includes('sdk archive'));
      if (process.env.FIXTURE_MODE === 'sdk-fail') await assert.rejects(load(), /SDK failed/);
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

function run(cwd: string, {
  fail = false, embedded = true, provider = providers[0][0], sdkFails = false, args = [] as string[],
} = {}): string[] {
  const child = spawnSync(process.execPath, ['probe.mjs', ...args], {
    cwd, encoding: 'utf8', env: {
      ...process.env, LOBSTERAI_DSH_BRIDGE_URL: embedded ? 'fixture' : '',
      FIXTURE_PROVIDER: provider, FIXTURE_MODE: fail ? 'fail' : sdkFails ? 'sdk-fail' : 'success',
    },
  });
  expect(child.status, child.error?.message ?? child.stderr).toBe(0);
  if (!embedded) expect(child.stderr).not.toContain('[DshStartup]');
  const disk: string[] = JSON.parse(child.stdout);
  expect(disk.filter(name => name === 'prime manifest')).toHaveLength(disk.includes('startup archive') ? 1 : 0);
  if (disk.includes('startup archive')) {
    expect(disk.indexOf('prime manifest')).toBeLessThan(disk.indexOf('startup archive'));
  }
  return disk;
}

function archivePaths(dir: string): string[] {
  const data = zstdDecompressSync(fs.readFileSync(path.join(dir, payload)));
  const files = JSON.parse(data.toString('utf8', 0, data.indexOf(10)));
  return files.map(([name]: [string]) => 'node_modules/' + name);
}

describe('Windows loose DSH runtime sources', () => {
  test('keeps only selected dependency sources and applies the pinned transform once', () => {
    expect(patch.platform).toBe('win32');
    const contents = fs.readFileSync(path.join(root, entry), 'utf8');
    expect(contents.match(/enableStartupSources\(/g)).toHaveLength(1);
    const paths = archivePaths(root);
    expect(paths.filter(name => !name.startsWith(api) && !name.endsWith('/package.json'))).toEqual([
      plugin + 'index.js', plugin + 'late.js', plugin + 'client.js', client, boot, json, cjs, receiver, unknown, queue,
    ].sort());
    expect(paths).toEqual(expect.arrayContaining([manifest, scoped]));
    expect(paths).not.toContain('node_modules/yaml/package.json');
    expect(paths).not.toContain('node_modules/@deepseek-ai/dsh-app-boot/package.json');
    expect(paths).not.toContain(nested);
  });

  test('caches only DSH source manifests outside the web bundles, keeping both source sets', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-web-deps-'));
    const prefix = 'node_modules/@deepseek-ai/dsh-';
    const add = (name: string, pkg: object) => {
      const target = path.join(dir, prefix + name);
      fs.mkdirSync(path.join(target, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(target, 'lib/index.js'), 'export {};');
      fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(pkg));
    };
    try {
      fs.cpSync(root, dir, { recursive: true });
      add('base', { dependencies: { '@deepseek-ai/dsh-common': '*' } });
      add('common', { peerDependencies: { '@deepseek-ai/dsh-app-boot': '*' } });
      add('web-app', { optionalDependencies: { '@deepseek-ai/dsh-ui': '*', '@deepseek-ai/dsh-absent': '*' } });
      add('ui', { dependencies: { '@deepseek-ai/dsh-web-app': '*' } });
      add('sdk', { dependencies: { '@deepseek-ai/dsh-fixture': '*' } });
      patch.apply(dir);
      const paths = archivePaths(dir);
      for (const name of ['base', 'web-app', 'ui', 'common', 'app-boot']) {
        expect(paths).toContain(prefix + name + '/lib/index.js');
        expect(paths).not.toContain(prefix + name + '/package.json');
      }
      for (const name of ['sdk', 'fixture']) {
        expect(paths).toContain(prefix + name + '/lib/index.js');
        expect(paths).toContain(prefix + name + '/package.json');
      }
      expect(paths).not.toContain('node_modules/yaml/package.json');
      const first = fs.readFileSync(path.join(dir, payload));
      patch.apply(dir);
      expect(fs.readFileSync(path.join(dir, payload))).toEqual(first);

      const web = path.join(dir, prefix + 'web-app');
      const external = path.join(dir, 'local-web');
      fs.renameSync(web, external);
      fs.symlinkSync(external, web, 'junction');
      patch.apply(dir);
      const fallback = archivePaths(dir);
      expect(fallback).not.toContain(prefix + 'web-app/package.json');
      expect(fallback).not.toContain(prefix + 'sdk/package.json');
      expect(fallback).toContain(manifest);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  test('requires the pinned installation read before archiving the boot module', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-manifest-read-'));
    try {
      fs.cpSync(root, dir, { recursive: true });
      const file = path.join(dir, boot);
      const read = 'JSON.parse(await readFile(item.anchor, "utf8"))';
      for (const changed of [read + ';' + read, 'JSON.parse(await readFile(other))']) {
        fs.writeFileSync(file, changed);
        expect(() => patch.apply(dir)).toThrow('Unexpected DSH installation manifest read');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([true, false])('keeps module identity and releases the hook after boot, failure=%s', fail => {
    const reads = run(root, { fail });
    for (const name of ['index.js', 'model.json', 'probe.js', 'client.js', manifest, scoped]) expect(reads).not.toContain(name);
    for (const name of ['index.js?reload', 'plugin.mjs', 'late.js', nested, profile]) expect(reads).toContain(name);
  });

  test('leaves linked installation packages on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-source-link-'));
    try {
      fs.cpSync(root, dir, { recursive: true });
      const linked = path.dirname(path.join(dir, manifest));
      fs.renameSync(linked, path.join(dir, 'local-package'));
      fs.symlinkSync(path.join(dir, 'local-package'), linked, 'junction');
      patch.apply(dir);
      const reads = run(dir);
      expect(reads).toContain(manifest);
      expect(reads).not.toContain(scoped);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('only infers CommonJS for known untyped imports and respects explicit ESM', () => {
    const reads = run(root);
    expect(reads).not.toContain('receiver.js');
    expect(reads).toContain('fallback.js');
    expect(reads).not.toContain(queue);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-source-esm-'));
    try {
      fs.cpSync(root, dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules/ws/package.json'), '{"type":"module"}');
      fs.writeFileSync(path.join(dir, receiver), 'export default 17;');
      patch.apply(dir);
      expect(run(dir)).not.toContain('receiver.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  test.each([
    'web --port 12345 --no-open', '--profile web', '--profile=web',
    '--profile lobsterai --no-open --host 127.0.0.1 --port 0', 'lobsterai', '--profile=lobsterai',
  ])(
    'loads loose web sources and the lazy SDK in separate scopes for %s', command => {
      const reads = run(root, { embedded: false, args: command.split(' ') });
      expect(reads.filter(name => name.endsWith(' archive'))).toEqual(['startup archive', 'sdk archive']);
      expect(reads).not.toContain(manifest);
      for (const name of ['index.js', 'client.js', 'index.mjs', 'receiver.js']) expect(reads).not.toContain(name);
      for (const name of ['late.js', 'after.mjs']) expect(reads).toContain(name);
    },
  );

  test.each([
    '', '--version', 'web --version', 'plugin --profile web add web', 'headless web', 'tui --patch web',
    '--profile lobsterai --dump-config', 'plugin --profile lobsterai list', '--patch lobsterai',
    'web --help', 'web --dump-config', '--profile web --dump-default-config', '--profile=web --dump-config-schema',
  ])('skips both archives for standalone %s', command => {
    const reads = run(root, { embedded: false, args: command ? command.split(' ') : [] });
    expect(reads).not.toContain('startup archive');
    expect(reads).toContain(manifest);
    expect(reads).not.toContain('sdk archive');
    expect(reads).toContain('index.js');
    expect(reads).toContain('index.mjs');
  });

  test('uses the normal loader for a packaged app, changed source or unusable cache', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-source-fallback-'));
    try {
      const archived = path.join(dir, 'app.asar', 'dsh-runtime');
      fs.cpSync(root, archived, { recursive: true, preserveTimestamps: true });
      patch.apply(archived);
      for (const packaged of [run(archived), run(archived, { embedded: false, args: ['web'] })]) {
        expect(packaged).toContain('index.js');
        expect(packaged).toContain(manifest);
        expect(packaged).toContain('client.js');
        expect(packaged).not.toContain('startup archive');
        expect(packaged).not.toContain('sdk archive');
        expect(packaged).toContain('index.mjs');
      }
      const moved = path.join(dir, 'moved');
      fs.renameSync(archived, moved);
      const movedReads = run(moved);
      expect(movedReads).not.toContain('index.js');
      expect(movedReads).not.toContain('index.mjs');
      expect(movedReads).not.toContain(scoped);
      expect(movedReads).not.toContain(manifest);
      const changedManifest = path.join(moved, manifest);
      fs.writeFileSync(changedManifest, '{"version":"2.0.0"}');
      fs.utimesSync(changedManifest, 1_700_000_000, 1_700_000_000);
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
      expect(reads).toContain(manifest);
      expect(reads).not.toContain(scoped);
      fs.unlinkSync(changedManifest);
      expect(run(moved)).toContain(manifest);
      const data = zstdDecompressSync(fs.readFileSync(path.join(moved, payload)));
      const other = Buffer.from(data.toString().replace('module.exports = 42', 'module.exports = 43'));
      expect(other).not.toEqual(data);
      fs.writeFileSync(path.join(moved, payload), zstdCompressSync(other));
      expect(run(moved)).toEqual(expect.arrayContaining(['probe.js', scoped]));
      fs.writeFileSync(path.join(moved, payload), 'truncated');
      expect(run(moved)).toContain('probe.js');
      fs.unlinkSync(path.join(moved, payload));
      expect(run(moved)).toContain('probe.js');
      const web = run(moved, { embedded: false, args: ['web'] });
      expect(web).toContain(scoped);
      expect(web).toContain('receiver.js');
      expect(web).not.toContain('client.mjs');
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
      const web = run(dir, { embedded: false, args: ['web'] });
      expect(web).not.toContain('receiver.js');
      expect(web).toContain('index.mjs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
