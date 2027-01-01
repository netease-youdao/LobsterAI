import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const jobs = workflow.jobs;
const steps = jobs['changed-files'].steps;
const filters: Record<string, string[]> = parse(steps.find((step: { id?: string }) => step.id === 'changes').with.filters);
const planScript = steps.find((step: { id?: string }) => step.id === 'plan').run;
const Result = { Success: 'success', Skipped: 'skipped', Failure: 'failure', Cancelled: 'cancelled' } as const;

// Execute the exact node steps shipped to Actions, including their failure paths.
function runNodeStep(run: string, env: Record<string, string>) {
  const script = run.match(/^node <<'NODE'\n([\s\S]*)\nNODE\s*$/)?.[1];
  if (!script) throw new Error('Expected an inline Node step');
  return spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
}

function plan(files: string[], all = false, event = 'pull_request'): Record<string, boolean> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-plan-'));
  const output = path.join(dir, 'output');
  try {
    const changes = Object.fromEntries(Object.entries(filters).map(([key, patterns]) =>
      [key, String(files.some(file => patterns.some(pattern => path.matchesGlob(file, pattern))))]));
    const result = runNodeStep(planScript, {
      GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: event, RUN_ALL: String(all), CHANGES: all ? '' : JSON.stringify(changes),
    });
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(readFileSync(output, 'utf8').trim().replace(/^plan=/, ''));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verify(required: Record<string, boolean>, overrides: Record<string, unknown> = {}) {
  const needs = {
    'changed-files': { result: Result.Success, outputs: { plan: JSON.stringify(required) } },
    lint: { result: Result.Success },
    ...Object.fromEntries(Object.entries(required).map(([name, run]) => [name, {
      result: run ? Result.Success : Result.Skipped,
      outputs: { shard_1: 'passed', shard_2: 'passed' },
    }])),
    ...overrides,
  };
  return runNodeStep(jobs.verify.steps[0].run, { CHECK_RESULTS: JSON.stringify(needs) }).status;
}

describe('CI coverage', () => {
  test.each([
    ['src/renderer/App.tsx'], ['src/main/main.ts'], ['remote-workers.config.ts'],
    ['index.html'], ['vite.build-options.ts'], ['package-lock.json'], ['.github/workflows/ci.yml'],
  ])('builds, type-checks and tests changes to %s', file => {
    expect(plan([file])).toMatchObject({ 'build-renderer': true, 'build-main': true, 'build-skills': false, test: true });
  });

  test.each(['dsh-bundles/lobsterai-host/index.js', 'scripts/dsh-patches/0.4/example.patch'])(
    'tests and checks the host when only %s changes', file => {
      expect(plan([file])).toMatchObject({ 'build-main': true, test: true });
    });

  test.each(['dsh-plugins/dsh-darkline-pdf/plugins/pdf-service.mjs', 'dsh-plugins/dsh-darkline-pdf/tests/plugin.test.ts'])(
    'requires Vitest for standalone plugin changes to %s', file => {
      const required = plan([file]);
      expect(required).toMatchObject({ test: true, 'build-main': false, 'build-renderer': false, runtime: false });
      expect(verify(required, { test: { result: Result.Skipped } })).toBe(1);
    });

  test('handles mixed changes, tests alone and an incomplete PR file list', () => {
    expect(plan(['README.md', 'SKILLs/email/run.js'])).toMatchObject({ 'build-skills': true, test: true });
    expect(plan(['tests/a.test.ts'])).toEqual({
      'build-renderer': false, 'build-main': false, 'build-skills': false, test: true,
      runtime: false, ios: false, harmony: false,
    });
    expect(plan([], true)).toEqual({
      'build-renderer': true, 'build-main': true, 'build-skills': true, test: true,
      runtime: true, ios: true, harmony: true,
    });
    expect(plan([], true, 'push')).toMatchObject({ runtime: false, ios: false, harmony: false });
    expect(runNodeStep(planScript, { RUN_ALL: 'false', CHANGES: '{}' }).status).toBe(1);
  });

  test.each([
    ['runtime', 'openclaw-check', 'dsh-bundles/lobsterai-host/index.js'],
    ['ios', 'ios-open-source-audit', 'apps/ios/Config/Local.xcconfig'],
    ['harmony', 'harmony-open-source-audit', 'apps/harmony/scripts/audit-open-source.mjs'],
  ])('gates %s on every applicable PR', (job, file, sample) => {
    const name = `.github/workflows/${file}.yml`;
    expect(jobs[job].uses).toBe(`./${name}`);
    expect(parse(readFileSync(name, 'utf8')).on).toHaveProperty('workflow_call');
    expect(plan([name])[job]).toBe(true);
    const required = plan([sample]);
    expect(required[job]).toBe(true);
    for (const result of [Result.Failure, Result.Cancelled, Result.Skipped]) {
      expect(verify(required, { [job]: { result } })).toBe(1);
    }
  });

  test('checks both mobile apps when changing the shared hook', () => {
    expect(plan(['.husky/pre-commit'])).toMatchObject({ ios: true, harmony: true });
    expect(workflow.on.pull_request).toBeNull();
    expect(jobs.verify.if).toBe('${{ always() }}');
  });

  test('both matrix shards must finish even when the other fails', () => {
    expect(jobs.test.strategy).toMatchObject({ 'fail-fast': false, matrix: { shard: [1, 2] } });
    expect(jobs.test.steps.at(-1).run).toContain('npm test -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}');
    expect(jobs.verify.needs.sort()).toEqual(Object.keys(jobs).filter(name => name !== 'verify').sort());
    const full = plan([], true);
    expect(verify(full)).toBe(0);
    for (const result of [Result.Failure, Result.Cancelled, Result.Skipped]) {
      expect(verify(full, { test: { result } })).toBe(1);
    }
    expect(verify(full, { test: { result: Result.Success, outputs: { shard_1: 'passed' } } })).toBe(1);
    expect(verify(full, { 'build-main': { result: Result.Skipped } })).toBe(1);
  });

  test('only deliberately skipped checks are accepted', () => {
    const docs = plan(['docs/guide.md']);
    expect(Object.values(docs).some(Boolean)).toBe(false);
    expect(verify(docs)).toBe(0);
    expect(verify(docs, { lint: { result: Result.Skipped } })).toBe(1);
    expect(verify(docs, { 'build-skills': { result: Result.Failure } })).toBe(1);
  });
});

describe('Security gate', () => {
  const security = parse(readFileSync('.github/workflows/security.yml', 'utf8'));
  const gate = security.jobs['security-required'];
  const checks = ['secrets-scan', 'dependency-audit', 'skills-audit', 'codeql', 'dependency-review'];

  test('keeps the full audits and blocks new high or critical dependencies', () => {
    expect(security.on.pull_request).toBeNull();
    expect(gate.needs).toEqual(checks);
    expect(gate.if).toBe("${{ always() && github.event_name == 'pull_request' }}");
    const reviewSteps = security.jobs['dependency-review'].steps;
    expect(reviewSteps.find((step: { id: string }) => step.id === 'github-review').with).toMatchObject({
      'fail-on-severity': 'high', 'fail-on-scopes': 'runtime, development, unknown',
    });
    const options = reviewSteps.find((step: { id: string }) => step.id === 'osv-review').with['scan-args'];
    expect(options).toContain('--old=base.json');
    expect(options).toContain('--new=merged.json');
    expect(options).toContain('--fail-on-vuln=true');
    expect(reviewSteps.at(-1).run).toContain('test "$GITHUB_REVIEW" = success || test "$OSV_REVIEW" = success');
  });

  test('rejects missing, failed, cancelled or unexpectedly skipped checks', () => {
    const results = Object.fromEntries(checks.map(name => [name, { result: Result.Success }]));
    const status = (changes: Record<string, unknown>) => runNodeStep(gate.steps[0].run, {
      CHECK_RESULTS: JSON.stringify({ ...results, ...changes }),
    }).status;
    expect(status({})).toBe(0);
    for (const name of checks) {
      expect(status({ [name]: undefined })).toBe(1);
      for (const result of [Result.Failure, Result.Cancelled, Result.Skipped]) {
        expect(status({ [name]: { result } })).toBe(1);
      }
    }
  });
});
