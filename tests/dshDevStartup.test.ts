import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { dsh, scripts } from '../package.json';

const require = createRequire(import.meta.url);
const { resolveTarCommand } = require('../scripts/dsh-tar.cjs');
const { BUILDER_VERSION, PATCH_SENTINELS } = require('../scripts/build-dsh-runtime.cjs') as {
  BUILDER_VERSION: number;
  PATCH_SENTINELS: Array<{
    patch: string;
    platform?: NodeJS.Platform;
    file: string;
    expect: string;
    occurrences?: number;
    minOccurrences?: number;
  }>;
};

function hostTargetId(): string {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  if (process.platform === 'win32') return 'win-x64';
  return 'linux-x64';
}

function hashPatchDir(dir: string): string {
  const hash = crypto.createHash('sha256');
  const files = fs.readdirSync(dir).filter((name) => /\.[cm]js$/.test(name)).sort();
  for (const name of files) {
    hash.update(name);
    hash.update(fs.readFileSync(path.join(dir, name)));
  }
  return hash.digest('hex');
}

describe('DSH development startup', () => {
  test('keeps checkout snapshots and interrupted writes out of standalone runtime archives', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh dev pack '));
    const target = 'win-x64';
    const runtime = path.join(root, 'vendor', 'dsh-runtime', target);
    try {
      fs.mkdirSync(path.join(root, 'scripts'));
      for (const file of ['pack-dsh-runtime.cjs', 'dsh-tar.cjs']) {
        fs.copyFileSync(path.resolve('scripts', file), path.join(root, 'scripts', file));
      }
      fs.mkdirSync(path.join(runtime, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(runtime, 'runtime-build-info.json'), JSON.stringify({ target, dshVersion: dsh.version }));
      for (const file of ['bin.js', 'lobsterai-startup.zst', 'lobsterai-bundles.zst', 'lobsterai-bundles.zst.partial']) {
        fs.writeFileSync(path.join(runtime, 'lib', file), file);
      }
      const pack = spawnSync(process.execPath, ['scripts/pack-dsh-runtime.cjs', target, 'packed'], { cwd: root, encoding: 'utf8' });
      expect(pack.status, pack.stderr).toBe(0);
      const archive = path.join(root, 'packed', `dsh-runtime-${dsh.version}-${target}.tar.gz`);
      const list = spawnSync(resolveTarCommand(), ['-tzf', archive], { encoding: 'utf8' });
      expect(list.status, list.stderr).toBe(0);
      expect(list.stdout).toContain('lib/bin.js');
      expect(list.stdout).toContain('lib/lobsterai-startup.zst');
      expect(list.stdout).not.toContain('lobsterai-bundles.zst');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('checks the host runtime before cleaning or compiling and keeps one check across aliases', () => {
    const steps = scripts['electron:dev'].split(' && ');
    expect(steps[0]).toBe('npm run dsh:runtime:host');
    expect(steps.slice(1)).not.toContain(steps[0]);
    expect(scripts['electron:dev:dsh']).toBe('npm run electron:dev');
  });

  test('reuses a complete build only when the installed DSH matches its build record', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dev-startup-'));
    const target = hostTargetId();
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
      const sourcePatches = path.resolve('scripts', 'dsh-patches', dsh.version);
      const copiedPatches = path.join(root, 'scripts', 'dsh-patches', dsh.version);
      fs.cpSync(sourcePatches, copiedPatches, { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dsh }));
      for (const file of [
        'lib/bin.js', 'lib/lobsterai-startup.zst', 'lib/lobsterai-openai.zst',
        'node_modules/zod/package.json', 'package-manager/pnpm/package.json',
        'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html',
      ]) {
        fs.mkdirSync(path.dirname(path.join(runtime, file)), { recursive: true });
        fs.writeFileSync(path.join(runtime, file), '{}');
      }
      const sentinelContents = new Map<string, string[]>();
      for (const sentinel of PATCH_SENTINELS) {
        // The builder checks only the active platform. Several targets share the same patch sites.
        if (sentinel.platform && sentinel.platform !== process.platform) continue;
        const count = sentinel.occurrences ?? sentinel.minOccurrences ?? 1;
        const lines = sentinelContents.get(sentinel.file) ?? [];
        for (let i = 0; i < count; i += 1) lines.push(sentinel.expect);
        sentinelContents.set(sentinel.file, lines);
      }
      for (const [relFile, lines] of sentinelContents) {
        const fullPath = path.join(runtime, ...relFile.split('/'));
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, `${lines.join('\n')}\n`);
      }
      fs.writeFileSync(path.join(runtime, 'runtime-build-info.json'), JSON.stringify({
        target,
        dshVersion: dsh.version,
        pnpmVersion: dsh.pnpm,
        patchHash: hashPatchDir(copiedPatches),
        builderVersion: BUILDER_VERSION,
      }));
      const manifest = path.join(runtime, 'package.json');
      fs.writeFileSync(manifest, JSON.stringify({ name: dsh.npm, version: dsh.version }));
      const valid = run();
      expect(valid.status, valid.stderr || valid.stdout).toBe(0);

      if (process.platform === 'win32') {
        for (const name of ['lobsterai-startup.zst', 'lobsterai-openai.zst']) {
          const archive = path.join(runtime, 'lib', name);
          fs.unlinkSync(archive);
          expect(run().stdout).toContain('Building dsh runtime');
          fs.writeFileSync(archive, '{}');
        }
      }

      fs.writeFileSync(manifest, JSON.stringify({ name: dsh.npm, version: '0.0.0-stale' }));
      const stale = run();
      expect(stale.stdout).toContain('Building dsh runtime');
      expect(stale.status).toBe(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
