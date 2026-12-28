import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'vite';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

import { withWorkbenchReady } from '../vite.build-options';

const workflow = parse(readFileSync('.github/workflows/dsh-workbench.yml', 'utf8'));
const { changes, suites, desktop } = workflow.jobs;
const Result = { Passed: 'success', Skipped: 'skipped', Failed: 'failure', Cancelled: 'cancelled' } as const;
const revision = '0.4.0-rc.1-' + 'a'.repeat(64);
const mac = 'mac-arm64-' + revision;
const win = 'win-x64-' + revision;
const linux = 'linux-x64-' + revision;
const pair = { shard_1: mac, shard_2: mac, windows_smoke: win, linux };

function gate(outputs: Record<string, unknown>, options: {
  single?: boolean;
  extended?: boolean;
  required?: boolean;
  detection?: string;
  matrix?: string;
  installer?: string;
} = {}) {
  const { single = false, extended = false, required = true } = options;
  const needs = {
    changes: {
      result: options.detection ?? Result.Passed,
      outputs: { required: String(required), extended: String(extended) },
    },
    suites: { result: options.matrix ?? Result.Passed, outputs },
    'windows-install': { result: options.installer ?? (extended ? Result.Passed : Result.Skipped) },
  };
  // Exercise the exact metadata-only gate used by the required GitHub check.
  const script = desktop.steps[0].run.match(/^node <<'NODE'\n([\s\S]*)\nNODE\s*$/)?.[1];
  if (!script) throw new Error('Expected an inline Node step');
  return spawnSync(process.execPath, ['-e', script], {
    env: { SINGLE: String(single), CHECK_RESULTS: JSON.stringify(needs) }, encoding: 'utf8',
  }).status;
}

describe('DSH desktop CI', () => {
  test('waits for every Electron bundle even when a preload builds twice', async () => {
    const root = mkdtempSync(join(tmpdir(), 'workbench-vite-'));
    try {
      const ready = join(root, 'ready');
      const entries = withWorkbenchReady([{}, {}], ready);
      const compile = (index: number) => build({
        root, configFile: false, logLevel: 'silent', plugins: entries[index].vite?.plugins,
        build: {
          emptyOutDir: false, lib: { entry: join(root, 'entry.js'), formats: ['cjs'], fileName: () => index + '.js' },
        },
      });
      writeFileSync(join(root, 'entry.js'), 'export const version = 1;');
      await compile(1);
      await compile(1);
      expect(existsSync(ready)).toBe(false);
      await compile(0);
      expect(readFileSync(ready, 'utf8')).toBe('ready\n');
      for (const id of ['windows', 'exercise']) {
        const step = suites.steps.find((item: { id?: string }) => item.id === id);
        expect(step.env.WORKBENCH_BUILD_READY).toContain('runner.temp');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('queues both native targets alongside either Mac plan', () => {
    expect(workflow.on.pull_request).toBeNull();
    expect(suites.needs).toBe('changes');
    expect(suites.strategy['fail-fast']).toBe(false);
    expect(suites.strategy['max-parallel']).toBeUndefined();
    expect(suites.strategy.matrix.include).toEqual([
      { shard: 'windows', os: 'windows-2025' },
      { shard: 'linux', os: 'ubuntu-24.04' },
    ]);
    expect(suites['runs-on']).toContain("matrix.os || 'macos-15'");
    expect(workflow.jobs['windows-install'].needs).toBe('changes');
    expect(desktop.needs).toEqual(['changes', 'suites', 'windows-install']);
    expect(desktop.if).toContain('always()');
    const steps = suites.steps as { run?: string; if?: string }[];
    for (const cmd of ['dsh:runtime:host', 'dsh:runtime:verify', 'dsh:upgrade-check']) {
      expect(steps).toContainEqual({ run: 'npm run ' + cmd });
    }
    expect(steps).toContainEqual({ run: 'npm run dsh:e2e', if: "matrix.shard != '1'" });
    expect(steps).toContainEqual({ run: 'npm run setup:mingit -- --required', if: "runner.os == 'Windows'" });
    expect(changes.env.EXTENDED).toContain('schedule');
    expect(changes.env.EXTENDED).toContain('release/');
  });

  test('requires a matching Windows and Linux result with one or two Macs', () => {
    expect(gate(pair)).toBe(0);
    expect(gate({ shard_all: mac, windows_smoke: win, linux }, { single: true })).toBe(0);
    expect(gate(pair, { single: true })).toBe(1);
    for (const name of Object.keys(pair)) {
      expect(gate({ ...pair, [name]: undefined })).toBe(1);
      expect(gate({ ...pair, [name]: 'different-runtime' })).toBe(1);
    }
    expect(gate({ ...pair, windows_smoke: linux, linux: win })).toBe(1);
    expect(gate({ ...pair, linux: linux.replace('0.4.0', '0.3.0') })).toBe(1);
  });

  test('extended runs require both the full Windows plan and installer validation', () => {
    const full = { shard_1: mac, shard_2: mac, windows_all: win, linux };
    expect(gate(full, { extended: true })).toBe(0);
    expect(gate(pair, { extended: true })).toBe(1);
    for (const installer of [Result.Skipped, Result.Cancelled, Result.Failed]) {
      expect(gate(full, { extended: true, installer })).toBe(1);
    }
  });

  test('only a confirmed unrelated PR may skip the matrix', () => {
    const docs = { required: false, matrix: Result.Skipped };
    expect(gate({}, docs)).toBe(0);
    expect(gate({}, { ...docs, detection: Result.Failed })).toBe(1);
    expect(gate({}, { ...docs, extended: true })).toBe(1);
    for (const matrix of [Result.Skipped, Result.Cancelled, Result.Failed]) {
      expect(gate(pair, { matrix })).toBe(1);
    }
  });
});
