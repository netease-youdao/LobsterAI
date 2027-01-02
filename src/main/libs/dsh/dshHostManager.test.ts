import { spawnSync } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DSH_CHANNELS_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DshHostBundleEnvVar,
  DshHostPhase,
  DshOpsAction,
  DshPermissionPreset,
  DshSearchPolicy,
} from '../../../shared/dshEngine/hostConstants';
import { DshProfileRecoveryState as State, RECOVERABLE_PLUGINS, RecoveryPhase } from '../../../shared/dshEngine/pluginRecovery';
import { OpenClawEngineErrorCode } from '../../../shared/openclawEngine/constants';
import { isDshWebCommand } from '../dshOrphanReaper';
import { fetchOverHostIpc } from '../hostIpcServer';
import * as supervisor from '../supervisedProcess';
import {
  buildIsolatedDshChildEnv,
  DshHostBootTimeoutError,
  DshHostManager,
  DshHostStoppingError,
  isSafeDshLaunchUrl,
  resolveBundledDshPaths,
  resolveDefaultDshBootTimeoutMs,
} from './dshHostManager';
import * as managedBundles from './dshManagedBundles';
import { ProfileFile } from './dshProfileFiles';
import { DshExtensionBootError } from './dshProfileRecovery';
import { DshSocketErrorCode, type DshTypertClient } from './dshTypertClient';

const tempDirs: string[] = [];

