import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';

import { build } from 'vite';
import { resolveViteConfig } from 'vite-plugin-electron';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

import { dsh } from '../package.json';
import { remoteWorkerBuilds } from '../remote-workers.config';
import { RemoteWorkerFile } from '../src/main/remote/remoteWorkerPath';
import { withWorkbenchReady } from '../vite.build-options';

const { WorkflowEvent, Tier, WindowsSmoke, changedTier, classify, shards } =
  createRequire(import.meta.url)('../scripts/dsh-workbench/ci-plan.cjs');
const { planGroups } = createRequire(import.meta.url)('../scripts/dsh-workbench/full.cjs');
const workflow = parse(readFileSync('.github/workflows/dsh-workbench.yml', 'utf8'));
const release = parse(readFileSync('.github/workflows/build-platforms.yml', 'utf8'));
const { changes, suites, desktop } = workflow.jobs;
const Result = { Passed: 'success', Skipped: 'skipped', Failed: 'failure', Cancelled: 'cancelled' } as const;
const revision = dsh.version + '-' + 'a'.repeat(64);
const win = 'win-x64-' + revision;
const linux = 'linux-x64-' + revision;
const smoke = { windows_sessions: win, windows_recovery: win, linux };
const regression = { linux, windows_ui: win, windows_history: win, windows_office: win, windows_services: win };

function gate(outputs: Record<string, unknown>, options: {
  extended?: boolean;
  tier?: string;
  detection?: string;
  matrix?: string;
  installer?: string;
} = {}) {
  const { extended = false, tier = extended ? Tier.Full : Tier.Windows } = options;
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
    env: { CHECK_RESULTS: JSON.stringify(needs) }, encoding: 'utf8',
  }).status;
}

