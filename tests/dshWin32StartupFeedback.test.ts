import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/24-win32-startup-feedback.cjs`);

describe('DSH Windows startup feedback', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-win32-launch-'));
  const runner = path.join(root, 'node_modules/@deepseek-ai/dsh-subprocess-local/lib/runner.js');
  const native = path.join(root, 'node_modules/@deepseek-ai/dsh-win32-process/lib/index.js');
  let launch: (process: unknown, targetArgv: string[], host: () => void, internals: unknown) => Promise<void>;

  beforeAll(async () => {
    fs.mkdirSync(path.dirname(runner), { recursive: true });
    fs.mkdirSync(path.dirname(native), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(runner, `
      class WindowsJobRunner {
        constructor(argv, host, internals) { this.run = () => host(argv, internals); }
      }
      export async function launch(process, targetArgv, host, internals) {
        await new WindowsJobRunner(targetArgv, host, internals).run();
      }
    `);
    const site = '{ dwFlags: 257,\n\t\t\twShowWindow: 0, }';
    fs.writeFileSync(native, `[${site}, ${site}]`);
    patch.apply(root);
    patch.apply(root);
    launch = (await import(/* @vite-ignore */ pathToFileURL(runner).href)).launch;
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test.each([
    { available: true, posted: true },
    { available: true, posted: false },
    { available: false, posted: false },
  ])('starts the command once with koffi=$available and post=$posted', async ({ available, posted }) => {
    const get = vi.fn();
    const post = vi.fn(() => posted);
    const loadKoffi = vi.fn(() => {
      if (!available) throw new Error('missing native module');
      return {
        load: () => ({
          func: (signature: string) => {
            if (signature.includes('GetMessageW')) return get;
            if (signature.includes('PostThreadMessageW')) return post;
            return () => 42;
          },
        }),
      };
    });
    const target = ['pwsh.exe', '-Command', 'Get-Date'];
    const host = vi.fn();
    const internals = {};
    await launch({
      platform: 'win32', versions: { electron: '43.9.2' }, env: { ELECTRON_RUN_AS_NODE: '1' },
      getBuiltinModule: () => ({ createRequire: () => loadKoffi }),
    }, target, host, internals);
    expect(loadKoffi).toHaveBeenCalledExactlyOnceWith('koffi');
    expect(post).toHaveBeenCalledTimes(available ? 1 : 0);
    expect(get).toHaveBeenCalledTimes(posted ? 1 : 0);
    if (posted) {
      expect(post).toHaveBeenCalledWith(42, 0x8000, 0, 0);
      expect(get).toHaveBeenCalledWith(expect.any(Buffer), null, 0x8000, 0x8000);
    }
    expect(host).toHaveBeenCalledExactlyOnceWith(target, internals);
  });

  test('keeps hidden windows and inherited handles at both native launch sites', () => {
    expect(runInNewContext(fs.readFileSync(native, 'utf8'))).toEqual([
      { dwFlags: 0x181, wShowWindow: 0 },
      { dwFlags: 0x181, wShowWindow: 0 },
    ]);
  });
});