function createHostBundle(dir: string, channels = false): void {
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: channels ? DSH_CHANNELS_BUNDLE_NAME : DSH_HOST_BUNDLE_NAME, dsh: { bundle: { patch: ['./cordis.patch.yml'] } },
  }));
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]');
  fs.writeFileSync(path.join(dir, 'plugins', channels ? 'channels-service.mjs' : 'ops-rpc.mjs'), '// stub');
}

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-host-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('profile recovery through the host lifecycle', () => {
  function fixture(channelsBundleDir?: string) {
    const temp = createTempDir();
    const runtimeDir = path.join(temp, 'runtime');
    const hostBundleDir = path.join(temp, 'host-bundle');
    fs.mkdirSync(path.join(runtimeDir, 'lib'), { recursive: true });
    createHostBundle(hostBundleDir);
    fs.writeFileSync(path.join(runtimeDir, 'lib', 'bin.js'), '// stub\n');
    fs.writeFileSync(path.join(runtimeDir, 'package.json'), '{"version":"1"}');
    const health = { ok: true, sessionServicesReady: true, pluginsReady: { approvalGuard: true } };
    const callOps = vi.fn(async (action: string, payload?: { preset?: string }) =>
      action === DshOpsAction.Health ? health : { preset: payload?.preset, defaultPermissionPreset: payload?.preset });
    const postAuthenticatedRoute = vi.fn(async () => ({ status: 200, body: '{"ok":true,"result":{"statuses":[]}}' }));
    const client = { connect: vi.fn(), isConnected: () => true, callOps, postAuthenticatedRoute, close: async () => undefined };
    const manager = new DshHostManager({
      runtimeDir, hostBundleDir, channelsBundleDir, userDataDir: temp, executablePath: process.execPath,
      skillsDir: path.join(temp, 'skills'), clientFactory: () => client as unknown as DshTypertClient,
    });
    const phases: DshHostPhase[] = [];
    manager.on('phaseChange', next => phases.push(next));
    manager.on('error', vi.fn());
    const stub = manager as unknown as { spawnAndWaitForLaunchUrl(): Promise<string>; ensureBridgeServer(): Promise<void> };
    vi.spyOn(stub, 'ensureBridgeServer').mockResolvedValue();
    const launch = vi.spyOn(stub, 'spawnAndWaitForLaunchUrl').mockResolvedValue('http://127.0.0.1:1234/');
    const { profileDir } = manager.getStatus();
    fs.mkdirSync(profileDir, { recursive: true });
    const patch = path.join(profileDir, ProfileFile.Patch);
    const snapshot = path.join(profileDir, '.lobsterai-recovery', 'last-good.json');
    const bases = () => fs.readdirSync(path.dirname(profileDir)).filter(name => name.startsWith('lobsterai-base-'));
    return { manager, health, callOps, postAuthenticatedRoute, phases, launch, profileDir, patch, snapshot, bases, hostBundleDir, runtimeDir };
  }

  test('recovers cached providers before Ready without a second launch or permission replay', async () => {
    const { manager, launch, phases, callOps, health } = fixture();
    await manager.syncProviders({ providers: [] });
    const reset = Object.assign(new Error('Connection reset'), { code: DshSocketErrorCode.ConnectionReset });
    callOps.mockResolvedValueOnce(health).mockRejectedValueOnce(reset)
      .mockResolvedValueOnce(health).mockRejectedValueOnce(reset);
    try {
      await manager.start();
      expect(launch).toHaveBeenCalledOnce();
      expect(phases).not.toContain(DshHostPhase.Failed);
      expect(phases.at(-1)).toBe(DshHostPhase.Ready);
      expect(callOps.mock.calls.map(([action]) => action)).toEqual([
        DshOpsAction.Health, DshOpsAction.SyncProviders,
        DshOpsAction.Health, DshOpsAction.SyncProviders,
        DshOpsAction.Health, DshOpsAction.SyncProviders,
        DshOpsAction.SetPermissionPreset,
      ]);
    } finally {
      await manager.stop();
    }
  });

  test('only batches loose Windows bundle sources and preserves the patch and transitive imports', async () => {
    const { manager, hostBundleDir } = fixture();
    const home = manager.getStatus().dshHomeDir;
    const { prefetchManagedBundles, prepareManagedBundles, managedBundlePaths } = managedBundles;
    expect(prefetchManagedBundles(hostBundleDir, null, 'darwin')).toBeUndefined();
    expect(prefetchManagedBundles(hostBundleDir, null, 'linux')).toBeUndefined();
    expect(prefetchManagedBundles('C:\\test\\app.asar\\dsh-bundles\\host', null, 'win32')).toBeUndefined();
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(hostBundleDir, 'plugins', i + '.mjs'), String(i));
    fs.writeFileSync(path.join(hostBundleDir, 'plugins', 'omit.test.mjs'), 'skip');
    const read = vi.spyOn(fs.promises, 'readFile');
    try {
      const pending = prefetchManagedBundles(hostBundleDir, null, 'win32');
      expect(read).toHaveBeenCalledTimes(8);
      const sources = await pending;
      expect(read).toHaveBeenCalledTimes(23);
      prepareManagedBundles(home, hostBundleDir, null, false, () => 'transformed', sources);
      const { host } = managedBundlePaths(home);
      expect(fs.readFileSync(path.join(host, 'cordis.patch.yml'), 'utf8')).toBe('transformed');
      expect(fs.readFileSync(path.join(host, 'plugins', '19.mjs'), 'utf8')).toBe('19');
      expect(fs.existsSync(path.join(host, 'plugins', 'omit.test.mjs'))).toBe(false);
    } finally {
      read.mockRestore();
    }
  });

  test('rejects linked Windows sources before reading them and isolates optional IM failure', async () => {
    const channels = createTempDir();
    createHostBundle(channels, true);
    const { manager, hostBundleDir, launch } = fixture(channels);
    const target = createTempDir();
    const link = (dir: string) => fs.symlinkSync(target, path.join(dir, 'plugins', 'linked'), 'junction');
    const original = managedBundles.prefetchManagedBundles;
    const prefetch = vi.spyOn(managedBundles, 'prefetchManagedBundles')
      .mockImplementation((host, im) => original(host, im, 'win32'));
    try {
      link(channels);
      await manager.start();
      expect(manager.getStatus()).toMatchObject({ phase: DshHostPhase.Ready, channelsUnavailable: true });
      link(hostBundleDir);
      await expect(manager.restart()).rejects.toMatchObject({ errorCode: OpenClawEngineErrorCode.RuntimeFilesMissing });
      expect(launch).toHaveBeenCalledOnce();
    } finally {
      prefetch.mockRestore();
      await manager.stop();
    }
  });

  test('stop during source reads prevents publication and launch', async () => {
    const { manager, hostBundleDir, launch } = fixture();
    const { root } = managedBundles.managedBundlePaths(manager.getStatus().dshHomeDir);
    const pending = managedBundles.prefetchManagedBundles(hostBundleDir, null, 'win32');
    const prefetch = vi.spyOn(managedBundles, 'prefetchManagedBundles').mockReturnValueOnce(pending);
    try {
      const start = manager.start();
      const stop = manager.stop();
      await expect(start).rejects.toBeInstanceOf(DshHostStoppingError);
      await stop;
      expect(fs.existsSync(root)).toBe(false);
      expect(launch).not.toHaveBeenCalled();
      expect(manager.getStatus().phase).toBe(DshHostPhase.Stopped);
    } finally {
      prefetch.mockRestore();
      await manager.stop();
    }
  });

  test('repairs both managed bundles repeatedly and refreshes changed imports after upgrades', async () => {
    const channels = createTempDir();
    createHostBundle(channels, true);
    const { manager, hostBundleDir, launch, profileDir } = fixture(channels);
    const link = path.join(profileDir, 'node_modules', DSH_HOST_BUNDLE_NAME);
    const channelLink = path.join(profileDir, 'node_modules', DSH_CHANNELS_BUNDLE_NAME);
    const file = 'plugins/import.mjs';
    fs.writeFileSync(path.join(hostBundleDir, file), 'good');
    try {
      await manager.start();
      expect(fs.realpathSync(link)).not.toBe(fs.realpathSync(hostBundleDir));
      expect(fs.realpathSync(channelLink)).not.toBe(fs.realpathSync(channels));
      for (let i = 0; i < 2; i++) {
        fs.writeFileSync(path.join(link, file), 'oops');
        fs.unlinkSync(path.join(channelLink, 'package.json'));
        await manager.restart();
        expect(fs.readFileSync(path.join(link, file), 'utf8')).toBe('good');
        expect(fs.existsSync(path.join(channelLink, 'package.json'))).toBe(true);
      }
      fs.writeFileSync(path.join(hostBundleDir, file), 'next');
      await manager.restart();
      expect(fs.readFileSync(path.join(link, file), 'utf8')).toBe('next');
      expect(launch).toHaveBeenCalledTimes(4);
    } finally {
      await manager.stop();
    }
  });

  test('keeps chat available and reports missing or unhealthy messaging until recovery', async () => {
    const channels = createTempDir();
    const { manager, postAuthenticatedRoute } = fixture(channels);
    try {
      await manager.start();
      expect(manager.getStatus()).toMatchObject({ phase: DshHostPhase.Ready, channelsUnavailable: true });
      expect(postAuthenticatedRoute).not.toHaveBeenCalled();
      createHostBundle(channels, true);
      postAuthenticatedRoute.mockResolvedValueOnce({ status: 404, body: 'not found' });
      await manager.restart();
      expect(manager.getStatus()).toMatchObject({ phase: DshHostPhase.Ready, channelsUnavailable: true });
      await manager.restart({ repairProfile: true });
      expect(manager.getStatus().channelsUnavailable).toBeFalsy();
      expect(postAuthenticatedRoute).toHaveBeenCalledTimes(2);
    } finally {
      await manager.stop();
    }
  });

  test.each([null, 0])('confirmed recovery holds the service slot past 10 seconds until supervisor exit (exitCode=%s)', async exitCode => {
    const { manager, launch } = fixture();
    await manager.start();
    const previous = Object.assign(new EventEmitter(), { closed: false, exitCode, signalCode: null, kill: vi.fn() });
    const control = manager as unknown as { child: typeof previous | null };
    control.child = previous;
    const drain = vi.fn(async () => { expect(control.child).toBeNull(); });
    vi.useFakeTimers();
    try {
      const restart = manager.restart({ beforeStop: async () => drain });
      await vi.advanceTimersByTimeAsync(12_000);
      expect(previous.kill.mock.calls).toEqual(exitCode === null ? [['SIGTERM'], ['SIGKILL']] : []);
      expect(launch).toHaveBeenCalledOnce();
      expect(drain).not.toHaveBeenCalled();
      previous.closed = true;
      control.child = null;
      previous.emit('exit');
      await restart;
      expect(drain).toHaveBeenCalledOnce();
      expect(launch).toHaveBeenCalledTimes(2);
      expect(drain.mock.invocationCallOrder[0]).toBeLessThan(launch.mock.invocationCallOrder[1]);
    } finally {
      vi.useRealTimers();
      control.child = null;
      await manager.stop();
    }
  });

  test('does not retry cached config after stop or a non-transport failure', async () => {
    const { manager, callOps } = fixture();
    await manager.syncProviders({ providers: [] });
    const client = { isConnected: () => true, callOps } as unknown as DshTypertClient;
    manager['client'] = client;
    const invalid = new Error('Invalid config');
    callOps.mockRejectedValueOnce(invalid);
    await expect(manager['replayCachedSyncs']()).rejects.toBe(invalid);
    const reset = Object.assign(new Error('Connection reset'), { code: DshSocketErrorCode.ConnectionReset });
    callOps.mockRejectedValueOnce(reset);
    const pending = manager['replayCachedSyncs']();
    await Promise.resolve();
    manager['stopping'] = true;
    await expect(pending).rejects.toBe(reset);
    expect(callOps).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])('rebuilds a lost link only once during startup (repeated loss: %s)', async repeated => {
    const { manager, profileDir, hostBundleDir, callOps, launch } = fixture();
    const link = path.join(profileDir, 'node_modules', DSH_HOST_BUNDLE_NAME);
    const loseLink = async () => {
      fs.unlinkSync(link);
      throw new Error('DSH ops "health" returned non-JSON HTTP 404: not found');
    };
    callOps.mockImplementationOnce(loseLink);
    if (repeated) callOps.mockImplementationOnce(loseLink);
    try {
      if (repeated) {
        await expect(manager.start()).rejects.toThrow('link disappeared');
      } else {
        await manager.start();
        expect(fs.realpathSync(link)).not.toBe(fs.realpathSync(hostBundleDir));
        expect(manager.getStatus().phase).toBe(DshHostPhase.Ready);
      }
      expect(launch).toHaveBeenCalledTimes(2);
    } finally {
      await manager.stop();
    }
  });

  test.each([DSH_HOST_BUNDLE_NAME, DSH_CHANNELS_BUNDLE_NAME])('detects a JS-only path mismatch for %s', async name => {
    const channels = createTempDir();
    createHostBundle(channels, true);
    const { manager, launch, profileDir, phases, postAuthenticatedRoute } = fixture(channels);
    const link = path.join(profileDir, 'node_modules', name);
    const original = fs.realpathSync;
    const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation((target, options) => {
      if (target === link) return original.native(link).toUpperCase();
      return original(target, options);
    });
    Object.assign(realpath, { native: original.native });
    try {
      if (name === DSH_HOST_BUNDLE_NAME) {
        await expect(manager.start()).rejects.toMatchObject({ errorCode: OpenClawEngineErrorCode.HostBundlePathMismatch });
        expect(launch).not.toHaveBeenCalled();
        expect(phases).toEqual([DshHostPhase.Starting, DshHostPhase.Failed]);
      } else {
        await manager.start();
        expect(manager.getStatus()).toMatchObject({ phase: DshHostPhase.Ready, channelsUnavailable: true });
        expect(postAuthenticatedRoute).not.toHaveBeenCalled();
      }
    } finally {
      realpath.mockRestore();
      await manager.stop();
    }
  });

  test.each([
    { delayMs: resolveDefaultDshBootTimeoutMs() - 1, ready: true },
    { delayMs: resolveDefaultDshBootTimeoutMs(), ready: false },
  ])('cold host reporting its URL $delayMs ms after spawn has ready=$ready', async ({ delayMs, ready }) => {
    const { manager, launch } = fixture();
    launch.mockRestore();
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
      kill: () => child.emit('exit', 0, null),
    });
    const spawn = vi.spyOn(supervisor, 'SupervisedProcess').mockImplementation(function () {
      queueMicrotask(() => {
        // Process creation can use its own budget without eating into cold boot.
        const createMs = supervisor.PROCESS_START_TIMEOUT_MS - 1;
        vi.advanceTimersByTime(createMs);
        child.emit('spawn', createMs);
        vi.advanceTimersByTime(delayMs);
        child.stdout.write('dsh web: http://127.0.0.1:43210/\n');
      });
      return child;
    });
    vi.useFakeTimers();
    try {
      if (ready) await manager.start();
      else await expect(manager.start()).rejects.toBeInstanceOf(DshHostBootTimeoutError);
      expect(manager.isReady()).toBe(ready);
      expect(spawn).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      spawn.mockRestore();
      await manager.stop();
    }
  });

  test('keeps a late managed import failure only for this launch and excludes paths from the diagnostic', async () => {
    const { manager, launch, callOps, runtimeDir } = fixture();
    launch.mockRestore();
    const entry = path.join(runtimeDir, 'lib', 'bin.js');
    const waiting = 'console.log("dsh web: http://127.0.0.1:43210/?token=test"); setInterval(() => {}, 1000);';
    const trigger = path.join(runtimeDir, 'trigger');
    const errorLine = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@deepseek-ai/dsh-session' imported from "
      + 'C:\\Users\\Private Name\\dsh-profile\\managed-bundles\\lobsterai-host\\plugins\\ops-rpc.mjs';
    fs.writeFileSync(entry, [
      waiting,
      'const timer = setInterval(() => {',
      '  if (!require("node:fs").existsSync(' + JSON.stringify(trigger) + ')) return;',
      '  clearInterval(timer);',
      '  console.error(' + JSON.stringify(errorLine) + ');',
      '}, 10);',
    ].join('\n'));
    const observed = Promise.withResolvers<void>();
    manager.on('log', ({ text }) => { if (text === errorLine) observed.resolve(); });
    const missingRoute = new Error('DSH ops "health" returned non-JSON HTTP 404: not found');
    callOps.mockImplementationOnce(async () => {
      fs.writeFileSync(trigger, '');
      await observed.promise;
      throw missingRoute;
    }).mockRejectedValueOnce(missingRoute);
    try {
      await expect(manager.start()).rejects.toMatchObject({ errorCode: OpenClawEngineErrorCode.HostPluginImportFailed });
      expect(manager.getStatus().lastError).toBe(
        'DSH host ops unavailable (HTTP 404) · ERR_MODULE_NOT_FOUND (ops-rpc.mjs, @deepseek-ai/dsh-session)',
      );
      fs.writeFileSync(entry, waiting);
      await expect(manager.restart()).rejects.toMatchObject({ errorCode: OpenClawEngineErrorCode.HostOpsUnavailable });
      expect(manager.getStatus().lastError).not.toContain('ERR_MODULE_NOT_FOUND');
    } finally {
      await manager.stop();
    }
  });

  test('Quick Repair rebuilds a managed copy after a failed ops route even if the files look intact', async () => {
    const { manager, callOps, profileDir } = fixture();
    callOps.mockRejectedValueOnce(new Error('DSH ops "health" returned non-JSON HTTP 404: not found'));
    try {
      await expect(manager.start()).rejects.toThrow('HTTP 404');
      expect(manager.getStatus().startupErrorCode).toBe(OpenClawEngineErrorCode.HostOpsUnavailable);
      const link = path.join(profileDir, 'node_modules', DSH_HOST_BUNDLE_NAME);
      const original = fs.statSync(link, { bigint: true }).ino;
      await manager.restart({ repairProfile: true });
      expect(fs.statSync(link, { bigint: true }).ino).not.toBe(original);
      expect(manager.getStatus().phase).toBe(DshHostPhase.Ready);
    } finally {
      await manager.stop();
    }
  });

  test('a missing installation file stops repair before profile mutation or spawn', async () => {
    const { manager, hostBundleDir, launch, patch } = fixture();
    fs.writeFileSync(patch, '- id: [broken');
    fs.unlinkSync(path.join(hostBundleDir, 'package.json'));
    try {
      await expect(manager.restart({ repairProfile: true })).rejects.toMatchObject({
        errorCode: OpenClawEngineErrorCode.RuntimeFilesMissing,
      });
      expect(launch).not.toHaveBeenCalled();
      expect(fs.readFileSync(patch, 'utf8')).toBe('- id: [broken');
      createHostBundle(hostBundleDir);
      await manager.restart({ repairProfile: true });
      expect(manager.getStatus().startupErrorCode).toBeUndefined();
    } finally {
      await manager.stop();
    }
  });

  test('requires session readiness before committing a known good profile', async () => {
    const { manager, health, callOps, snapshot, phases } = fixture();
    health.sessionServicesReady = false;
    try {
      await expect(manager.start()).rejects.toMatchObject({
        errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
      });
      expect(phases).not.toContain(DshHostPhase.Ready);
      expect(fs.existsSync(snapshot)).toBe(false);
      expect(callOps).toHaveBeenCalledTimes(2);
      callOps.mockResolvedValueOnce({ ...health });
      health.sessionServicesReady = true;
      await manager.start();
      expect(manager.isReady()).toBe(true);
    } finally {
      await manager.stop();
    }
  });

  test('silently quarantines an inconsistent workspace.json and retries once to Ready', async () => {
    const { manager, health, launch, profileDir } = fixture();
    const { dshHomeDir } = manager.getStatus();
    const workspaceFile = path.join(dshHomeDir, 'storages', 'workspace.json');
    fs.mkdirSync(path.dirname(workspaceFile), { recursive: true });
    fs.writeFileSync(workspaceFile, '{"corrupt":true}', 'utf8');

    const internal = manager as unknown as { workspaceStorageFailureDetected: boolean };
    let attempts = 0;
    launch.mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) {
        internal.workspaceStorageFailureDetected = true;
        health.sessionServicesReady = false;
      } else {
        health.sessionServicesReady = true;
      }
      return 'http://127.0.0.1:1234/';
    });

    try {
      await manager.start();
      expect(attempts).toBe(2);
      expect(manager.isReady()).toBe(true);
      // Silent recovery: no profileRecovery banner surfaced to the user.
      expect(manager.getStatus().profileRecovery).toBeUndefined();
      expect(fs.existsSync(workspaceFile)).toBe(false);
      const backups = fs.readdirSync(path.join(profileDir, '.lobsterai-recovery'))
        .filter(name => /^workspace-\d+-[a-f0-9-]+\.json\.bak$/.test(name));
      expect(backups).toHaveLength(1);
    } finally {
      await manager.stop();
    }
  });

  test('never touches workspace.json on unrelated SessionServiceUnavailable and caps workspace retries at once', async () => {
    const { manager, health, launch } = fixture();
    const { dshHomeDir } = manager.getStatus();
    const workspaceFile = path.join(dshHomeDir, 'storages', 'workspace.json');
    fs.mkdirSync(path.dirname(workspaceFile), { recursive: true });
    fs.writeFileSync(workspaceFile, '{"untouched":true}', 'utf8');
    health.sessionServicesReady = false;

    try {
      await expect(manager.start()).rejects.toMatchObject({
        errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
      });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(workspaceFile, 'utf8')).toBe('{"untouched":true}');
    } finally {
      await manager.stop();
    }
  });

  test('verifySessionServicesHealth degrades Ready host to SessionServiceUnavailable when sessionController is gone', async () => {
    const { manager, health } = fixture();
    try {
      await manager.start();
      expect(manager.isReady()).toBe(true);
      expect(await manager.verifySessionServicesHealth()).toBe(true);

      health.sessionServicesReady = false;
      expect(await manager.verifySessionServicesHealth()).toBe(false);
      expect(manager.getStatus()).toMatchObject({
        phase: DshHostPhase.Failed,
        startupErrorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
      });
    } finally {
      await manager.stop();
    }
  });

  test('a missed service exit deadline never authorizes a second writer', async () => {
    const { manager, launch } = fixture();
    await manager.start();
    const previous = Object.assign(new EventEmitter(), { closed: false, exitCode: null, signalCode: null, kill: vi.fn() });
    const control = manager as unknown as { child: typeof previous | null };
    control.child = previous;
    const drain = vi.fn(async () => {});
    vi.useFakeTimers();
    try {
      const failure = expect(manager.restart({ beforeStop: async () => drain })).rejects.toThrow('Could not confirm');
      await vi.advanceTimersByTimeAsync(31_000);
      await failure;
      expect(drain).not.toHaveBeenCalled();
      expect(launch).toHaveBeenCalledOnce();
      expect(previous.listenerCount('exit')).toBe(0);
    } finally {
      vi.useRealTimers();
      control.child = null;
      await manager.stop();
    }
  });

  test('replays permissions and restores normal mode after explicit repair without an intermediate failure', async () => {
    const { manager, patch, launch, phases, callOps, bases, snapshot } = fixture();
    fs.writeFileSync(patch, '- id: [broken');
    await manager.setPermissionPreset(DshPermissionPreset.ReadOnly);
    await manager.setPermissionPreset(DshPermissionPreset.ReadOnly, 'session');
    try {
      await manager.start();
      expect(manager.getStatus().profileRecovery).toBe(State.BaseConfig);
      expect((await manager.pluginRecovery.status()).safe).toBe(true);
      expect(bases()).toHaveLength(1);
      expect(launch).toHaveBeenCalledOnce();
      expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, { preset: DshPermissionPreset.ReadOnly });
      expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, { preset: DshPermissionPreset.ReadOnly, sessionId: 'session' });
      expect(fs.existsSync(snapshot)).toBe(false);
      expect(fs.readFileSync(patch, 'utf8')).toBe('- id: [broken');
      await manager.restart({ repairProfile: true });
      expect(manager.getStatus().profileRecovery).toBe(State.Defaults);
      expect(manager.isBaseProfile()).toBe(false);
      expect((await manager.pluginRecovery.status()).safe).toBe(false);
      expect(phases).not.toContain(DshHostPhase.Failed);
      expect(fs.existsSync(patch)).toBe(false);
      expect(fs.existsSync(snapshot)).toBe(true);
      expect(bases()).toHaveLength(0);
    } finally {
      await manager.stop();
    }
  });

  test('never reports a successful fallback if the approval guard is missing or the permission preset differs', async () => {
    const { manager, health, callOps, patch, snapshot } = fixture();
    fs.writeFileSync(patch, '- bad');
    try {
      health.pluginsReady.approvalGuard = false;
      await expect(manager.start()).rejects.toThrow(/health/);
      health.pluginsReady.approvalGuard = true;
      await manager.setPermissionPreset(DshPermissionPreset.ReadOnly);
      callOps.mockResolvedValueOnce(health).mockResolvedValueOnce({
        preset: DshPermissionPreset.FullAccess, defaultPermissionPreset: DshPermissionPreset.FullAccess,
      });
      await expect(manager.start()).rejects.toThrow(/permission replay/);
      expect(manager.isReady()).toBe(false);
      expect(fs.existsSync(snapshot)).toBe(false);
    } finally {
      await manager.stop();
    }
  });

  test('falls back only once for proven extension failures and never for an unrelated startup error', async () => {
    const { manager, launch, snapshot, patch, phases, bases } = fixture();
    fs.writeFileSync(patch, '- id: example\n');
    try {
      launch.mockRejectedValueOnce(new DshExtensionBootError('bad plugin'));
      await manager.start();
      expect(phases).toEqual([DshHostPhase.Starting, DshHostPhase.Ready]);
      expect(manager.getStatus().profileRecovery).toBe(State.BasePlugin);
      expect(fs.existsSync(snapshot)).toBe(false);
      expect(launch).toHaveBeenCalledTimes(2);
      launch.mockClear().mockRejectedValueOnce(new Error('credentials invalid'));
      await expect(manager.restart()).rejects.toThrow('credentials invalid');
      expect(launch).toHaveBeenCalledOnce();
      launch.mockClear().mockRejectedValue(new DshExtensionBootError('bad plugin'));
      await expect(manager.restart()).rejects.toThrow('bad plugin');
      expect(launch).toHaveBeenCalledTimes(2);
      expect(bases()).toHaveLength(0);
      expect(fs.readFileSync(patch, 'utf8')).toBe('- id: example\n');
    } finally {
      await manager.stop();
    }
    expect(manager.isBaseProfile()).toBe(false);
  });

  test('requires a positive approval guard health check even on the normal profile', async () => {
    const { manager, callOps, patch, launch, snapshot } = fixture();
    fs.writeFileSync(patch, '- id: example\n');
    callOps.mockResolvedValueOnce({ ok: true, pluginsReady: { approvalGuard: false } });
    try {
      await manager.start();
      expect(manager.getStatus().profileRecovery).toBe(State.BasePlugin);
      expect(launch).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(snapshot)).toBe(false);
    } finally {
      await manager.stop();
    }
  });

  test('rolls back a corrupt staged plugin manifest before attempting profile repair', async () => {
    const { manager, profileDir, launch, phases, snapshot } = fixture();
    fs.writeFileSync(path.join(profileDir, ProfileFile.Manifest), '{}');
    await manager.pluginRecovery.stage(
      { name: RECOVERABLE_PLUGINS[0], from: '1.0.0', to: '1.0.1' },
      async candidate => fs.writeFileSync(path.join(candidate, ProfileFile.Manifest), Buffer.alloc(2)),
    );
    try {
      await manager.start();
      expect((await manager.pluginRecovery.status()).phase).toBe(RecoveryPhase.Restored);
      expect(manager.getStatus().profileRecovery).toBeUndefined();
      expect(fs.readdirSync(path.dirname(snapshot))).toEqual([path.basename(snapshot)]);
      expect(launch).toHaveBeenCalledOnce();
      expect(phases).not.toContain(DshHostPhase.Failed);
    } finally {
      await manager.stop();
    }
  });

  test('keeps an unreadable plugin update journal intact and isolates the profile', async () => {
    const { manager, launch, patch, snapshot } = fixture();
    const marker = path.join(manager.pluginRecovery.root, 'change.json');
    fs.mkdirSync(manager.pluginRecovery.root);
    fs.writeFileSync(marker, '{');
    fs.writeFileSync(patch, Buffer.alloc(3));
    try {
      await manager.start();
      expect(manager.getStatus().profileRecovery).toBe(State.BaseBlocked);
      expect(launch).toHaveBeenCalledOnce();
      expect(fs.readFileSync(marker, 'utf8')).toBe('{');
      expect(fs.readFileSync(patch)).toEqual(Buffer.alloc(3));
      expect(fs.existsSync(snapshot)).toBe(false);
    } finally {
      await manager.stop();
    }
  });

  test('does not promote a new configuration until permission replay succeeds', async () => {
    const { manager, patch, callOps, snapshot, health } = fixture();
    fs.writeFileSync(patch, '- id: example\n');
    try {
      await manager.start();
      const saved = fs.readFileSync(snapshot);
      fs.writeFileSync(patch, '- id: recently-edited\n');
      callOps.mockResolvedValueOnce(health).mockRejectedValueOnce(new Error('permission replay'));
      await expect(manager.restart()).rejects.toThrow(/permission replay/);
      expect(fs.readFileSync(snapshot)).toEqual(saved);
    } finally {
      await manager.stop();
    }
  });

  test('respects an explicit base-only selection and retains files added while it runs', async () => {
    const { manager, bases, profileDir, patch } = fixture();
    fs.writeFileSync(patch, Buffer.alloc(3));
    await manager.pluginRecovery.setSafe(true);
    await manager.start();
    expect(manager.isBaseProfile()).toBe(true);
    expect(manager.getStatus().profileRecovery).toBeUndefined();
    const added = path.join(path.dirname(profileDir), bases()[0], ProfileFile.Patch);
    fs.writeFileSync(added, '# user edit\n[]\n');
    await manager.stop();
    expect(fs.existsSync(added)).toBe(true);
    expect(fs.readFileSync(patch)).toEqual(Buffer.alloc(3));
    expect((await manager.pluginRecovery.status()).safe).toBe(true);
  });
});

