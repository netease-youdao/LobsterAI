import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { build } from 'vite';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

import { withWorkbenchReady } from '../vite.build-options';

const { Tier, changedTier, classify, shards } = createRequire(import.meta.url)('../scripts/dsh-workbench/ci-plan.cjs');
const workflow = parse(readFileSync('.github/workflows/dsh-workbench.yml', 'utf8'));
const release = parse(readFileSync('.github/workflows/build-platforms.yml', 'utf8'));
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
  tier?: string;
  detection?: string;
  matrix?: string;
  installer?: string;
} = {}) {
  const { single = false, extended = false, tier = extended ? Tier.Full : Tier.Mac } = options;
  const needs = {
    changes: {
      result: options.detection ?? Result.Passed,
      outputs: { tier, extended: String(extended) },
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

  test.each([
    ['src/renderer/App.tsx', Tier.None],
    ['README.md', Tier.None],
    ['dsh-bundles/lobsterai-host/index.js', Tier.Linux],
    ['src/main/libs/dsh/dshProviderSync.ts', Tier.Linux],
    ['src/main/libs/agentEngine/dshExternalEventTranslator.ts', Tier.Linux],
    ['src/renderer/components/dsh/Workbench.tsx', Tier.Windows],
    ['src/main/ipcHandlers/dshHost/workbenchHandlers.ts', Tier.Windows],
    ['src/main/libs/dsh/dshDesktopChildRecovery.ts', Tier.Windows],
    ['src/renderer/components/cowork/PageFileDrop.tsx', Tier.Windows],
    ['src/main/dshWorkbenchPreload.ts', Tier.Windows],
    ['scripts/dsh-workbench/desktop.cjs', Tier.Windows],
    ['scripts/setup-mingit.js', Tier.Windows],
    ['tests/dshWindowsElectron.test.ts', Tier.Windows],
    ['src/main/libs/macGitKeychain.ts', Tier.Mac],
    ['scripts/dsh-workbench/ci-display.m', Tier.Mac],
    ['scripts/dsh-patches/0.4/patch.cjs', Tier.Mac],
    ['src/main/libs/agentEngine/dshRuntimeAdapter.ts', Tier.Mac],
    ['build/entitlements.mac.plist', Tier.Mac],
  ])('classifies %s', (file, expected) => {
    expect(classify([file])).toBe(expected);
    expect(classify([file, 'scripts/dsh-workbench/ci-display.m'])).toBe(Tier.Mac);
  });

  test('distinguishes build script edits from runtime and Electron upgrades', () => {
    const pkg = { scripts: { build: 'tsc' }, dsh: { version: '0.4' }, devDependencies: { electron: '43' } };
    const tier = (after: object) => classify(['package.json'], (_: string, before: boolean) => before ? pkg : after);
    expect(tier({ ...pkg, scripts: { build: 'vite build' } })).toBe(Tier.Linux);
    expect(tier({ ...pkg, dsh: { version: '0.5' } })).toBe(Tier.Mac);
    expect(tier({ ...pkg, devDependencies: { electron: '44' } })).toBe(Tier.Mac);
    expect(classify(['package-lock.json'], (_: string, before: boolean) => ({
      packages: { 'node_modules/electron': { version: before ? '43' : '44' } },
    }))).toBe(Tier.Mac);
  });

  test('uses the tested merge parents without requiring webhook file counts', () => {
    const env = { GITHUB_SHA: 'merge', GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/42/merge' };
    const readGit = (command: string, ...args: string[]) => {
      if (command === 'rev-list') return 'merge base head\n';
      expect(command).toBe('diff');
      expect(args).toEqual(['--name-only', '--no-renames', '-z', 'base', 'HEAD', '--']);
      return 'scripts/dsh-workbench/desktop.cjs\0README.md\0';
    };
    expect(changedTier(env, readGit)).toBe(Tier.Windows);
    expect(() => changedTier(env, () => 'merge base')).toThrow('Missing PR merge parents');
    expect(() => changedTier({ ...env, GITHUB_SHA: 'other' }, readGit)).toThrow('Missing revision');
    expect(() => changedTier({ ...env, GITHUB_EVENT_NAME: 'push' }, readGit)).toThrow('Previous push tip');
  });

  test('keeps the release rehearsal on release PRs, tags, nightly and manual runs', () => {
    expect(release.on.push.tags).toContain('v*');
    expect(release.jobs['dsh-regression'].uses).toBe('./.github/workflows/dsh-workbench.yml');
    expect(release.jobs['create-release'].needs).toEqual(['build-macos', 'build-windows', 'dsh-regression']);
    expect(release.jobs['create-release'].if).toContain("needs.dsh-regression.result == 'success'");
    expect(workflow.on.workflow_call).toBeNull();
    expect(workflow.on.workflow_dispatch.inputs.plan.default).toBe(Tier.Full);
    expect(workflow.on.workflow_dispatch.inputs.plan.options).toContain(Tier.Mac);
    expect(workflow.on.schedule.length).toBeGreaterThan(0);
    expect(changes.env.EXTENDED).toContain('refs/tags/v');
    expect(changes.env.EXTENDED).toContain("github.base_ref == 'main'");
    expect(changes.env.EXTENDED).toContain("inputs.plan != 'macos'");
  });

  test('only builds and attaches macOS and Windows installers to the release draft', () => {
    const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
    expect(Object.keys(release.on.workflow_dispatch.inputs).sort()).toEqual(['build_macos', 'build_windows']);
    expect(Object.keys(release.jobs).filter(job => job.startsWith('build-')).sort()).toEqual(['build-macos', 'build-windows']);
    const files = [];
    for (const [platform, script, ext] of [['macos', 'dist:mac', 'dmg'], ['windows', 'dist:win', 'exe']]) {
      const job = release.jobs['build-' + platform];
      expect(job.if).toContain('inputs.build_' + platform);
      expect(job.steps).toContainEqual(expect.objectContaining({ run: 'npm run ' + script }));
      expect(scripts[script]).toBeTruthy();
      const upload = job.steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/upload-artifact@'));
      expect(upload.with).toMatchObject({ name: platform + '-build', path: 'release/*.' + ext, 'if-no-files-found': 'error' });
      files.push('artifacts/' + upload.with.name + '/*.' + ext);
    }
    const publish = release.jobs['create-release'].steps.find(
      (step: { uses?: string }) => step.uses?.startsWith('softprops/action-gh-release@'),
    );
    expect(publish.with.files.trim().split('\n')).toEqual(files);
    expect(publish.with).toMatchObject({ draft: true, fail_on_unmatched_files: true });
  });

  test('only queues the required runners and keeps selected jobs parallel', () => {
    expect(workflow.on.pull_request).toBeNull();
    expect(suites.needs).toBe('changes');
    expect(suites.strategy['fail-fast']).toBe(false);
    expect(suites.strategy['max-parallel']).toBeUndefined();
    expect(suites.strategy.matrix.shard).toContain('needs.changes.outputs.shards');
    expect(shards(Tier.None)).toEqual([]);
    expect(shards(Tier.Linux)).toEqual(['linux']);
    expect(shards(Tier.Windows)).toEqual(['linux', 'windows']);
    for (const tier of [Tier.Mac, Tier.Full]) {
      expect(shards(tier, false)).toEqual(['linux', 'windows', '1', '2']);
      expect(shards(tier, true)).toEqual(['linux', 'windows', 'all']);
    }
    for (const runner of ['ubuntu-24.04', 'windows-2025', 'macos-15']) {
      expect(suites['runs-on']).toContain(runner);
    }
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

  test('checks Linux even without a Mac and never ignores missing Windows smoke results', () => {
    expect(gate({ linux }, { tier: Tier.Linux })).toBe(0);
    expect(gate({ linux: win }, { tier: Tier.Linux })).toBe(1);
    expect(gate({}, { tier: Tier.Linux })).toBe(1);
    expect(gate({ linux, windows_smoke: win }, { tier: Tier.Windows })).toBe(0);
    expect(gate({ linux }, { tier: Tier.Windows })).toBe(1);
    expect(gate({ linux, windows_smoke: win + 'other' }, { tier: Tier.Windows })).toBe(1);
    expect(gate({ linux, windows_smoke: win }, { tier: Tier.Mac })).toBe(1);
    expect(gate({ linux }, { tier: Tier.Linux, extended: true })).toBe(1);
    expect(gate({ linux }, { tier: '' })).toBe(1);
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
    const docs = { tier: Tier.None, matrix: Result.Skipped };
    expect(gate({}, docs)).toBe(0);
    expect(gate({}, { ...docs, detection: Result.Failed })).toBe(1);
    expect(gate({}, { ...docs, extended: true })).toBe(1);
    for (const matrix of [Result.Skipped, Result.Cancelled, Result.Failed]) {
      expect(gate(pair, { matrix })).toBe(1);
    }
  });
});