describe('DSH desktop CI', () => {
  test('emits every worker once after the Electron plugin merges its build defaults', () => {
    const outputs = remoteWorkerBuilds().flatMap(worker => {
      const lib = resolveViteConfig(worker).build?.lib;
      if (!lib || typeof lib.fileName !== 'function') throw new Error('Missing worker output');
      const fileName = lib.fileName;
      return lib.formats?.map(format => fileName(format, String(lib.entry))) ?? [];
    });
    expect(outputs.sort()).toEqual(Object.values(RemoteWorkerFile).sort());
  });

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
      const step = suites.steps.find((item: { id?: string }) => item.id === Tier.Windows);
      expect(step.env.WORKBENCH_BUILD_READY).toContain('runner.temp');
      expect(step.env.WORKBENCH_CI_SHARD).toBe('${{ matrix.shard }}');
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
    ['src/main/libs/dsh/chatSurface.ts', Tier.Windows],
    ['src/main/libs/dsh/nativeCastPreload.ts', Tier.Windows],
    ['src/renderer/services/nativeCast.ts', Tier.Windows],
    ['src/shared/computerUse/constants.ts', Tier.Windows],
    ['src/renderer/components/cowork/PageFileDrop.tsx', Tier.Windows],
    ['src/main/dshWorkbenchPreload.ts', Tier.Windows],
    ['scripts/dsh-workbench/desktop.cjs', Tier.Windows],
    ['scripts/setup-mingit.js', Tier.Windows],
    ['tests/dshWindowsElectron.test.ts', Tier.Windows],
    ['src/main/libs/macGitKeychain.ts', Tier.Windows],
    ['scripts/dsh-workbench/fixtures/CountLab.swift', Tier.Windows],
    ['build/entitlements.mac.plist', Tier.Windows],
  ])('classifies %s', (file, expected) => {
    expect(classify([file])).toBe(expected);
    expect(classify([file, 'scripts/dsh-workbench/desktop.cjs'])).toBe(Tier.Windows);
  });

  test.each([
    'scripts/dsh-patches/0.4/patch.cjs', 'scripts/build-dsh-runtime.cjs', 'scripts/dsh-dev-bundles.cjs', 'electron-builder.json',
    'src/main/libs/agentEngine/dshRuntimeAdapter.ts', 'src/main/libs/dsh/dshBootstrap.ts',
    'src/main/libs/dsh/dshHostManager.ts', 'scripts/dsh-workbench/ci-plan.cjs',
    '.github/workflows/dsh-workbench.yml',
  ])('runs smoke on PRs and full desktop regression after merging %s', file => {
    expect(workflow.on.push.branches).toContain('release/**');
    expect(workflow.on.push.paths.some((pattern: string) => matchesGlob(file, pattern))).toBe(true);
    const paths = ['src/renderer/components/dsh/Workbench.tsx', file];
    expect(classify(paths)).toBe(Tier.Windows);
    expect(classify(paths, undefined, WorkflowEvent.Push)).toBe(Tier.Regression);
  });

  test('distinguishes build script edits from runtime and Electron upgrades', () => {
    const pkg = { scripts: { build: 'tsc' }, dsh: { version: '0.4' }, devDependencies: { electron: '43' } };
    for (const [event, expected] of [[WorkflowEvent.PullRequest, Tier.Windows], [WorkflowEvent.Push, Tier.Regression]]) {
      const tier = (after: object) =>
        classify(['package.json'], (_: string, before: boolean) => before ? pkg : after, event);
      expect(tier({ ...pkg, scripts: { build: 'vite build' } })).toBe(Tier.Linux);
      expect(tier({ ...pkg, dsh: { version: '0.5' } })).toBe(expected);
      expect(tier({ ...pkg, devDependencies: { electron: '44' } })).toBe(expected);
      expect(classify(['package-lock.json'], (_: string, before: boolean) => ({
        packages: { 'node_modules/electron': { version: before ? '43' : '44' } },
      }), event)).toBe(expected);
    }
  });

  test('uses the tested merge parents without requiring webhook file counts', () => {
    const env = { GITHUB_SHA: 'merge', GITHUB_EVENT_NAME: WorkflowEvent.PullRequest, GITHUB_REF: 'refs/pull/42/merge' };
    const readGit = (command: string, ...args: string[]) => {
      if (command === 'rev-list') return 'merge base head\n';
      expect(command).toBe('diff');
      expect(args).toEqual(['--name-only', '--no-renames', '-z', 'base', 'HEAD', '--']);
      return 'scripts/dsh-workbench/desktop.cjs\0README.md\0';
    };
    expect(changedTier(env, readGit)).toBe(Tier.Windows);
    expect(() => changedTier(env, () => 'merge base')).toThrow('Missing PR merge parents');
    expect(() => changedTier({ ...env, GITHUB_SHA: 'other' }, readGit)).toThrow('Missing revision');
    expect(() => changedTier({ ...env, GITHUB_EVENT_NAME: WorkflowEvent.Push }, readGit)).toThrow('Previous push tip');
    const push = { GITHUB_SHA: 'next', GITHUB_EVENT_NAME: WorkflowEvent.Push, BEFORE_SHA: 'base' };
    expect(changedTier(push, (cmd: string) => cmd === 'rev-list'
      ? 'next base' : 'src/main/libs/dsh/dshBootstrap.ts\0')).toBe(Tier.Regression);
  });

  test.each([
    [WorkflowEvent.Manual, false, Tier.Regression],
    [WorkflowEvent.Manual, true, Tier.Full],
    [WorkflowEvent.Push, true, Tier.Full],
    [WorkflowEvent.PullRequest, false, Tier.Regression],
    [WorkflowEvent.Push, false, Tier.Regression],
  ])('writes the full desktop matrix for %s with extended=%s and no usable diff', (event, extended, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'workbench-plan-'));
    const output = join(dir, 'output');
    try {
      const result = spawnSync(process.execPath, ['scripts/dsh-workbench/ci-plan.cjs'], {
        env: { GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: event, EXTENDED: String(extended) },
        encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr.includes('::warning::')).toBe(!extended && event !== WorkflowEvent.Manual);
      expect(readFileSync(output, 'utf8')).toBe('tier=' + expected + '\nshards=' + JSON.stringify(Object.keys(regression)) + '\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('keeps the release rehearsal on release PRs, tags, nightly and manual runs', () => {
    expect(release.on.push.tags).toContain('v*');
    expect(release.jobs['dsh-regression'].uses).toBe('./.github/workflows/dsh-workbench.yml');
    expect(release.jobs['create-release'].needs).toEqual(['build-windows', 'dsh-regression']);
    expect(release.jobs['create-release'].if).toContain("needs.build-windows.result == 'success'");
    expect(release.jobs['create-release'].if).toContain("needs.dsh-regression.result == 'success'");
    expect(workflow.on.workflow_call).toBeNull();
    expect(workflow.on.workflow_dispatch.inputs.plan.default).toBe(Tier.Full);
    expect(workflow.on.workflow_dispatch.inputs.plan.options).toEqual([Tier.Full, Tier.Regression]);
    expect(workflow.on.schedule.length).toBeGreaterThan(0);
    expect(workflow.concurrency.group).toContain("github.event_name == 'push' && github.run_id || github.ref");
    expect(changes.env.EXTENDED).toContain('refs/tags/v');
    expect(changes.env.EXTENDED).toContain("github.base_ref == 'main'");
    expect(changes.env.EXTENDED).toContain("inputs.plan != 'regression'");
  });

  test('builds DMG only on explicit manual dispatch and creates tag drafts with the Windows artifact', () => {
    const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(release.jobs['create-release'].permissions).toEqual({ contents: 'write' });
    expect(Object.keys(release.on.workflow_dispatch.inputs).sort()).toEqual(['build_macos', 'build_windows']);
    expect(Object.keys(release.jobs).filter(job => job.startsWith('build-')).sort()).toEqual(['build-macos', 'build-windows']);
    expect(release.on.workflow_dispatch.inputs.build_macos.default).toBe(false);
    expect(release.jobs['build-macos'].if).toBe("github.event_name == 'workflow_dispatch' && inputs.build_macos");
    expect(release.jobs['build-windows'].if).toContain("github.event_name == 'push'");
    expect(release.jobs['create-release'].if).toContain("github.event_name == 'push'");
    for (const [platform, script, ext] of [['macos', 'dist:mac', 'dmg'], ['windows', 'dist:win', 'exe']]) {
      const job = release.jobs['build-' + platform];
      expect(job.if).toContain('inputs.build_' + platform);
      expect(job.steps).toContainEqual(expect.objectContaining({ run: 'npm run ' + script + ' -- --publish never' }));
      expect(scripts[script]).toBeTruthy();
      const upload = job.steps.find((step: { uses?: string }) => step.uses?.startsWith('actions/upload-artifact@'));
      expect(upload.with).toMatchObject({ name: platform + '-build', path: 'release/*.' + ext, 'if-no-files-found': 'error' });
    }
    const download = release.jobs['create-release'].steps.find(
      (step: { uses?: string }) => step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(download.with).toEqual({ name: 'windows-build', path: 'artifacts/windows-build' });
    const publish = release.jobs['create-release'].steps.find(
      (step: { uses?: string }) => step.uses?.startsWith('softprops/action-gh-release@'),
    );
    expect(publish.with.files).toBe('artifacts/windows-build/*.exe');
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
    expect(shards(Tier.Windows)).toEqual(['linux', WindowsSmoke.Sessions, WindowsSmoke.Recovery]);
    for (const tier of [Tier.Regression, Tier.Full]) {
      expect(shards(tier)).toEqual(Object.keys(regression));
    }
    expect(JSON.stringify(workflow)).not.toMatch(/macos|DSH_WORKBENCH_MAC_JOBS|ci-display/i);
    for (const runner of ['ubuntu-24.04', 'windows-2025']) {
      expect(suites['runs-on']).toContain(runner);
    }
    expect(workflow.jobs['windows-install'].needs).toBe('changes');
    expect(desktop.needs).toEqual(['changes', 'suites', 'windows-install']);
    expect(desktop.if).toContain('always()');
    const steps = suites.steps as { run?: string; if?: string }[];
    for (const cmd of ['dsh:runtime:verify', 'dsh:upgrade-check']) {
      expect(steps).toContainEqual({ run: 'npm run ' + cmd, if: "runner.os == 'Linux'" });
    }
    expect(steps).toContainEqual({ run: 'npm run dsh:e2e', if: "runner.os == 'Linux'" });
    expect(steps.find(step => step.run?.includes('imApprovalRelay'))?.if).toBe("runner.os == 'Linux'");
    expect(steps).toContainEqual({ run: 'npm run setup:mingit -- --required', if: "runner.os == 'Windows'" });
    expect(changes.env.EXTENDED).toContain('schedule');
    expect(changes.env.EXTENDED).toContain('release/');
  });

  test('propagates either Windows installation failure before starting the workbench', () => {
    const setup = suites.steps.find((step: { id?: string }) => step.id === 'dependencies');
    expect(setup.env.TIER).toContain('needs.changes.outputs.tier');
    expect(setup.run).toContain('npm ci --prefer-offline --no-audit --fund=false');
    expect(setup.run).toContain('npm run dsh:runtime:host');
    // The workflow contract suite executes on Linux. Use its actual Bash step with npm stubbed.
    if (process.platform === 'win32') return;
    const script = 'npm() { echo "$1"; if [[ "$1" == "$FAIL" ]]; then return 17; fi; }\n' + setup.run;
    const run = (os: string, tier: string, fail = '') => spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
      env: { ...process.env, RUNNER_OS: os, TIER: tier, FAIL: fail }, encoding: 'utf8',
    });
    for (const tier of [Tier.Regression, Tier.Full]) {
      for (const failure of ['', 'ci', 'run']) {
        const result = run('Windows', tier, failure);
        expect(result.stdout.trim().split('\n').sort()).toEqual(['ci', 'run']);
        expect(result.status).toBe(failure ? 17 : 0);
      }
    }
    for (const [os, tier] of [['Windows', Tier.Windows], ['Linux', Tier.Regression]]) {
      expect(run(os, tier, 'ci').stdout.trim()).toBe('ci');
    }
  });

  test('splits all smoke groups exactly once and requires both Windows results', () => {
    const names = (shard: string) => planGroups({ shard }).map(({ name }: { name: string }) => name);
    expect(names(WindowsSmoke.Sessions)).toEqual(['native-chat', 'sessions']);
    expect(names(WindowsSmoke.Recovery)).toEqual(['recovery', 'boundaries', 'office-recovery']);
    const windows = shards(Tier.Windows).filter((name: string) => name !== Tier.Linux);
    expect(windows.flatMap(names).sort()).toEqual(names('smoke').sort());
    for (const shard of windows) {
      expect(suites.outputs[shard]).toContain('steps.windows.outputs.shard_' + shard);
      expect(gate({ ...smoke, [shard]: undefined })).toBe(1);
      expect(gate({ ...smoke, [shard]: win + 'other' })).toBe(1);
    }
  });

  test('runs each regression group once and compares both pairs on their original runner', () => {
    const groups = (shard: string): string[] => planGroups({ shard }).map(({ name }: { name: string }) => name);
    const all = groups('all');
    const windows: string[] = shards(Tier.Regression).filter((name: string) => name !== Tier.Linux);
    expect(windows).toHaveLength(4);
    expect(windows.flatMap(groups).sort()).toEqual([...all].sort());
    for (const shard of windows) {
      const selected = groups(shard);
      expect(selected.length).toBeGreaterThan(0);
      expect(selected).toEqual(all.filter(name => selected.includes(name)));
      expect(suites.outputs[shard]).toContain('steps.windows.outputs.shard_' + shard);
    }
    for (const suite of ['conversation', 'panels']) {
      const pair = [suite + '-original', suite];
      expect(windows.some(shard => pair.every(name => groups(shard).includes(name)))).toBe(true);
    }
    expect(() => groups('windows_unknown')).toThrow();
  });

  test('builds previews alongside Windows preparation and starts tests only after it succeeds', () => {
    const step = suites.steps.find((item: { id?: string }) => item.id === Tier.Windows);
    expect(step.env.LOBSTERAI_CI_VERIFY).toContain("tier == 'windows' && '1' || '0'");
    expect(step.run).toContain('server="npm run dev --"');
    expect(step.run).toContain('prepare="npm run dsh:e2e"');
    expect(step.run).toContain(WindowsSmoke.Sessions + '|windows_ui)');
    expect(step.run).toContain('prepare="npm run compile:electron"');
    expect(step.run).toContain(WindowsSmoke.Recovery + '|windows_history)');
    expect(step.run).toContain('windows_office|windows_services)');
    expect(step.run).toContain('npm run dsh:runtime:verify && npm run dsh:upgrade-check && npm test -- --maxWorkers=2 tests/dshWin && $prepare');
    expect(step.run).toContain('$server --host 127.0.0.1');
    expect(JSON.parse(readFileSync('package.json', 'utf8')).scripts.dev).toContain('npm run build:previews && vite');
    expect(step.run).toContain('$prepare && npm run dsh:workbench:e2e -- ci');
  });

  test('checks Linux and never ignores missing Windows smoke results', () => {
    expect(gate({ linux }, { tier: Tier.Linux })).toBe(0);
    expect(gate({ linux: win }, { tier: Tier.Linux })).toBe(1);
    expect(gate({}, { tier: Tier.Linux })).toBe(1);
    expect(gate(smoke, { tier: Tier.Windows })).toBe(0);
    expect(gate({ linux }, { tier: Tier.Windows })).toBe(1);
    expect(gate(regression, { tier: Tier.Windows })).toBe(1);
    expect(gate({ linux }, { tier: Tier.Linux, extended: true })).toBe(1);
    expect(gate({ linux }, { tier: '' })).toBe(1);
  });

  test('requires the complete Windows suite and matching Linux runtime on integration pushes', () => {
    const options = { tier: Tier.Regression };
    expect(gate(regression, options)).toBe(0);
    expect(gate(smoke, options)).toBe(1);
    for (const name of Object.keys(regression)) {
      expect(gate({ ...regression, [name]: undefined }, options)).toBe(1);
      expect(gate({ ...regression, [name]: 'different-runtime' }, options)).toBe(1);
    }
    expect(gate({ windows_all: win, linux }, options)).toBe(1);
    expect(gate({ ...regression, windows_ui: linux, linux: win }, options)).toBe(1);
    expect(gate({ ...regression, linux: linux.replace(dsh.version, '0.0.0') }, options)).toBe(1);
  });

  test('extended runs require both the full Windows plan and installer validation', () => {
    expect(gate(regression, { extended: true })).toBe(0);
    expect(gate(smoke, { extended: true })).toBe(1);
    for (const name of Object.keys(regression)) {
      expect(gate({ ...regression, [name]: undefined }, { extended: true })).toBe(1);
    }
    for (const installer of [Result.Skipped, Result.Cancelled, Result.Failed]) {
      expect(gate(regression, { extended: true, installer })).toBe(1);
    }
  });

  test('only a confirmed unrelated PR may skip the matrix', () => {
    const docs = { tier: Tier.None, matrix: Result.Skipped };
    expect(gate({}, docs)).toBe(0);
    expect(gate({}, { ...docs, detection: Result.Failed })).toBe(1);
    expect(gate({}, { ...docs, extended: true })).toBe(1);
    for (const matrix of [Result.Skipped, Result.Cancelled, Result.Failed]) {
      expect(gate(smoke, { matrix })).toBe(1);
    }
  });
});