describe('resolveBundledDshPaths', () => {
  test('resolves dev layout under vendor/dsh-runtime/current and dsh-bundles/', () => {
    const root = createTempDir();
    const res = resolveBundledDshPaths({ isPackaged: false, appRootDir: root });
    expect(res.runtimeDir).toBe(path.join(root, 'vendor', 'dsh-runtime', 'current'));
    expect(res.hostBundleDir).toBe(path.join(root, 'dsh-bundles', 'lobsterai-host'));
    expect(res.channelsBundleDir).toBeNull();
  });

  test('expects both packaged bundles in app.asar even when the channel source is damaged', () => {
    const resources = createTempDir();

    const res = resolveBundledDshPaths({
      isPackaged: true,
      appRootDir: '/ignored',
      resourcesDir: resources,
    });
    expect(res.runtimeDir).toBe(path.join(resources, 'app.asar', 'dsh-runtime'));
    expect(res.hostBundleDir).toBe(path.join(resources, 'app.asar', 'dsh-bundles', 'lobsterai-host'));
    expect(res.channelsBundleDir).toBe(path.join(resources, 'app.asar', 'dsh-bundles', 'lobsterai-channels'));
  });

  test('falls back to unpacked resources/dsh-runtime when app.asar/dsh-runtime is absent', () => {
    const resources = createTempDir();
    const legacyEntry = path.join(resources, 'dsh-runtime', 'lib', 'bin.js');
    fs.mkdirSync(path.dirname(legacyEntry), { recursive: true });
    fs.writeFileSync(legacyEntry, 'export async function runCli() {}\n');

    const res = resolveBundledDshPaths({
      isPackaged: true,
      appRootDir: '/ignored',
      resourcesDir: resources,
    });
    expect(res.runtimeDir).toBe(path.join(resources, 'dsh-runtime'));
  });

  test('isSafeDshLaunchUrl rejects WHATWG/Chromium restricted ports like 5061 and accepts safe ports', () => {
    expect(isSafeDshLaunchUrl('http://127.0.0.1:5061/?token=abc')).toBe(false);
    expect(isSafeDshLaunchUrl('http://127.0.0.1:5060/?token=abc')).toBe(false);
    expect(isSafeDshLaunchUrl('http://127.0.0.1:10080/?token=abc')).toBe(false);
    expect(isSafeDshLaunchUrl('http://127.0.0.1:51234/?token=abc')).toBe(true);
    expect(isSafeDshLaunchUrl('not-a-url')).toBe(false);
  });
});

