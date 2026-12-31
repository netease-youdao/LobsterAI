import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

const orphanReapMock = vi.hoisted(() => vi.fn(async () => 0));
const cronBackfillMock = vi.hoisted(() => vi.fn(async () => ({
  status: 'skipped' as const,
  tasksImported: 0,
  runsImported: 0,
})));

vi.mock('electron', () => ({
  sharedTexture: {},
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => os.tmpdir(),
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
}));

vi.mock('./cuaExperiment', () => ({
  officialCuaEnabled: vi.fn(() => false),
  prepareCuaExperiment: () => ({ native: 'native' }),
}));
vi.mock('./cuaPresentation', () => ({ CuaPresentation: class {} }));

vi.mock('../dshOrphanReaper', () => ({
  reapOrphanedDshRuntimes: orphanReapMock,
  clearDshCleanShutdownMarker: vi.fn(),
  writeDshCleanShutdownMarker: vi.fn(),
  writeDshHostPidRecord: vi.fn(),
  clearDshHostPidRecord: vi.fn(),
}));

vi.mock('../../migration/legacyOpenClawMigrator', async () => {
  const actual = await vi.importActual<typeof import('../../migration/legacyOpenClawMigrator')>(
    '../../migration/legacyOpenClawMigrator',
  );
  return {
    ...actual,
    backfillLegacyScheduledTasksFromBackup: cronBackfillMock,
  };
});

import {
  DECISION_EVALUATE_TOOL_NAME,
  DecisionModelProvider,
} from '../../../shared/decisionModel/constants';
import { DshHostPhase, DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { DshProfileRecoveryState as State } from '../../../shared/dshEngine/pluginRecovery';
import {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
} from '../../../shared/openclawEngine/constants';
import { OpenClawRepairStage } from '../../../shared/openclawEngine/repair';
import { type DecisionModelConfig, DEFAULT_DECISION_MODEL_CONFIG } from '../decisionModelConfig';
import { type LoopbackBlockCheck, LoopbackSelfTestOutcome } from '../loopbackSelfTest';
import { officialCuaEnabled } from './cuaExperiment';
import {
  createSingleFlightAsyncTracker,
  DshBootstrap,
  type DshCompatEngineStatus,
} from './dshBootstrap';
import { createDshDecisionToolProvider } from './dshDecisionTool';
import { DshHostBootTimeoutError } from './dshHostManager';
import { DshSocketErrorCode, type DshTypertClient } from './dshTypertClient';

const tempDirs: string[] = [];
const openDbs: Database.Database[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-bootstrap-test-'));
  tempDirs.push(dir);
  return dir;
}

function createTestBootstrap(options: {
  onStatusChange?: (status: DshCompatEngineStatus) => void;
  platform?: NodeJS.Platform;
  detectLoopbackBlock?: () => Promise<LoopbackBlockCheck>;
} = {}) {
  const userDataDir = createTempDir();
  const db = new Database(path.join(userDataDir, 'lobsterai.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER)');

  const bootstrap = new DshBootstrap({
    userDataDir,
    db,
    skillsDir: path.join(userDataDir, 'SKILLs'),
    coworkStore: {
      runSessionTransaction: operation => operation(),
      getSession: () => null,
      addMessage: () => ({ id: 'm1', type: 'user', content: '', timestamp: Date.now() }),
      updateMessageContent: () => undefined,
      updateSession: () => undefined,
    },
    getDefaultCwd: () => userDataDir,
    runtimePaths: {
      runtimeDir: path.join(userDataDir, 'runtime'),
      hostBundleDir: path.join(userDataDir, 'host-bundle'),
      channelsBundleDir: null,
    },
    executablePath: process.execPath,
    skipElectronRunAsNode: true,
    platform: options.platform,
    detectLoopbackBlock: options.detectLoopbackBlock,
    onStatusChange: (compat) => options.onStatusChange?.(compat),
  });

  return { bootstrap, db, userDataDir };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.clearAllMocks();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

test.each([
  { enabled: true, native: true },
  { enabled: false, native: true },
  { enabled: true, native: false, chat: 'webui' },
  { enabled: true, native: true, chat: 'webui', disabled: '1' },
  { enabled: true, native: true, cast: '0' },
])('selects exactly one Host texture receiver for the active chat surface %j', async options => {
  vi.stubEnv('LOBSTERAI_DSH_CHAT', options.chat);
  vi.stubEnv('LOBSTERAI_WORKBENCH_DISABLE', options.disabled);
  vi.stubEnv('LOBSTERAI_DSH_CAST', options.cast);
  vi.mocked(officialCuaEnabled).mockReturnValueOnce(options.enabled);
  const { bootstrap, db } = createTestBootstrap();
  try {
    const receiver = bootstrap.hostManager['options'].presentation;
    expect(!!receiver).toBe(options.enabled && options.cast !== '0');
    expect(bootstrap.nativePresentation).toBe(options.native ? receiver : undefined);
    expect(bootstrap.previewWorkbench['presentation']).toBe(options.native ? undefined : receiver);
    expect(bootstrap.workbench['presentation']).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await bootstrap.stop();
    db.close();
  }
});

test('preserves Cordis severity and the default levels of ordinary host output', async () => {
  const { bootstrap, db } = createTestBootstrap();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  try {
    for (const [level, sink] of [['info', info], ['warn', warn], ['error', error]] as const) {
      const text = `[dsh-logger][${level}][probe] message`;
      bootstrap.hostManager.emit('log', { stream: 'stderr', text });
      expect(sink).toHaveBeenCalledWith(text);
    }
    bootstrap.hostManager.emit('log', { stream: 'stderr', text: 'plain stderr' });
    bootstrap.hostManager.emit('log', { stream: 'stdout', text: 'plain stdout' });
    expect(warn).toHaveBeenCalledWith('[DSH:stderr] plain stderr');
    expect(debug).toHaveBeenCalledWith('[DSH:stdout] plain stdout');
  } finally {
    vi.restoreAllMocks();
    await bootstrap.stop();
    db.close();
  }
});

describe('DSH Quick Repair', () => {
  test('suspending during an engine restart prevents stale tool sync and scheduler startup', async () => {
    const { bootstrap, db } = createTestBootstrap();
    const started = deferred();
    const finish = deferred();
    vi.spyOn(bootstrap.hostManager, 'restart').mockImplementation(async () => {
      started.resolve();
      await finish.promise;
    });
    const tools = vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
    const scheduler = vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);
    try {
      const repair = bootstrap.repair(() => false);
      await started.promise;
      await bootstrap.suspend();
      finish.resolve();
      expect(await repair).toMatchObject({ success: false });
      expect(tools).not.toHaveBeenCalled();
      expect(scheduler).not.toHaveBeenCalled();
      expect(bootstrap.isBootstrapInProgress()).toBe(false);
    } finally {
      finish.resolve();
      vi.restoreAllMocks();
      await bootstrap.stop();
      db.close();
    }
  });

  test('requires idle confirmation and only reports success once the original profile is usable', async () => {
    const { bootstrap, db } = createTestBootstrap();
    const manager = bootstrap.hostManager;
    const status = { ...manager.getStatus(), phase: DshHostPhase.Ready, profileRecovery: State.BaseConfig };
    vi.spyOn(manager, 'getStatus').mockReturnValue(status);
    vi.spyOn(manager, 'isReady').mockReturnValue(true);
    const callOps = vi.fn().mockResolvedValueOnce({ idle: false }).mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ idle: true });
    vi.spyOn(manager, 'getClient').mockReturnValue({ callOps } as unknown as DshTypertClient);
    const restart = vi.spyOn(bootstrap, 'restart').mockResolvedValueOnce({ phase: OpenClawEnginePhase.Running,
      version: '1', profileRecovery: State.BasePlugin }).mockResolvedValue({ phase: OpenClawEnginePhase.Running,
      version: '1', profileRecovery: State.Defaults });
    try {
      const desktopIdle = () => false;
      expect(await bootstrap.repair(() => true)).toMatchObject({ success: false, errorCode: OpenClawGatewayRepairErrorCode.Busy });
      expect(callOps).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) {
        expect(await bootstrap.repair(desktopIdle)).toMatchObject({
          success: false, errorCode: OpenClawGatewayRepairErrorCode.Busy, status: { profileRecovery: State.BaseConfig },
        });
      }
      const queuedDuringCheck = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
      expect(await bootstrap.repair(queuedDuringCheck)).toMatchObject({ success: false, errorCode: OpenClawGatewayRepairErrorCode.Busy });
      expect(restart).not.toHaveBeenCalled();
      expect(callOps).toHaveBeenCalledWith(DshOpsAction.PluginRecoveryIdle, {}, expect.any(AbortSignal));
      expect((await bootstrap.repair(desktopIdle)).success).toBe(false);
      expect(restart).toHaveBeenCalledWith({ repairProfile: true });
      expect(await bootstrap.repair(desktopIdle)).toMatchObject({
        success: true, backupPath: path.join(status.profileDir, '.lobsterai-recovery'),
      });
      vi.mocked(manager.getStatus).mockReturnValue({ ...status, profileRecovery: State.BaseBlocked });
      await bootstrap.repair(desktopIdle);
      expect(restart).toHaveBeenLastCalledWith({ repairProfile: false });
    } finally {
      vi.restoreAllMocks();
      await bootstrap.stop();
      db.close();
    }
  });
});

