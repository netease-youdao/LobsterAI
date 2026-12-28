import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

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