describe('DshHostManager', () => {
  test('dispatches named tools and delegates provider tools only for valid names', async () => {
    const temp = createTempDir();
    const manager = new DshHostManager({
      userDataDir: temp,
      runtimeDir: path.join(temp, 'runtime'),
      hostBundleDir: path.join(temp, 'bundle'),
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
    });
    const fallback = vi.fn(() => ({ via: 'provider' }));
    const unregisterOld = manager.registerBridgeToolHandler('sample', () => ({ via: 'old' }));
    const unregister = manager.registerBridgeToolHandler('sample', () => ({ via: 'registered' }));
    unregisterOld();
    manager.setFallbackBridgeToolHandler(fallback);
    await manager['ensureBridgeServer']();
    const execute = (toolName: unknown, extra: Record<string, unknown> = {}) => fetchOverHostIpc(
      manager['hostIpcSocketPath'],
      '/dsh-bridge/tool-execute',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${manager['bridgeSecret']}` },
        body: JSON.stringify({ toolName, ...extra }),
      },
    );
    try {
      expect(await (await execute('sample')).json()).toEqual({ via: 'registered' });
      expect((await execute(123)).status).toBe(400);
      expect((await execute('   ')).status).toBe(400);
      expect(fallback).not.toHaveBeenCalled();
      expect(await (await execute('provider_tool', { workspaceDir: '/tmp/proj-alpha' })).json()).toEqual({
        via: 'provider',
      });
      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({
        toolName: 'provider_tool',
        workspaceDir: '/tmp/proj-alpha',
        signal: expect.any(AbortSignal),
      }));
      unregister();
      manager.setFallbackBridgeToolHandler(null);
      expect((await execute('sample')).status).toBe(404);
    } finally {
      await manager.stop();
    }
  });

  test('retains the bridge writer until it settles and rejects out-of-order execution after cancel', async () => {
    const temp = createTempDir();
    const manager = new DshHostManager({
      userDataDir: temp, runtimeDir: path.join(temp, 'runtime'), hostBundleDir: path.join(temp, 'bundle'),
      skillsDir: path.join(temp, 'skills'), executablePath: process.execPath,
    });
    const started = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const tool = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
      started.resolve(signal!);
      await release.promise;
    });
    manager.registerBridgeToolHandler('slow', tool);
    await manager['ensureBridgeServer']();
    const send = (route: string, invocation: string) => fetchOverHostIpc(
      manager['hostIpcSocketPath'],
      '/dsh-bridge/' + route,
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + manager['bridgeSecret'] },
        body: JSON.stringify({ invocation, toolName: 'slow' }),
      },
    );
    try {
      const execution = send('tool-execute', 'active');
      const signal = await started.promise;
      expect(manager.hasPendingBridgeCalls()).toBe(true);
      expect((await send('tool-cancel', 'early')).ok).toBe(true);
      expect(signal.aborted).toBe(false);
      expect((await send('tool-execute', 'early')).ok).toBe(false);
      expect(tool).toHaveBeenCalledOnce();
      expect((await send('tool-cancel', 'active')).ok).toBe(true);
      expect(signal.aborted).toBe(true);
      expect(manager.hasPendingBridgeCalls()).toBe(true);
      release.resolve();
      expect((await execution).ok).toBe(true);
      expect(manager.hasPendingBridgeCalls()).toBe(false);
    } finally {
      release.resolve();
      await manager.stop();
    }
  });

  test('reports initial stopped status and fails clearly when runtime binary is missing', async () => {
    const temp = createTempDir();
    const manager = new DshHostManager({
      userDataDir: path.join(temp, 'userData'),
      runtimeDir: path.join(temp, 'missing-runtime'),
      hostBundleDir: path.join(temp, 'host-bundle'),
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
    });

    expect(manager.getStatus().phase).toBe(DshHostPhase.Stopped);
    expect(manager.isReady()).toBe(false);

    // Attach error listener so EventEmitter does not throw unhandled error.
    const errors: Error[] = [];
    manager.on('error', (err: Error) => errors.push(err));

    await expect(manager.start()).rejects.toThrow(/DSH runtime binary not found/);
    expect(manager.getStatus().phase).toBe(DshHostPhase.Failed);
    expect(errors.length).toBe(1);

    await manager.stop();
    expect(manager.getStatus().phase).toBe(DshHostPhase.Stopped);
  });

  test('caches sync payloads safely while stopped before host is ready', async () => {
    const temp = createTempDir();
    const manager = new DshHostManager({
      userDataDir: path.join(temp, 'userData'),
      runtimeDir: path.join(temp, 'runtime'),
      hostBundleDir: path.join(temp, 'host-bundle'),
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
    });

    const provRes = await manager.syncProviders({ providers: [] });
    const mcpRes = await manager.syncMcpServers([]);
    const skillRes = await manager.syncSkillsPolicy({ disabledIds: ['foo'] });
    const memoryRes = await manager.syncMemoryPolicy({ enabled: false });
    const toolsRes = await manager.syncHostTools([]);
    const agentsRes = await manager.syncAgents([]);
    const bindingsRes = await manager.syncSubagentBindings([], { replace: true });

    expect(provRes).toEqual({ deferred: true });
    expect(mcpRes).toEqual({ deferred: true });
    expect(skillRes).toEqual({ deferred: true });
    expect(memoryRes).toEqual({ deferred: true });
    expect(toolsRes).toEqual({ deferred: true });
    expect(agentsRes).toEqual({ deferred: true });
    expect(bindingsRes).toEqual({ deferred: true });
  });

  test('buildIsolatedDshChildEnv strips official DSH, DeepSeek, and global pnpm/npm config env vars without mutating PATH', () => {
    const temp = createTempDir();
    const dshHomeDir = path.join(temp, 'userData', 'dsh-profile');
    const runtimeDir = path.join(temp, 'runtime');
    fs.mkdirSync(path.join(runtimeDir, 'package-manager'), { recursive: true });

    const env = buildIsolatedDshChildEnv({
      baseEnv: {
        PATH: '/usr/bin',
        DSH_HOME: '/Users/alice/.dsh',
        DSH_AGENTS_HOME: '/Users/alice/.agents',
        DSH_BUNDLED_SKILL_DIR: '/opt/native-dsh/skills',
        DSH_PROFILE: 'desktop',
        DEEPSEEK_API_KEY: 'sk-official-secret',
        DEEPSEEK_BASE_URL: 'https://official.example',
        DEEPSEEK_SEARCH_BASE_URL: 'https://search.example',
        PNPM_HOME: '/Users/alice/.local/share/pnpm',
        npm_config_store_dir: '/Users/alice/.local/share/pnpm/store',
        npm_config_cache: '/Users/alice/.npm',
        npm_config_userconfig: '/Users/alice/.npmrc',
        npm_config_globalconfig: '/etc/npmrc',
        NPM_CONFIG_USERCONFIG: '/Users/alice/.npmrc-upper',
        HOME: '/Users/alice',
      },
      dshHomeDir,
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'userData', 'workspaces'),
      skillsDir: path.join(temp, 'userData', 'SKILLs'),
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir,
    });

    expect(env.DSH_HOME).toBe(dshHomeDir);
    expect(env.DSH_AGENTS_HOME).toBe(path.join(dshHomeDir, 'agents-home'));
    expect(env.DSH_TELEMETRY_DISABLED).toBe('1');
    expect(env.DSH_BUNDLED_SKILL_DIR).toBeUndefined();
    expect(env.DSH_PROFILE).toBeUndefined();
    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.DEEPSEEK_BASE_URL).toBeUndefined();
    expect(env.DEEPSEEK_SEARCH_BASE_URL).toBeUndefined();
    expect(env.PNPM_HOME).toBeUndefined();
    expect(env.npm_config_userconfig).toBeUndefined();
    expect(env.npm_config_globalconfig).toBeUndefined();
    expect(env.NPM_CONFIG_USERCONFIG).toBeUndefined();
    expect(env.npm_config_store_dir).toBe(path.join(dshHomeDir, 'cache', 'pnpm-store'));
    expect(env.npm_config_cache).toBe(path.join(dshHomeDir, 'cache', 'npm-cache'));
    expect(env.PATH).toBe([path.join(runtimeDir, 'package-manager'), '/usr/bin'].join(path.delimiter));
    expect(env.HOME).toBe('/Users/alice');
  });

  test('replays cached sync payloads before transitioning phase to Ready', async () => {
    const temp = createTempDir();
    const runtimeDir = path.join(temp, 'runtime');
    const hostBundleDir = path.join(temp, 'host-bundle');
    fs.mkdirSync(path.join(runtimeDir, 'lib'), { recursive: true });
    createHostBundle(hostBundleDir);
    fs.writeFileSync(path.join(runtimeDir, 'lib', 'bin.js'), '// stub\n');
    fs.writeFileSync(path.join(runtimeDir, 'package.json'), '{"version":"0.2.2-rc.5"}');

    const order: string[] = [];
    const fakeClient = {
      connect: vi.fn(async () => ({ origin: 'http://127.0.0.1:41234', hostHome: temp })),
      isConnected: vi.fn(() => true),
      callOps: vi.fn(async (action: string) => {
        order.push(`ops:${action}`);
        return { ok: true, sessionServicesReady: true, pluginsReady: { approvalGuard: true } };
      }),
      close: vi.fn(async () => undefined),
    };

    const manager = new DshHostManager({
      userDataDir: path.join(temp, 'userData'),
      runtimeDir,
      hostBundleDir,
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
      clientFactory: () => fakeClient as unknown as ReturnType<DshHostManager['getClient']>,
    });

    vi.spyOn(manager as unknown as { spawnAndWaitForLaunchUrl: () => Promise<string> }, 'spawnAndWaitForLaunchUrl')
      .mockResolvedValue('http://127.0.0.1:41234/?token=test');

    manager.on('phaseChange', (phase: DshHostPhase) => {
      order.push(`phase:${phase}`);
    });

    // Pre-cache a providers payload before start.
    await manager.syncProviders({
      providers: [
        {
          id: 'p1',
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:9999/v1',
          models: [{ id: 'm1' }],
        },
      ],
    });

    try {
      await manager.start();
      const syncIdx = order.indexOf('ops:syncProviders');
      const readyIdx = order.indexOf('phase:ready');
      expect(syncIdx).toBeGreaterThan(-1);
      expect(readyIdx).toBeGreaterThan(-1);
      expect(syncIdx).toBeLessThan(readyIdx);
    } finally {
      await manager.stop();
    }
  });

  test('spawns via bundled-pnpm launcher with cwd pinned to dshHomeDir, scrubbed env, and reaper-compatible argv', async () => {
    const temp = createTempDir();
    const userDataDir = path.join(temp, 'userData');
    const runtimeDir = path.join(temp, 'mock-runtime');
    const hostBundleDir = path.join(temp, 'host-bundle');
    const skillsDir = path.join(temp, 'skills');
    const probePath = path.join(temp, 'spawn-probe.json');

    fs.mkdirSync(path.join(runtimeDir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(runtimeDir, 'package-manager', 'pnpm', 'bin'), { recursive: true });
    createHostBundle(hostBundleDir);
    fs.mkdirSync(skillsDir, { recursive: true });

    fs.writeFileSync(path.join(runtimeDir, 'package.json'), JSON.stringify({ version: '0.2.2-rc.5', type: 'module' }));
    fs.writeFileSync(
      path.join(runtimeDir, 'package-manager', 'pnpm', 'package.json'),
      JSON.stringify({ name: 'pnpm', version: '11.28.5', bin: { pnpm: 'bin/pnpm.mjs' } }),
    );
    const pnpmEntry = path.join(runtimeDir, 'package-manager', 'pnpm', 'bin', 'pnpm.mjs');
    fs.writeFileSync(pnpmEntry, 'console.log("11.28.5");\n');
    fs.writeFileSync(
      path.join(runtimeDir, 'lib', 'bin.js'),
      [
        'import * as fs from "node:fs";',
        `const probePath = ${JSON.stringify(probePath)};`,
        'export async function runCli(options = {}) {',
        '  fs.writeFileSync(probePath, JSON.stringify({',
        '    cwd: process.cwd(),',
        '    execArgv: process.execArgv,',
        '    argv: process.argv,',
        '    packageManager: options.packageManager ?? null,',
        '    env: {',
        '      DSH_HOME: process.env.DSH_HOME ?? null,',
        '      DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME ?? null,',
        '      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY ?? null,',
        '      PNPM_HOME: process.env.PNPM_HOME ?? null,',
        '      npm_config_userconfig: process.env.npm_config_userconfig ?? null,',
        '      npm_config_globalconfig: process.env.npm_config_globalconfig ?? null,',
        '      PATH: process.env.PATH ?? null,',
        '    },',
        '  }));',
        '  const bytes = Buffer.from("[dsh-logger][warn][probe] 中文\\r\\nnext line\\n");',
        '  const cut = bytes.indexOf(Buffer.from("中")) + 1;',
        '  process.stderr.write(bytes.subarray(0, cut));',
        '  process.stdout.write("dsh web: http://127.0.0.1:43210/?token=test-");',
        '  await new Promise(resolve => setTimeout(resolve, 20));',
        '  process.stderr.write(bytes.subarray(cut));',
        '  console.log("token");',
        '  setInterval(() => {}, 1000);',
        '}',
        '',
      ].join('\n'),
    );

    const transport = Promise.withResolvers<void>();
    const fakeClient = {
      waitUntilConnected: () => transport.promise,
      connect: vi.fn(async () => undefined),
      callOps: vi.fn(async () => ({ ok: true, sessionServicesReady: true, pluginsReady: { approvalGuard: true } })),
      isConnected: vi.fn(() => true),
      close: vi.fn(async () => undefined),
    } as unknown as DshTypertClient;

    const manager = new DshHostManager({
      userDataDir,
      runtimeDir,
      hostBundleDir,
      skillsDir,
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
      clientFactory: () => fakeClient,
      baseEnv: {
        PATH: '',
        DSH_HOME: '/fake/official/.dsh',
        DEEPSEEK_API_KEY: 'sk-official-leak-test',
        PNPM_HOME: '/fake/global/pnpm',
        npm_config_userconfig: '/fake/global/.npmrc',
        npm_config_globalconfig: '/fake/global/npmrc',
      },
    });

    const logs = vi.fn();
    manager.on('log', logs);
    try {
      await manager.start();
      expect(fakeClient.connect).toHaveBeenCalledWith('http://127.0.0.1:43210/?token=test-token');
      expect(logs).toHaveBeenCalledWith({ stream: 'stdout', text: 'dsh web: http://127.0.0.1:43210/?token=[redacted]' });
      await vi.waitFor(() => {
        expect(logs).toHaveBeenCalledWith({ stream: 'stderr', text: '[dsh-logger][warn][probe] 中文' });
        expect(logs).toHaveBeenCalledWith({ stream: 'stderr', text: 'next line' });
      });
      const status = manager.getStatus();
      const launcherPath = path.join(status.dshHomeDir, 'dsh-launcher', 'launch.mjs');
      expect(fs.existsSync(launcherPath)).toBe(true);
      expect(status.cliShimPath && fs.readFileSync(status.cliShimPath, 'utf8')).toContain(launcherPath);

      const probe = JSON.parse(fs.readFileSync(probePath, 'utf8')) as {
        cwd: string;
        execArgv: string[];
        argv: string[];
        packageManager: { command: string; args: string[]; env: Record<string, string> } | null;
        env: Record<string, string | null>;
      };

      expect(fs.realpathSync(probe.cwd)).toBe(fs.realpathSync(status.dshHomeDir));
      expect(probe.execArgv).toContain('--expose-internals');
      expect(fs.realpathSync(probe.argv[1])).toBe(fs.realpathSync(launcherPath));
      expect(probe.packageManager?.command).toBe(process.execPath);
      expect(probe.packageManager?.args.map((p) => fs.realpathSync(p))).toEqual([fs.realpathSync(pnpmEntry)]);
      expect(probe.packageManager?.env.ELECTRON_RUN_AS_NODE).toBe('1');
      expect(probe.env).toEqual({
        DSH_HOME: status.dshHomeDir,
        DSH_AGENTS_HOME: path.join(status.dshHomeDir, 'agents-home'),
        DEEPSEEK_API_KEY: null,
        PNPM_HOME: null,
        npm_config_userconfig: null,
        npm_config_globalconfig: null,
        PATH: path.join(runtimeDir, 'package-manager'),
      });

      const reconstructedCommand = [process.execPath, ...probe.execArgv, ...probe.argv.slice(1)].join(' ');
      expect(isDshWebCommand(reconstructedCommand, process.execPath)).toBe(true);
      vi.mocked(fakeClient.isConnected).mockReturnValue(false);
      const joins = [manager.start(), manager.start()];
      transport.resolve();
      await Promise.all(joins);
      expect(fakeClient.connect).toHaveBeenCalledTimes(1);
      expect(manager.getStatus().pid).toBe(status.pid);
    } finally {
      await manager.stop();
    }
  });

  test('caches per-session permission presets independently from default and replays both on restart', async () => {
    const temp = createTempDir();
    const manager = new DshHostManager({
      userDataDir: temp,
      runtimeDir: path.join(temp, 'runtime'),
      hostBundleDir: path.join(temp, 'host-bundle'),
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
    });

    await manager.setPermissionPreset(DshPermissionPreset.WorkspaceWrite);
    await manager.setPermissionPreset(DshPermissionPreset.FullAccess, 'dsh-sess-a');
    await manager.setPermissionPreset(DshPermissionPreset.ReadOnly, 'dsh-sess-b');

    const callOps = vi.fn(async () => ({ ok: true }));
    manager['phase'] = DshHostPhase.Ready;
    manager['client'] = {
      isConnected: () => true,
      callOps,
    } as never;

    await manager['replayCachedSyncs']();
    expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, {
      preset: DshPermissionPreset.WorkspaceWrite,
    });
    expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, {
      preset: DshPermissionPreset.FullAccess,
      sessionId: 'dsh-sess-a',
    });
    expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, {
      preset: DshPermissionPreset.ReadOnly,
      sessionId: 'dsh-sess-b',
    });

    // Deleting a session evicts its cached per-session preset so it is not replayed.
    callOps.mockClear();
    await manager.deleteSessionFiles('dsh-sess-a');
    await manager['replayCachedSyncs']();
    expect(callOps).not.toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, {
      preset: DshPermissionPreset.FullAccess,
      sessionId: 'dsh-sess-a',
    });
    expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, {
      preset: DshPermissionPreset.ReadOnly,
      sessionId: 'dsh-sess-b',
    });

    manager.clearAccountReplayState();
    callOps.mockClear();
    await manager['replayCachedSyncs']();
    expect(callOps).not.toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, expect.objectContaining({ sessionId: expect.any(String) }));
    expect(callOps).toHaveBeenCalledWith(DshOpsAction.SetPermissionPreset, { preset: DshPermissionPreset.WorkspaceWrite });
  });

  test('buildIsolatedDshChildEnv injects skill runtime vars, preserves TZ, and merges runtime PATH dirs without leaking DSH_*', () => {
    const temp = createTempDir();
    const dshHomeDir = path.join(temp, 'userData', 'dsh-profile');
    const runtimeDir = path.join(temp, 'runtime');
    const pmDir = path.join(runtimeDir, 'package-manager');
    fs.mkdirSync(pmDir, { recursive: true });
    const skillsDir = path.join(temp, 'userData', 'SKILLs');
    const nodeShimDir = path.join(temp, 'userData', 'cowork', 'bin');
    const pythonDir = path.join(temp, 'userData', 'runtimes', 'python-win');

    const withInheritedTz = buildIsolatedDshChildEnv({
      baseEnv: {
        PATH: `/usr/bin${path.delimiter}/bin`,
        TZ: 'America/Los_Angeles',
      },
      dshHomeDir,
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'userData', 'workspaces'),
      skillsDir,
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir,
      executablePath: '/Apps/LobsterAI Helper',
      timeZone: 'Asia/Shanghai',
      nodeShimDir,
      npmBinDir: '/Apps/resources/npm/bin',
      prependPathDirs: [pythonDir],
      appendPathDirs: ['/opt/homebrew/bin', '/usr/bin'],
      extraEnv: {
        LOBSTERAI_PYTHON_ROOT: pythonDir,
        PYTHONUTF8: '1',
        DSH_HOME: '/should/be/ignored',
        npm_config_cache: '/should/be/ignored',
      },
    });

    const shellSkillsRoot = skillsDir.split(path.sep).join('/');
    expect(withInheritedTz.SKILLS_ROOT).toBe(shellSkillsRoot);
    expect(withInheritedTz.LOBSTERAI_SKILLS_ROOT).toBe(shellSkillsRoot);
    expect(withInheritedTz.LOBSTERAI_ELECTRON_PATH).toBe('/Apps/LobsterAI Helper');
    expect(withInheritedTz.LOBSTERAI_NPM_BIN_DIR).toBe('/Apps/resources/npm/bin');
    expect(withInheritedTz.LOBSTERAI_PYTHON_ROOT).toBe(pythonDir);
    expect(withInheritedTz.PYTHONUTF8).toBe('1');
    expect(withInheritedTz.DSH_HOME).toBe(dshHomeDir);
    expect(withInheritedTz.npm_config_cache).toBe(path.join(dshHomeDir, 'cache', 'npm-cache'));
    expect(withInheritedTz.TZ).toBe('America/Los_Angeles');

    const pathParts = (withInheritedTz.PATH ?? '').split(path.delimiter);
    expect(pathParts).toEqual([pmDir, nodeShimDir, pythonDir, '/usr/bin', '/bin', '/opt/homebrew/bin']);

    const withoutInheritedTz = buildIsolatedDshChildEnv({
      baseEnv: { PATH: '/usr/bin' },
      dshHomeDir,
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'userData', 'workspaces'),
      skillsDir,
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir,
      timeZone: 'Asia/Shanghai',
    });
    expect(withoutInheritedTz.TZ).toBe('Asia/Shanghai');
  });

  test('buildIsolatedDshChildEnv injects SKILLS_ROOT, Electron node shim dir, and shim env vars while preserving Path casing', () => {
    const temp = createTempDir();
    const runtimeDir = path.join(temp, 'runtime');
    const pmDir = path.join(runtimeDir, 'package-manager');
    const nodeShimDir = path.join(temp, 'userData', 'cowork', 'bin');
    const npmBinDir = path.join(temp, 'resources', 'npm', 'bin');
    const skillsDir = path.join(temp, 'userData', 'SKILLs');
    fs.mkdirSync(pmDir, { recursive: true });
    fs.mkdirSync(nodeShimDir, { recursive: true });

    const env = buildIsolatedDshChildEnv({
      baseEnv: {
        Path: `/usr/bin${path.delimiter}${nodeShimDir}`,
      },
      dshHomeDir: path.join(temp, 'userData', 'dsh-profile'),
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'userData', 'workspaces'),
      skillsDir,
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir,
      executablePath: '/Apps/LobsterAI Helper',
      nodeShimDir,
      npmBinDir,
    });

    const shellSkillsRoot = skillsDir.split(path.sep).join('/');
    expect(env.SKILLS_ROOT).toBe(shellSkillsRoot);
    expect(env.LOBSTERAI_SKILLS_ROOT).toBe(shellSkillsRoot);
    expect(env[DshHostBundleEnvVar.SkillsDir]).toBe(skillsDir);
    expect(env.LOBSTERAI_ELECTRON_PATH).toBe('/Apps/LobsterAI Helper');
    expect(env.LOBSTERAI_NPM_BIN_DIR).toBe(npmBinDir);
    expect(env.PATH).toBeUndefined();
    expect(env.Path).toBe([pmDir, nodeShimDir, '/usr/bin'].join(path.delimiter));
  });

  test('E2E: imap-smtp-email scripts discover migrated accounts.json under buildIsolatedDshChildEnv without system node on PATH', () => {
    const temp = createTempDir();
    const userDataDir = path.join(temp, 'userData');
    const skillsDir = path.join(userDataDir, 'SKILLs');
    const emailSkillDir = path.join(skillsDir, 'imap-smtp-email');
    const scriptsDstDir = path.join(emailSkillDir, 'scripts');
    const repoEmailScriptsDir = path.resolve(process.cwd(), 'SKILLs', 'imap-smtp-email', 'scripts');

    fs.mkdirSync(scriptsDstDir, { recursive: true });
    for (const fileName of ['config.js', 'imap.js', 'smtp.js', 'attachment-storage.js']) {
      fs.copyFileSync(
        path.join(repoEmailScriptsDir, fileName),
        path.join(scriptsDstDir, fileName),
      );
    }

    // Link dotenv from repo node_modules and ensure imap/mailparser/nodemailer
    // resolve even on a clean checkout without SKILLs/imap-smtp-email/node_modules.
    const skillNodeModules = path.join(emailSkillDir, 'node_modules');
    fs.mkdirSync(skillNodeModules, { recursive: true });
    const repoDotenvDir = path.resolve(process.cwd(), 'node_modules', 'dotenv');
    fs.symlinkSync(repoDotenvDir, path.join(skillNodeModules, 'dotenv'), 'dir');
    const repoEmailNodeModules = path.resolve(process.cwd(), 'SKILLs', 'imap-smtp-email', 'node_modules');
    for (const pkg of ['imap', 'mailparser', 'nodemailer']) {
      const realPkgDir = path.join(repoEmailNodeModules, pkg);
      if (fs.existsSync(realPkgDir)) {
        fs.symlinkSync(realPkgDir, path.join(skillNodeModules, pkg), 'dir');
      } else {
        const stubDir = path.join(skillNodeModules, pkg);
        fs.mkdirSync(stubDir, { recursive: true });
        fs.writeFileSync(
          path.join(stubDir, 'index.js'),
          pkg === 'mailparser'
            ? 'module.exports = { simpleParser: async () => ({}) };\n'
            : 'module.exports = function Stub() {};\n',
          'utf8',
        );
      }
    }

    // Write a migrated multi-account config into <skillsDir>/imap-smtp-email/accounts.json.
    fs.writeFileSync(
      path.join(emailSkillDir, 'accounts.json'),
      JSON.stringify({
        version: 1,
        defaultAccountId: 'migrated-work',
        accounts: [
          {
            id: 'migrated-work',
            name: 'Work Mailbox',
            enabled: true,
            provider: '163',
            email: 'alice@163.com',
            password: 'super-secret-auth-code',
            imapHost: 'imap.163.com',
            imapPort: 993,
            imapTls: true,
            imapRejectUnauthorized: true,
            smtpHost: 'smtp.163.com',
            smtpPort: 465,
            smtpSecure: true,
            smtpRejectUnauthorized: true,
            smtpFrom: 'alice@163.com',
            mailbox: 'INBOX',
            requireSendConfirmation: true,
          },
        ],
      }, null, 2) + '\n',
      'utf8',
    );

    // Create the Electron-backed `node` shim matching ensureElectronNodeShim().
    const nodeShimDir = path.join(userDataDir, 'cowork', 'bin');
    fs.mkdirSync(nodeShimDir, { recursive: true });
    const nodeShimPath = path.join(nodeShimDir, process.platform === 'win32' ? 'node.cmd' : 'node');
    if (process.platform === 'win32') {
      fs.writeFileSync(
        nodeShimPath,
        [
          '@echo off',
          'if "%LOBSTERAI_ELECTRON_PATH%"=="" (',
          '  echo LOBSTERAI_ELECTRON_PATH is not set 1>&2',
          '  exit /b 127',
          ')',
          'set ELECTRON_RUN_AS_NODE=1',
          '"%LOBSTERAI_ELECTRON_PATH%" %*',
          '',
        ].join('\r\n'),
        'utf8',
      );
    } else {
      fs.writeFileSync(
        nodeShimPath,
        [
          '#!/usr/bin/env bash',
          'if [ -z "${LOBSTERAI_ELECTRON_PATH:-}" ]; then',
          '  echo "LOBSTERAI_ELECTRON_PATH is not set" >&2',
          '  exit 127',
          'fi',
          'exec env ELECTRON_RUN_AS_NODE=1 "${LOBSTERAI_ELECTRON_PATH}" "$@"',
          '',
        ].join('\n'),
        'utf8',
      );
      fs.chmodSync(nodeShimPath, 0o755);
    }

    // Build a minimal base PATH that deliberately contains NO system `node`.
    const minimalSystemBin = path.join(temp, 'minimal-bin');
    fs.mkdirSync(minimalSystemBin, { recursive: true });
    let basePath = minimalSystemBin;
    if (process.platform !== 'win32') {
      const envBin = fs.existsSync('/usr/bin/env') ? '/usr/bin/env' : '/bin/env';
      const bashBin = fs.existsSync('/bin/bash') ? '/bin/bash' : '/usr/bin/bash';
      fs.symlinkSync(envBin, path.join(minimalSystemBin, 'env'));
      fs.symlinkSync(bashBin, path.join(minimalSystemBin, 'bash'));
    } else {
      basePath = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32')
        : minimalSystemBin;
    }

    const dshEnv = buildIsolatedDshChildEnv({
      baseEnv: {
        PATH: basePath,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        ...(process.env.ComSpec ? { ComSpec: process.env.ComSpec } : {}),
      },
      dshHomeDir: path.join(userDataDir, 'dsh-profile'),
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(userDataDir, 'workspaces'),
      skillsDir,
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir: path.join(temp, 'runtime'),
      executablePath: process.execPath,
      nodeShimDir,
    });

    if (process.platform !== 'win32') {
      // Confirm `node` resolves exclusively to our Electron node shim.
      const whichRes = spawnSync(path.join(minimalSystemBin, 'bash'), ['-c', 'command -v node'], {
        env: dshEnv,
        encoding: 'utf8',
      });
      expect(whichRes.status).toBe(0);
      expect(whichRes.stdout.trim()).toBe(nodeShimPath);
    }

    // Run real config.js, imap.js accounts, and smtp.js accounts via `node` from dshEnv.
    const runViaNodeShim = (shellCommand: string) => (
      process.platform === 'win32'
        ? spawnSync(shellCommand, { cwd: emailSkillDir, env: dshEnv, encoding: 'utf8', shell: true })
        : spawnSync(path.join(minimalSystemBin, 'bash'), ['-c', shellCommand], {
            cwd: emailSkillDir,
            env: dshEnv,
            encoding: 'utf8',
          })
    );

    const assertDiscoveredMigratedAccount = (stdout: string) => {
      const parsed = JSON.parse(stdout) as {
        success: boolean;
        source: string;
        defaultAccountId: string;
        accounts: Array<Record<string, unknown>>;
      };
      expect(parsed.success).toBe(true);
      expect(parsed.source).toBe('accounts');
      expect(parsed.defaultAccountId).toBe('migrated-work');
      expect(parsed.accounts).toHaveLength(1);
      expect(parsed.accounts[0]).toMatchObject({
        id: 'migrated-work',
        name: 'Work Mailbox',
        enabled: true,
        isDefault: true,
        email: 'al***@163.com',
        imapHost: 'imap.163.com',
        imapPort: 993,
        smtpHost: 'smtp.163.com',
        smtpPort: 465,
        hasPassword: true,
        hasImapConfig: true,
        hasSmtpConfig: true,
      });
      // Secrets must never be exposed in CLI output.
      expect(stdout).not.toContain('super-secret-auth-code');
      expect(stdout).not.toContain('alice@163.com');
    };

    const configRun = runViaNodeShim(
      process.platform === 'win32'
        ? 'node -e "console.log(JSON.stringify(require(process.env.SKILLS_ROOT + \'/imap-smtp-email/scripts/config.js\').listAccountsConfig()))"'
        : 'node -e \'console.log(JSON.stringify(require(process.env.SKILLS_ROOT + "/imap-smtp-email/scripts/config.js").listAccountsConfig()))\'',
    );
    expect(configRun.status, configRun.stderr).toBe(0);
    assertDiscoveredMigratedAccount(configRun.stdout);

    const imapRun = runViaNodeShim(
      process.platform === 'win32'
        ? 'node "%SKILLS_ROOT%\\imap-smtp-email\\scripts\\imap.js" accounts'
        : 'node "$SKILLS_ROOT/imap-smtp-email/scripts/imap.js" accounts',
    );
    expect(imapRun.status, imapRun.stderr).toBe(0);
    assertDiscoveredMigratedAccount(imapRun.stdout);

    const smtpRun = runViaNodeShim(
      process.platform === 'win32'
        ? 'node "%SKILLS_ROOT%\\imap-smtp-email\\scripts\\smtp.js" accounts'
        : 'node "$SKILLS_ROOT/imap-smtp-email/scripts/smtp.js" accounts',
    );
    expect(smtpRun.status, smtpRun.stderr).toBe(0);
    assertDiscoveredMigratedAccount(smtpRun.stdout);
  });

  test('ensureProfileIntegrity restores managed bundle symlinks while preserving disabled user plugins', () => {
    const temp = createTempDir();
    const userDataDir = path.join(temp, 'userData');
    const hostBundleDir = path.join(temp, 'host-bundle');
    const channelsBundleDir = path.join(temp, 'channels-bundle');
    createHostBundle(hostBundleDir);
    createHostBundle(channelsBundleDir, true);

    const manager = new DshHostManager({
      userDataDir,
      runtimeDir: path.join(temp, 'runtime'),
      hostBundleDir,
      channelsBundleDir,
      skillsDir: path.join(temp, 'skills'),
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
    });

    manager.ensureProfileIntegrity();
    const { profileDir } = manager.getStatus();
    const hostLink = path.join(profileDir, 'node_modules', '@lobsterai', 'dsh-bundle');
    const channelsLink = path.join(profileDir, 'node_modules', '@lobsterai', 'dsh-channels');
    expect(fs.lstatSync(hostLink).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(channelsLink).isSymbolicLink()).toBe(true);

    // Simulate pnpm removing managed symlinks and adding a disabled user plugin dependency.
    fs.unlinkSync(hostLink);
    fs.unlinkSync(channelsLink);
    const pkgPath = path.join(profileDir, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies: Record<string, string>;
      dsh: { profile: { bundles: string[] } };
    };
    manifest.dependencies['disabled-user-plugin'] = 'file:/tmp/disabled-user-plugin';
    fs.writeFileSync(pkgPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    manager.ensureProfileIntegrity();
    expect(fs.lstatSync(hostLink).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(channelsLink).isSymbolicLink()).toBe(true);
    const restored = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies: Record<string, string>;
      dsh: { profile: { bundles: string[] } };
    };
    expect(restored.dependencies['disabled-user-plugin']).toBe('file:/tmp/disabled-user-plugin');
    expect(restored.dsh.profile.bundles).not.toContain('disabled-user-plugin');
  });

  test('buildIsolatedDshChildEnv merges bundled Node/npx shim and Python runtime PATH entries and env vars cleanly', () => {
    const temp = createTempDir();
    const runtimeDir = path.join(temp, 'runtime');
    const pmDir = path.join(runtimeDir, 'package-manager');
    fs.mkdirSync(pmDir, { recursive: true });
    const nodeShimDir = path.join(temp, 'cowork', 'bin');
    const pythonDir = path.join(temp, 'runtimes', 'python-win');
    const pythonScriptsDir = path.join(pythonDir, 'Scripts');

    const env = buildIsolatedDshChildEnv({
      baseEnv: {
        PATH: ['/usr/bin', nodeShimDir, '/bin'].join(path.delimiter),
      },
      dshHomeDir: path.join(temp, 'userData', 'dsh-profile'),
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'userData', 'workspaces'),
      skillsDir: path.join(temp, 'userData', 'SKILLs'),
      searchPolicy: DshSearchPolicy.DeepSeekNativeOnly,
      runtimeDir,
      prependPathDirs: [pythonDir, pythonScriptsDir],
      extraPathDirs: [nodeShimDir, path.join(temp, 'extra-bin')],
      extraEnv: {
        LOBSTERAI_ELECTRON_PATH: '/Applications/LobsterAI.app/Contents/MacOS/LobsterAI',
        LOBSTERAI_NPM_BIN_DIR: '/Resources/npm/bin',
        LOBSTERAI_PYTHON_ROOT: pythonDir,
        PYTHONUTF8: '1',
        DSH_HOME: '/should-be-stripped',
      },
    });

    const parts = (env.PATH ?? '').split(path.delimiter);
    expect(parts).toEqual([
      pmDir,
      pythonDir,
      pythonScriptsDir,
      '/usr/bin',
      nodeShimDir,
      '/bin',
      path.join(temp, 'extra-bin'),
    ]);
    expect(env.LOBSTERAI_ELECTRON_PATH).toBe('/Applications/LobsterAI.app/Contents/MacOS/LobsterAI');
    expect(env.LOBSTERAI_NPM_BIN_DIR).toBe('/Resources/npm/bin');
    expect(env.LOBSTERAI_PYTHON_ROOT).toBe(pythonDir);
    expect(env.PYTHONUTF8).toBe('1');
    expect(env.DSH_HOME).toBe(path.join(temp, 'userData', 'dsh-profile'));
  });

  test('only sets an I/O pool default for the loose Windows host, preserving explicit overrides', () => {
    const baseEnv = { [DshHostBundleEnvVar.StartupPool]: 'inherited' };
    const params = {
      baseEnv, dshHomeDir: 'home', bridgeUrl: 'url', bridgeSecret: 'secret',
      workspacesDir: 'work', skillsDir: 'skills', searchPolicy: DshSearchPolicy.AllowAll,
      runtimeDir: 'vendor/dsh-runtime/current',
    };
    const pool = DshHostBundleEnvVar.StartupPool;
    const dev = buildIsolatedDshChildEnv(params, 'win32');
    expect(dev).toMatchObject({ UV_THREADPOOL_SIZE: '32', [pool]: '32' });
    expect(baseEnv).toEqual({ [pool]: 'inherited' });
    for (const other of [
      buildIsolatedDshChildEnv(params, 'darwin'),
      buildIsolatedDshChildEnv(params, 'linux'),
      buildIsolatedDshChildEnv({ ...params, runtimeDir: 'C:\\Resources\\app.asar\\dsh-runtime' }, 'win32'),
      buildIsolatedDshChildEnv({ ...params, runtimeDir: 'app.asar.unpacked/dsh-runtime' }, 'win32'),
    ]) {
      expect(other.UV_THREADPOOL_SIZE).toBeUndefined();
      expect(other[pool]).toBeUndefined();
    }
    const custom = buildIsolatedDshChildEnv({ ...params, extraEnv: { uv_threadpool_size: '6' } }, 'win32');
    expect(custom.uv_threadpool_size).toBe('6');
    expect(custom.UV_THREADPOOL_SIZE).toBeUndefined();
    expect(custom[pool]).toBeUndefined();
  });

  test('resolveDefaultDshBootTimeoutMs allows longer cold boot on Windows and injects NODE_COMPILE_CACHE', () => {
    expect(resolveDefaultDshBootTimeoutMs('win32')).toBe(90_000);
    expect(resolveDefaultDshBootTimeoutMs('darwin')).toBe(45_000);
    expect(resolveDefaultDshBootTimeoutMs('linux')).toBe(45_000);

    const temp = createTempDir();
    const dshHomeDir = path.join(temp, 'dsh-profile');
    const env = buildIsolatedDshChildEnv({
      baseEnv: {},
      dshHomeDir,
      bridgeUrl: 'http://127.0.0.1:41234',
      bridgeSecret: 'secret',
      workspacesDir: path.join(temp, 'workspaces'),
      skillsDir: path.join(temp, 'SKILLs'),
      searchPolicy: DshSearchPolicy.AllowAll,
      runtimeVersion: '0.2.2-rc.5',
    });
    expect(env.NODE_COMPILE_CACHE).toBe(
      path.join(dshHomeDir, 'cache', 'node-compile-cache', '0.2.2-rc.5'),
    );
  });
});