describe('DshBootstrap startup deduplication and initial config sync gate', () => {
  test.each([true, false])('drains pending config and shares bounded retries across consecutive resets (recovers=%s)', async recovers => {
    const { bootstrap, db } = createTestBootstrap();
    try {
      const manager = bootstrap.hostManager;
      const status = { ...manager.getStatus(), phase: DshHostPhase.Ready };
      const start = vi.spyOn(manager, 'start').mockResolvedValue(undefined);
      vi.spyOn(manager, 'getStatus').mockReturnValue(status);
      vi.spyOn(manager, 'isReady').mockReturnValue(true);
      const health = vi.fn().mockResolvedValue({ ok: true });
      vi.spyOn(manager, 'getClient').mockReturnValue({ callOps: health } as unknown as DshTypertClient);
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({});
      const scheduler = vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);
      const reset = Object.assign(new Error('Connection reset'), { code: DshSocketErrorCode.ConnectionReset });
      const providers = vi.spyOn(manager, 'syncProviders').mockRejectedValueOnce(reset).mockRejectedValueOnce(reset);
      if (recovers) providers.mockResolvedValue({});
      else providers.mockRejectedValue(reset);
      const skills = deferred<Record<string, unknown>>();
      vi.spyOn(manager, 'syncSkillsPolicy').mockReturnValueOnce(skills.promise).mockResolvedValue({});
      vi.spyOn(manager, 'syncMcpServers').mockResolvedValue({});
      const syncInitialConfig = () => bootstrap.syncAllConfig({
        providers: {}, skillsPolicy: {}, mcpServers: [],
      }, { deferExternalSync: true });
      const attempts = Promise.all([bootstrap.start({ syncInitialConfig }), bootstrap.start({ syncInitialConfig })]);
      await vi.waitFor(() => expect(providers).toHaveBeenCalledOnce());
      expect(bootstrap.getEngineStatus().phase).toBe(OpenClawEnginePhase.Starting);
      expect(health).not.toHaveBeenCalled();
      skills.resolve({});
      const results = await attempts;
      expect(start).toHaveBeenCalledOnce();
      expect(providers).toHaveBeenCalledTimes(recovers ? 3 : 4);
      expect(health).toHaveBeenCalledTimes(recovers ? 2 : 3);
      expect(health).toHaveBeenCalledWith(DshOpsAction.Health, undefined, expect.any(AbortSignal));
      expect(bootstrap.isReadyForTurns()).toBe(recovers);
      expect(scheduler).toHaveBeenCalledTimes(recovers ? 1 : 0);
      for (const result of results) {
        expect(result.phase).toBe(recovers ? OpenClawEnginePhase.Running : OpenClawEnginePhase.Error);
      }
      if (!recovers) {
        providers.mockResolvedValue({});
        expect((await bootstrap.start({ syncInitialConfig })).phase).toBe(OpenClawEnginePhase.Running);
        expect(scheduler).toHaveBeenCalledOnce();
        expect(start).toHaveBeenCalledOnce();
      }
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('never pushes config to an unresponsive or superseded host during recovery', async () => {
    const { bootstrap, db } = createTestBootstrap();
    try {
      const manager = bootstrap.hostManager;
      vi.spyOn(manager, 'isReady').mockReturnValue(true);
      const health = vi.fn().mockRejectedValueOnce(new Error('not responding'));
      const original = { callOps: health } as unknown as DshTypertClient;
      const current = vi.spyOn(manager, 'getClient').mockReturnValue(original);
      health.mockImplementationOnce(async () => {
        current.mockReturnValue({} as DshTypertClient);
        return { ok: true };
      });
      const reset = Object.assign(new Error('read ECONNRESET'), { code: DshSocketErrorCode.ConnectionReset });
      const providers = vi.spyOn(manager, 'syncProviders').mockRejectedValue(reset);
      vi.spyOn(manager, 'syncSkillsPolicy').mockResolvedValue({});
      vi.spyOn(manager, 'syncMcpServers').mockResolvedValue({});
      const sync = vi.fn(() => bootstrap.syncAllConfig({
        providers: {}, mcpServers: [], skillsPolicy: {},
      }, { deferExternalSync: true, skipHostToolsSync: true }));
      expect(await bootstrap.runInitialConfigSync(sync)).toBe(false);
      expect(health).toHaveBeenCalledTimes(2);
      expect(providers).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledOnce();
      expect(bootstrap.isInitialConfigSynced()).toBe(false);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('does not retry a config from a stopped lifecycle or publish stale success', async () => {
    const { bootstrap, db } = createTestBootstrap();
    try {
      vi.spyOn(bootstrap.hostManager, 'isReady').mockReturnValue(true);
      const gate = deferred<{ success: boolean }>();
      const sync = vi.fn(() => gate.promise);
      const pending = bootstrap.runInitialConfigSync(sync);
      await bootstrap.suspend();
      gate.resolve({ success: true });
      expect(await pending).toBe(false);
      expect(sync).toHaveBeenCalledOnce();
      expect(bootstrap.isInitialConfigSynced()).toBe(false);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('deduplicates concurrent start() calls and keeps engine in Starting until syncInitialConfig completes', async () => {
    const phases: OpenClawEnginePhase[] = [];
    const { bootstrap, db } = createTestBootstrap({
      onStatusChange: (status) => phases.push(status.phase),
    });

    try {
      let hostReady = false;
      const hostStartGate = deferred<void>();
      const syncGate = deferred<{ success: boolean }>();

      const hostStartSpy = vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        await hostStartGate.promise;
        hostReady = true;
        bootstrap.hostManager.emit('phaseChange', DshHostPhase.Ready, {
          ...bootstrap.hostManager.getStatus(),
          phase: DshHostPhase.Ready,
        });
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Starting,
        origin: hostReady ? 'http://127.0.0.1:9999' : null,
        authenticatedWebUrl: null,
        pid: hostReady ? 12345 : null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: null,
        startedAt: hostReady ? Date.now() : null,
        restartCount: 0,
      }));

      const syncToolsSpy = vi
        .spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools')
        .mockResolvedValue({ ok: true });
      const schedulerStartSpy = vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      const syncInitialConfig = vi.fn(async () => syncGate.promise);

      // Fire 3 concurrent start() calls (simulating startup + early user prompt + cron).
      const p1 = bootstrap.start({ syncInitialConfig });
      const p2 = bootstrap.start({ syncInitialConfig });
      const p3 = bootstrap.start();

      // Let hostManager become ready while syncInitialConfig is still pending!
      hostStartGate.resolve();
      await new Promise((r) => setTimeout(r, 25));

      // CRITICAL: hostManager is Ready, yet initial config sync has NOT completed:
      // - isReadyForTurns() MUST remain false
      // - getEngineStatus().phase MUST remain Starting (not Running!)
      // - scheduler MUST NOT have started yet
      expect(bootstrap.hostManager.isReady()).toBe(true);
      expect(bootstrap.isInitialConfigSynced()).toBe(false);
      expect(bootstrap.isReadyForTurns()).toBe(false);
      expect(bootstrap.getEngineStatus().phase).toBe(OpenClawEnginePhase.Starting);
      expect(schedulerStartSpy).not.toHaveBeenCalled();

      // Release initial config sync.
      syncGate.resolve({ success: true });
      const [s1, s2, s3] = await Promise.all([p1, p2, p3]);

      expect(s1.phase).toBe(OpenClawEnginePhase.Running);
      expect(s2.phase).toBe(OpenClawEnginePhase.Running);
      expect(s3.phase).toBe(OpenClawEnginePhase.Running);
      expect(bootstrap.isInitialConfigSynced()).toBe(true);
      expect(bootstrap.isReadyForTurns()).toBe(true);
      expect(phases.at(-1)).toBe(OpenClawEnginePhase.Running);

      // Every startup side effect executed ONCE despite 3 concurrent callers.
      expect(orphanReapMock).toHaveBeenCalledTimes(1);
      expect(hostStartSpy).toHaveBeenCalledTimes(1);
      expect(syncToolsSpy).toHaveBeenCalledTimes(1);
      expect(syncInitialConfig).toHaveBeenCalledTimes(1);
      expect(schedulerStartSpy).toHaveBeenCalledTimes(1);

      // Subsequent start() call is an O(1) idempotent no-op.
      const s4 = await bootstrap.start({ syncInitialConfig });
      expect(s4.phase).toBe(OpenClawEnginePhase.Running);
      expect(hostStartSpy).toHaveBeenCalledTimes(1);
      expect(syncInitialConfig).toHaveBeenCalledTimes(1);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('restores initial config and starts the scheduler once after a host launch timeout', async () => {
    const { bootstrap, db } = createTestBootstrap();
    try {
      let hostReady = false;
      const start = vi.spyOn(bootstrap.hostManager, 'start')
        .mockRejectedValueOnce(new DshHostBootTimeoutError(90_000, ''))
        .mockImplementation(async () => { hostReady = true; });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      const syncInitialConfig = vi.fn(async () => ({ success: true }));
      const schedulerStart = vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      await Promise.all([bootstrap.start({ syncInitialConfig }), bootstrap.start({ syncInitialConfig })]);

      expect(start).toHaveBeenCalledTimes(2);
      expect(syncInitialConfig).toHaveBeenCalledTimes(1);
      expect(schedulerStart).toHaveBeenCalledTimes(1);
      expect(syncInitialConfig).toHaveBeenCalledBefore(schedulerStart);
      expect(bootstrap.isReadyForTurns()).toBe(true);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('returns the second host timeout without starting the scheduler or resyncing', async () => {
    const { bootstrap, db } = createTestBootstrap();
    try {
      const timeout = new DshHostBootTimeoutError(90_000, '');
      const start = vi.spyOn(bootstrap.hostManager, 'start').mockRejectedValue(timeout);
      const schedulerStart = vi.spyOn(bootstrap.scheduler, 'start');
      const syncInitialConfig = vi.fn(async () => ({ success: true }));

      await expect(bootstrap.start({ syncInitialConfig })).rejects.toBe(timeout);
      expect(start).toHaveBeenCalledTimes(2);
      expect(syncInitialConfig).not.toHaveBeenCalled();
      expect(schedulerStart).not.toHaveBeenCalled();
      expect(bootstrap.isReadyForTurns()).toBe(false);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('clears in-flight startPromise on boot failure so subsequent retries succeed cleanly', async () => {
    const { bootstrap, db } = createTestBootstrap();

    try {
      let attempt = 0;
      let hostReady = false;
      vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error('transient spawn failure');
        }
        hostReady = true;
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Failed,
        origin: null,
        authenticatedWebUrl: null,
        pid: null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: hostReady ? null : 'transient spawn failure',
        startedAt: null,
        restartCount: 0,
      }));
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      await expect(bootstrap.start()).rejects.toThrow('transient spawn failure');
      expect(bootstrap.isReadyForTurns()).toBe(false);

      const syncInitialConfig = vi.fn(async () => ({ success: true }));
      const status = await bootstrap.start({ syncInitialConfig });
      expect(status.phase).toBe(OpenClawEnginePhase.Running);
      expect(bootstrap.isReadyForTurns()).toBe(true);
      expect(syncInitialConfig).toHaveBeenCalledTimes(1);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('retries initial config sync when a previous sync returned { success: false } without re-booting host', async () => {
    const { bootstrap, db } = createTestBootstrap();

    try {
      let hostReady = false;
      const hostStartSpy = vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        hostReady = true;
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Stopped,
        origin: null,
        authenticatedWebUrl: null,
        pid: null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: null,
        startedAt: null,
        restartCount: 0,
      }));
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      const failingSync = vi.fn(async () => ({ success: false }));
      const failure = await bootstrap.start({ syncInitialConfig: failingSync });
      expect(failure.phase).toBe(OpenClawEnginePhase.Error);
      expect(failure.canRetry).toBe(true);
      expect(failingSync).toHaveBeenCalledOnce();
      expect(bootstrap.isInitialConfigSynced()).toBe(false);
      expect(bootstrap.isReadyForTurns()).toBe(false);

      const succeedingSync = vi.fn(async () => ({ success: true }));
      await bootstrap.start({ syncInitialConfig: succeedingSync });
      expect(bootstrap.isInitialConfigSynced()).toBe(true);
      expect(bootstrap.isReadyForTurns()).toBe(true);
      // Host was NOT restarted for the config sync retry.
      expect(hostStartSpy).toHaveBeenCalledTimes(1);
      expect(succeedingSync).toHaveBeenCalledTimes(1);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('pauses Windows DSH startup with LoopbackBlocked when loopback self-test is blocked, and recovers after restart()', async () => {
    let blocked = true;
    const emitted: DshCompatEngineStatus[] = [];
    const { bootstrap, db } = createTestBootstrap({
      platform: 'win32',
      detectLoopbackBlock: async () => (
        blocked
          ? {
              blocked: true,
              attempts: 2,
              last: { outcome: LoopbackSelfTestOutcome.Blocked, code: 'ETIMEDOUT', elapsedMs: 610 },
            }
          : {
              blocked: false,
              attempts: 1,
              last: { outcome: LoopbackSelfTestOutcome.Ok, elapsedMs: 4 },
            }
      ),
      onStatusChange: (status) => emitted.push(status),
    });

    try {
      let hostReady = false;
      const hostStartSpy = vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        hostReady = true;
      });
      const hostRestartSpy = vi.spyOn(bootstrap.hostManager, 'restart').mockImplementation(async () => {
        hostReady = true;
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Stopped,
        origin: hostReady ? 'http://127.0.0.1:9999' : null,
        authenticatedWebUrl: null,
        pid: hostReady ? 12345 : null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: null,
        startedAt: hostReady ? Date.now() : null,
        restartCount: 0,
      }));
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      const schedulerStartSpy = vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);
      const syncInitialConfig = vi.fn(async () => ({ success: true }));

      const blockedStatus = await bootstrap.start({ syncInitialConfig });
      expect(blockedStatus.phase).toBe(OpenClawEnginePhase.Error);
      expect(blockedStatus.errorCode).toBe(OpenClawEngineErrorCode.LoopbackBlocked);
      expect(blockedStatus.canRetry).toBe(true);
      expect(blockedStatus.message).toContain('ETIMEDOUT');
      expect(bootstrap.getEngineStatus()).toEqual(blockedStatus);
      expect(emitted.at(-1)).toEqual(blockedStatus);
      expect(hostStartSpy).not.toHaveBeenCalled();
      expect(syncInitialConfig).not.toHaveBeenCalled();
      expect(schedulerStartSpy).not.toHaveBeenCalled();
      expect(bootstrap.isReadyForTurns()).toBe(false);

      // Simulate user clicking "Allow Local Connections" and repairing the firewall.
      blocked = false;
      const recovered = await bootstrap.restart();
      expect(recovered.phase).toBe(OpenClawEnginePhase.Running);
      expect(recovered.errorCode).toBeUndefined();
      expect(hostRestartSpy).toHaveBeenCalledTimes(1);
      expect(syncInitialConfig).toHaveBeenCalledTimes(1);
      expect(schedulerStartSpy).toHaveBeenCalledTimes(1);
      expect(bootstrap.isReadyForTurns()).toBe(true);
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test.each([true, false])('Quick Repair checks the initial sync result after socket recovery (synced: %s)', async synced => {
    let available = false;
    const { bootstrap, db } = createTestBootstrap({
      platform: 'win32',
      detectLoopbackBlock: async () => ({
        blocked: false, attempts: 1,
        last: available ? { outcome: LoopbackSelfTestOutcome.Ok, elapsedMs: 2 }
          : { outcome: LoopbackSelfTestOutcome.Inconclusive, code: 'ENOBUFS', elapsedMs: 1 },
      }),
    });
    const manager = bootstrap.hostManager;
    const original = manager.getStatus();
    const restart = vi.spyOn(manager, 'restart').mockImplementation(async () => {
      vi.spyOn(manager, 'getStatus').mockReturnValue({ ...original, phase: DshHostPhase.Ready });
    });
    vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
    vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);
    try {
      const sync = vi.fn(async () => ({ success: synced }));
      expect((await bootstrap.start({ syncInitialConfig: sync })).errorCode).toBe(OpenClawEngineErrorCode.NetworkResourcesUnavailable);
      orphanReapMock.mockImplementationOnce(async () => { available = true; return 1; });
      vi.spyOn(manager, 'isReady').mockImplementation(() => available);
      const result = await bootstrap.repair(() => false);
      expect(result.success).toBe(synced);
      if (!synced) expect(result).toMatchObject({ failedStage: OpenClawRepairStage.Configuration });
      expect(sync).toHaveBeenCalledTimes(1);
      expect(orphanReapMock).toHaveBeenLastCalledWith(expect.objectContaining({ platform: 'win32', pidFilePath: expect.any(String) }));
      expect(restart).toHaveBeenCalledWith({ repairProfile: false });
    } finally {
      vi.restoreAllMocks();
      await bootstrap.stop();
      db.close();
    }
  });

  test('pauses startup and repair when Windows has no socket buffers', async () => {
    const { bootstrap, db } = createTestBootstrap({
      platform: 'win32',
      detectLoopbackBlock: async () => ({
        blocked: false,
        attempts: 2,
        last: { outcome: LoopbackSelfTestOutcome.Inconclusive, code: 'ENOBUFS', elapsedMs: 1 },
      }),
    });
    const start = vi.spyOn(bootstrap.hostManager, 'start').mockResolvedValue();
    const restart = vi.spyOn(bootstrap.hostManager, 'restart').mockResolvedValue();
    try {
      const status = await bootstrap.start();
      expect(status.errorCode).toBe(OpenClawEngineErrorCode.NetworkResourcesUnavailable);
      expect(bootstrap.isBootstrapInProgress()).toBe(false);
      expect(await bootstrap.repair(() => false)).toMatchObject({ success: false, status });
      expect(start).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('continues Windows DSH startup when loopback self-test is inconclusive', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { bootstrap, db } = createTestBootstrap({
      platform: 'win32',
      detectLoopbackBlock: async () => ({
        blocked: false,
        attempts: 1,
        last: { outcome: LoopbackSelfTestOutcome.Inconclusive, code: 'ECONNRESET', elapsedMs: 12 },
      }),
    });

    try {
      let hostReady = false;
      const hostStartSpy = vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        hostReady = true;
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Starting,
        origin: hostReady ? 'http://127.0.0.1:9999' : null,
        authenticatedWebUrl: null,
        pid: hostReady ? 12345 : null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: null,
        startedAt: hostReady ? Date.now() : null,
        restartCount: 0,
      }));
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      const status = await bootstrap.start({ syncInitialConfig: async () => ({ success: true }) });
      expect(status.phase).toBe(OpenClawEnginePhase.Running);
      expect(hostStartSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('loopback self-test inconclusive (ECONNRESET)'));
    } finally {
      warnSpy.mockRestore();
      await bootstrap.stop();
      db.close();
    }
  });
});

describe('DshBootstrap.syncAllConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    while (openDbs.length > 0) openDbs.pop()!.close();
    while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  function runtimeConfig() {
    const { bootstrap, db } = createTestBootstrap();
    openDbs.push(db);
    const manager = bootstrap.hostManager;
    vi.spyOn(manager, 'isReady').mockReturnValue(true);
    const health = vi.fn().mockResolvedValue({ ok: true });
    vi.spyOn(manager, 'getClient').mockReturnValue({ callOps: health } as unknown as DshTypertClient);
    const reset = Object.assign(new Error('read ECONNRESET'), { code: DshSocketErrorCode.ConnectionReset });
    const providers = vi.spyOn(manager, 'syncProviders').mockRejectedValueOnce(reset).mockResolvedValue({});
    const skills = vi.spyOn(manager, 'syncSkillsPolicy').mockResolvedValue({});
    const mcp = vi.spyOn(manager, 'syncMcpServers').mockResolvedValue({});
    const sync = (isCurrent = () => true) => bootstrap.syncAllConfig({
      providers: {}, mcpServers: [], skillsPolicy: {},
    }, { reason: 'cowork-config-change', isCurrent, skipHostToolsSync: true });
    return { bootstrap, health, reset, providers, skills, mcp, sync };
  }

  test('recovers a hot refresh without replaying successful writes or requiring a turn', async () => {
    const { health, reset, providers, skills, mcp, sync } = runtimeConfig();
    providers.mockRejectedValueOnce(reset);
    const warn = vi.spyOn(console, 'warn');
    expect((await sync()).success).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reason=cowork-config-change'));
    expect(health).toHaveBeenCalledTimes(2);
    expect(providers).toHaveBeenCalledTimes(3);
    expect(skills).toHaveBeenCalledOnce();
    expect(mcp).toHaveBeenCalledOnce();
  });

  test('never replays a superseded configuration or a previous account after health succeeds', async () => {
    const { health, providers, sync } = runtimeConfig();
    health.mockImplementationOnce(async () => {
      expect((await sync()).success).toBe(true);
      return { ok: true };
    });
    expect((await sync()).success).toBe(false);
    expect(providers).toHaveBeenCalledTimes(2);
    const other = runtimeConfig();
    let current = true;
    other.health.mockImplementationOnce(async () => {
      current = false;
      return { ok: true };
    });
    expect((await other.sync(() => current)).success).toBe(false);
    expect(other.providers).toHaveBeenCalledOnce();
    expect(other.health).toHaveBeenCalledOnce();
  });

  test('does not retry mixed transport and validation errors', async () => {
    const { sync, health, skills, providers } = runtimeConfig();
    skills.mockRejectedValueOnce(new Error('invalid policy'));
    expect(await sync()).toMatchObject({ success: false, error: 'invalid policy' });
    expect(providers).toHaveBeenCalledOnce();
    expect(health).not.toHaveBeenCalled();
  });

  test('retries a reset while a slow sibling is pending and waits for its original reply', async () => {
    const { sync, providers, skills, health, bootstrap } = runtimeConfig();
    const slow = deferred<Record<string, unknown>>();
    skills.mockReturnValueOnce(slow.promise);
    vi.useFakeTimers();
    try {
      const pending = sync();
      await vi.advanceTimersByTimeAsync(3_500);
      expect(health).toHaveBeenCalledOnce();
      expect(providers).toHaveBeenCalledTimes(2);
      expect(skills).toHaveBeenCalledOnce();
      expect(bootstrap.isInitialConfigSynced()).toBe(false);
      slow.resolve({});
      expect((await pending).success).toBe(true);
      expect(bootstrap.isInitialConfigSynced()).toBe(true);
    } finally {
      slow.resolve({});
      vi.useRealTimers();
    }
  });

  test('shares one retry budget across failed runtime writes and stops after three probes', async () => {
    const { sync, health, reset, providers, skills, mcp } = runtimeConfig();
    providers.mockRejectedValue(reset);
    mcp.mockRejectedValueOnce(reset);
    vi.useFakeTimers();
    try {
      const pending = sync();
      await vi.runAllTimersAsync();
      expect((await pending).success).toBe(false);
      expect(health).toHaveBeenCalledTimes(3);
      expect(providers).toHaveBeenCalledTimes(4);
      expect(skills).toHaveBeenCalledOnce();
      expect(mcp).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('reserves health probes while a busy host finishes slow configuration writes', async () => {
    const { sync, providers, skills, health, reset, mcp } = runtimeConfig();
    const slow = deferred<Record<string, unknown>>();
    skills.mockReturnValueOnce(slow.promise);
    vi.useFakeTimers();
    try {
      let busy = true;
      health.mockImplementation(async () => {
        if (busy) {
          await new Promise(resolve => setTimeout(resolve, 8_000));
          throw new Error('health timeout');
        }
        return { ok: true };
      });
      const pending = sync();
      await vi.advanceTimersByTimeAsync(37_000);
      expect(health).toHaveBeenCalledOnce();
      expect(providers).toHaveBeenCalledOnce();
      busy = false;
      slow.reject(reset);
      await vi.runAllTimersAsync();
      expect((await pending).success).toBe(true);
      expect(health).toHaveBeenCalledTimes(2);
      expect(providers).toHaveBeenCalledTimes(2);
      expect(skills).toHaveBeenCalledTimes(2);
      expect(mcp).toHaveBeenCalledOnce();
    } finally {
      slow.resolve({});
      vi.useRealTimers();
    }
  });

  test('calls syncDynamicHostTools so toggling decision model hot-syncs without restart', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-bootstrap-'));
    tempDirs.push(userDataDir);
    const db = new Database(':memory:');
    openDbs.push(db);

    let config: DecisionModelConfig = { ...DEFAULT_DECISION_MODEL_CONFIG };
    const bootstrap = new DshBootstrap({
      userDataDir,
      db,
      skillsDir: path.join(userDataDir, 'SKILLs'),
      coworkStore: {
        runSessionTransaction: operation => operation(),
        getSession: () => null,
        addMessage: () => ({
          id: 'msg-1',
          type: 'assistant',
          content: '',
          timestamp: Date.now(),
        }),
        updateMessageContent: () => undefined,
        deleteMessage: () => false,
        updateSession: () => undefined,
      },
      getDefaultCwd: () => userDataDir,
      toolProviders: [
        createDshDecisionToolProvider({
          getConfig: () => config,
          fetch: vi.fn(),
        }),
      ],
    });

    const syncHostToolsSpy = vi.spyOn(bootstrap.hostManager, 'syncHostTools');
    const restartSpy = vi.spyOn(bootstrap.hostManager, 'restart');

    const syncInput = {
      providers: {},
      mcpServers: [],
      skillsPolicy: { enabledIds: null, disabledIds: [] },
    };

    const first = await bootstrap.syncAllConfig(syncInput);
    expect(first.success).toBe(true);
    expect(syncHostToolsSpy).toHaveBeenCalledTimes(1);
    expect(syncHostToolsSpy.mock.calls[0][0]).toEqual([]);

    config = {
      ...DEFAULT_DECISION_MODEL_CONFIG,
      enabled: true,
      provider: DecisionModelProvider.Compatible,
      endpoint: 'http://127.0.0.1:41999/v1/systemone',
      apiKey: 'secret-decision-key',
      apiKeys: { [DecisionModelProvider.Compatible]: 'secret-decision-key' },
    };

    const second = await bootstrap.syncAllConfig(syncInput);
    expect(second.success).toBe(true);
    expect(syncHostToolsSpy).toHaveBeenCalledTimes(2);
    expect(syncHostToolsSpy.mock.calls[1][0].map(tool => tool.name)).toEqual([DECISION_EVALUATE_TOOL_NAME]);
    expect(restartSpy).not.toHaveBeenCalled();

    await bootstrap.stop();
  });

  test('deferExternalSync resolves critical sync immediately without waiting for slow IM sync or OAuth MCP', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-bootstrap-'));
    tempDirs.push(userDataDir);
    const db = new Database(':memory:');
    openDbs.push(db);

    const bootstrap = new DshBootstrap({
      userDataDir,
      db,
      skillsDir: path.join(userDataDir, 'SKILLs'),
      coworkStore: {
        runSessionTransaction: operation => operation(),
        getSession: () => null,
        addMessage: () => ({
          id: 'msg-1',
          type: 'assistant',
          content: '',
          timestamp: Date.now(),
        }),
        updateMessageContent: () => undefined,
        deleteMessage: () => false,
        updateSession: () => undefined,
      },
      getDefaultCwd: () => userDataDir,
      runtimePaths: {
        runtimeDir: path.join(userDataDir, 'runtime'),
        hostBundleDir: path.join(userDataDir, 'host-bundle'),
        channelsBundleDir: path.join(userDataDir, 'channels-bundle'),
      },
    });

    vi.spyOn(bootstrap.hostManager, 'isReady').mockReturnValue(true);
    vi.spyOn(bootstrap.hostManager, 'getClient').mockReturnValue({} as DshTypertClient);
    vi.spyOn(bootstrap.hostManager, 'syncProviders').mockResolvedValue({ ok: true });
    vi.spyOn(bootstrap.hostManager, 'syncSkillsPolicy').mockResolvedValue({ ok: true });
    const syncMcpSpy = vi.spyOn(bootstrap.hostManager, 'syncMcpServers').mockResolvedValue({ ok: true });
    const syncHostToolsSpy = vi.spyOn(bootstrap.hostManager, 'syncHostTools').mockResolvedValue({ ok: true });
    const imGate = deferred<{
      ok: boolean;
      started: string[];
      stopped: string[];
      errors: Array<{ key: string; error: string }>;
      skippedRetiredPlatforms: string[];
      statuses: unknown[];
    }>();
    const syncImSpy = vi.spyOn(bootstrap.channelsBridge, 'syncInstances').mockImplementation(() => imGate.promise);

    const result = await bootstrap.syncAllConfig(
      {
        providers: {},
        mcpServers: [
          {
            id: 'sse-1',
            name: 'demo-sse',
            transportType: 'sse',
            url: 'https://mcp.example.com/sse',
            enabled: true,
          },
        ],
        skillsPolicy: { enabledIds: null, disabledIds: [] },
        imInstances: [
          {
            platform: 'feishu',
            instanceId: 'default',
            enabled: true,
            config: { appId: 'a', appSecret: 'b' },
          },
        ],
      },
      { deferExternalSync: true, skipHostToolsSync: true },
    );

    expect(result.success).toBe(true);
    expect(syncHostToolsSpy).not.toHaveBeenCalled();
    expect(syncMcpSpy).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: 'demo-sse' })]),
      { deferSseWait: true },
    );

    // Deferred IM sync starts asynchronously in the background after critical sync resolves.
    await new Promise((r) => setTimeout(r, 10));
    expect(syncImSpy).toHaveBeenCalledTimes(1);
    imGate.resolve({
      ok: true,
      started: ['feishu:default'],
      stopped: [],
      errors: [],
      skippedRetiredPlatforms: [],
      statuses: [],
    });
    await bootstrap.stop();
  });

  test('deferExternalSync defers historical workspace warmup on startup and invalidates archived version cache on writes', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-dsh-bootstrap-'));
    tempDirs.push(userDataDir);
    const db = new Database(':memory:');
    openDbs.push(db);
    db.exec(`
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, claude_session_id TEXT, cwd TEXT, updated_at INTEGER);
      CREATE TABLE cowork_message_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, active INTEGER NOT NULL, snapshot_json TEXT);
    `);
    db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, ?, ?)').run('cw-1', 'dsh:hist-1', userDataDir, 1000);
    db.prepare('INSERT INTO cowork_message_versions (active, snapshot_json) VALUES (?, ?)').run(
      0,
      JSON.stringify({ storedSessionId: 'dsh:archived-v1' }),
    );

    const bootstrap = new DshBootstrap({
      userDataDir,
      db,
      skillsDir: path.join(userDataDir, 'SKILLs'),
      coworkStore: {
        runSessionTransaction: operation => operation(),
        getSession: () => null,
        addMessage: () => ({ id: 'msg-1', type: 'assistant', content: '', timestamp: Date.now() }),
        updateMessageContent: () => undefined,
        deleteMessage: () => false,
        updateSession: () => undefined,
      },
      getDefaultCwd: () => userDataDir,
      runtimePaths: {
        runtimeDir: path.join(userDataDir, 'runtime'),
        hostBundleDir: path.join(userDataDir, 'host-bundle'),
        channelsBundleDir: path.join(userDataDir, 'channels-bundle'),
      },
    });

    vi.spyOn(bootstrap.hostManager, 'isReady').mockReturnValue(true);
    vi.spyOn(bootstrap.hostManager, 'getClient').mockReturnValue({} as DshTypertClient);
    vi.spyOn(bootstrap.hostManager, 'syncProviders').mockResolvedValue({ ok: true });
    vi.spyOn(bootstrap.hostManager, 'syncSkillsPolicy').mockResolvedValue({ ok: true });
    vi.spyOn(bootstrap.hostManager, 'syncMcpServers').mockResolvedValue({ ok: true });
    const syncAgentsSpy = vi.spyOn(bootstrap.hostManager, 'syncAgents').mockResolvedValue({ ok: true });
    const refreshWorkspacesSpy = vi.spyOn(bootstrap.hostManager, 'refreshAgentWorkspaces').mockResolvedValue({ ok: true });

    const result = await bootstrap.syncAllConfig(
      {
        providers: {},
        mcpServers: [],
        skillsPolicy: { enabledIds: null, disabledIds: [] },
        agents: [{ id: 'main', name: 'Main', enabled: true, workingDirectory: userDataDir }],
      },
      { deferExternalSync: true, skipHostToolsSync: true },
    );

    expect(result.success).toBe(true);
    expect(syncAgentsSpy).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'main' })]),
      [userDataDir],
      undefined,
      { deferWorkspaceWarmup: true },
    );
    expect(refreshWorkspacesSpy).not.toHaveBeenCalled();

    // Background workspace session attachment runs shortly after critical sync resolves.
    await vi.waitFor(() => {
      expect(refreshWorkspacesSpy).toHaveBeenCalledTimes(1);
    }, { timeout: 1_000 });
    expect(refreshWorkspacesSpy).toHaveBeenCalledWith(
      undefined,
      expect.arrayContaining([expect.objectContaining({ sessionId: 'hist-1', cwd: userDataDir })]),
    );

    // Cached archived message version DSH ID lookup matches case-insensitively and invalidates on writes.
    const checkArchived = (id: string) => (bootstrap as unknown as {
      isArchivedMessageVersionDshSession: (sid: string) => boolean;
    }).isArchivedMessageVersionDshSession(id);
    expect(checkArchived('archived-v1')).toBe(true);
    expect(checkArchived('ARCHIVED-V1')).toBe(true);
    expect(checkArchived('archived-v2')).toBe(false);

    db.prepare('INSERT INTO cowork_message_versions (active, snapshot_json) VALUES (?, ?)').run(
      0,
      JSON.stringify({ storedSessionId: 'dsh:archived-v2' }),
    );
    expect(checkArchived('archived-v2')).toBe(true);

    await bootstrap.stop();
  });

  test('doStart completes without blocking on slow legacy backup backfills', async () => {
    const { bootstrap, db } = createTestBootstrap();
    const slowBackfill = deferred<{ status: 'skipped'; tasksImported: number; runsImported: number }>();
    cronBackfillMock.mockImplementationOnce(() => slowBackfill.promise);

    try {
      let hostReady = false;
      vi.spyOn(bootstrap.hostManager, 'start').mockImplementation(async () => {
        hostReady = true;
      });
      vi.spyOn(bootstrap.hostManager, 'isReady').mockImplementation(() => hostReady);
      vi.spyOn(bootstrap.hostManager, 'getStatus').mockImplementation(() => ({
        phase: hostReady ? DshHostPhase.Ready : DshHostPhase.Starting,
        origin: hostReady ? 'http://127.0.0.1:9999' : null,
        authenticatedWebUrl: null,
        pid: hostReady ? 12345 : null,
        runtimeVersion: '0.2.2-rc.5',
        profileDir: '/tmp/profile',
        dshHomeDir: '/tmp/dsh-profile',
        cliShimPath: null,
        lastError: null,
        startedAt: hostReady ? Date.now() : null,
        restartCount: 0,
      }));
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      // Must resolve even though cronBackfillMock has NOT resolved yet.
      const status = await bootstrap.start({
        syncInitialConfig: async () => ({ success: true }),
      });
      expect(status.phase).toBe(OpenClawEnginePhase.Running);
      expect(bootstrap.isReadyForTurns()).toBe(true);

      slowBackfill.resolve({ status: 'skipped', tasksImported: 0, runsImported: 0 });
    } finally {
      await bootstrap.stop();
      db.close();
    }
  });

  test('gracefully shuts down IM channels before stopping or restarting DSH host', async () => {
    const userDataDir = createTempDir();
    const db = new Database(path.join(userDataDir, 'lobsterai.sqlite'));
    db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER)');
    const bootstrap = new DshBootstrap({
      userDataDir,
      db,
      skillsDir: path.join(userDataDir, 'SKILLs'),
      coworkStore: {
        runSessionTransaction: operation => operation(),
        getSession: () => null,
        addMessage: () => ({ id: 'm1', type: 'user', content: '', timestamp: Date.now() }),
        updateMessageContent: () => undefined,
        updateSession: () => undefined,
      },
      getDefaultCwd: () => userDataDir,
      runtimePaths: {
        runtimeDir: path.join(userDataDir, 'runtime'),
        hostBundleDir: path.join(userDataDir, 'host-bundle'),
        channelsBundleDir: path.join(userDataDir, 'channels-bundle'),
      },
      executablePath: process.execPath,
      skipElectronRunAsNode: true,
    });

    try {
      const order: string[] = [];
      vi.spyOn(bootstrap.hostManager, 'isReady').mockReturnValue(true);
      vi.spyOn(bootstrap.channelsBridge, 'shutdown').mockImplementation(async () => {
        order.push('channels.shutdown');
      });
      vi.spyOn(bootstrap.hostManager, 'stop').mockImplementation(async () => {
        order.push('host.stop');
      });
      vi.spyOn(bootstrap.hostManager, 'restart').mockImplementation(async () => {
        order.push('host.restart');
      });
      vi.spyOn(bootstrap['bridgeWiring'], 'syncDynamicHostTools').mockResolvedValue({ ok: true });
      vi.spyOn(bootstrap.scheduler, 'start').mockImplementation(() => undefined);

      await bootstrap.restart();
      expect(order).toEqual(['channels.shutdown', 'host.restart']);

      order.length = 0;
      await bootstrap.suspend();
      expect(order).toEqual(['channels.shutdown', 'host.stop']);

      order.length = 0;
      await bootstrap.stop();
      expect(order).toEqual(['channels.shutdown', 'host.stop']);
    } finally {
      db.close();
    }
  });
});

