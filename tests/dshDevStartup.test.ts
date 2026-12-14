import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { dsh, scripts } from '../package.json';

describe('DSH development startup', () => {
  test('checks the host runtime before cleaning or compiling and keeps one check across aliases', () => {
    const steps = scripts['electron:dev'].split(' && ');
    expect(steps[0]).toBe('npm run dsh:runtime:host');
    expect(steps.slice(1)).not.toContain(steps[0]);
    expect(scripts['electron:dev:dsh']).toBe('npm run electron:dev');
  });

  test('reuses a complete build only when the installed DSH matches its build record', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dev-startup-'));
    const target = 'mac-arm64';
    const runtime = path.join(root, 'vendor', 'dsh-runtime', target);
    const builder = path.join(root, 'scripts', 'build-dsh-runtime.cjs');
    // Keep npm off PATH so a cache miss stops at npm pack without downloading anything.
    const run = () => spawnSync(process.execPath, [builder, target], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: '', SystemRoot: process.env.SystemRoot, TMPDIR: root, TMP: root, TEMP: root },
    });
    try {
      fs.mkdirSync(path.dirname(builder));
      for (const file of ['build-dsh-runtime.cjs', 'dsh-tar.cjs']) {
        fs.copyFileSync(path.resolve('scripts', file), path.join(root, 'scripts', file));
      }
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dsh }));
      for (const file of [
        'lib/bin.js', 'node_modules/zod/package.json', 'package-manager/pnpm/package.json',
        'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html',
      ]) {
        fs.mkdirSync(path.dirname(path.join(runtime, file)), { recursive: true });
        fs.writeFileSync(path.join(runtime, file), '{}');
      }
      fs.writeFileSync(path.join(runtime, 'runtime-build-info.json'), JSON.stringify({
        target, dshVersion: dsh.version, pnpmVersion: dsh.pnpm, patchHash: 'none', builderVersion: 4,
      }));
      const manifest = path.join(runtime, 'package.json');
      fs.writeFileSync(manifest, JSON.stringify({ name: dsh.npm, version: dsh.version }));
      expect(run().status).toBe(0);

      fs.writeFileSync(manifest, JSON.stringify({ name: dsh.npm, version: '0.0.0-stale' }));
      const stale = run();
      expect(stale.stdout).toContain('Building dsh runtime');
      expect(stale.status).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