describe('createSingleFlightAsyncTracker', () => {
  test('clears tracked promise after rejection so retry and subsequent admission succeed', async () => {
    const tracker = createSingleFlightAsyncTracker<string>();
    const firstGate = deferred<string>();
    const firstFactory = vi.fn(() => firstGate.promise);

    const p1 = tracker.run(firstFactory);
    const p2 = tracker.run(vi.fn(async () => 'should-not-run'));
    expect(p2).toBe(p1);
    expect(tracker.getInFlight()).toBe(p1);
    expect(firstFactory).toHaveBeenCalledTimes(1);

    firstGate.reject(new Error('DSH runtime binary not found'));
    await expect(p1).rejects.toThrow('DSH runtime binary not found');
    // Allow .finally() cleanup microtask to settle.
    await Promise.resolve();
    expect(tracker.getInFlight()).toBeNull();

    // Subsequent retry succeeds and also clears once settled so future callers re-check live readiness.
    const retryResult = await tracker.run(async () => 'running', { force: true });
    expect(retryResult).toBe('running');
    await Promise.resolve();
    expect(tracker.getInFlight()).toBeNull();

    const nextResult = await tracker.run(async () => 'rechecked');
    expect(nextResult).toBe('rechecked');
  });

  test('force: true replaces in-flight attempt so waiters join retry and older settlement cannot clobber it', async () => {
    const tracker = createSingleFlightAsyncTracker<string>();
    const staleGate = deferred<string>();
    const retryGate = deferred<string>();

    const stale = tracker.run(() => staleGate.promise);
    const retry = tracker.run(() => retryGate.promise, { force: true });

    expect(retry).not.toBe(stale);
    expect(tracker.getInFlight()).toBe(retry);
    // Concurrent waiter joins the active forced retry instead of launching a third attempt.
    expect(tracker.run(vi.fn(async () => 'unexpected'))).toBe(retry);

    // When the superseded attempt fails later, it must NOT clear the active retry reference.
    staleGate.reject(new Error('stale failure'));
    await expect(stale).rejects.toThrow('stale failure');
    await Promise.resolve();
    expect(tracker.getInFlight()).toBe(retry);

    retryGate.resolve('recovered');
    await expect(retry).resolves.toBe('recovered');
    await Promise.resolve();
    expect(tracker.getInFlight()).toBeNull();
  });
});
