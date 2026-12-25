import { dialog, ipcMain, type WebContents } from 'electron';

import { CoworkIpcChannel } from '../../shared/cowork/constants';
import {
  type DesktopCommand, DesktopStopAction, type DesktopStopControl, type DesktopStopSnapshot,
  DesktopStopStage, type DesktopStopTarget, DesktopStopTiming,
} from '../../shared/cowork/desktopStop';
import { DSH_SESSION_ID_PREFIX, DshOpsAction } from '../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import { t } from '../i18n';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { snapshotRestartResources } from '../libs/dsh/desktopRestartResources';
import type { DshBootstrap } from '../libs/dsh/dshBootstrap';
import { stopOwnedSessionWithRecovery } from '../remote/remoteQuarantineRecovery';

interface Dependencies {
  canAccessStore(): boolean;
  store(): CoworkStore;
  runtime(): Pick<CoworkRuntime, 'isSessionActive' | 'stopSession' | 'stopDesktopSession'>;
  bootstrap(): DshBootstrap | null;
  owner(): RemoteOwner | null;
  epoch(): string;
  sender(): WebContents | undefined;
  pause(id: string): void;
}

export function matchesStopTarget(store: CoworkStore, id: string, target: DesktopStopTarget): boolean {
  const run = store.remote.run(id);
  if (target.runId) return run?.runId === target.runId;
  if (!target.userMessageId) return false;
  const latest = store.getLatestUserMessage(id);
  return latest?.id === target.userMessageId
    && (!run || latest.metadata?.remoteRunId === run.runId);
}

function impact(deps: Dependencies, bootstrap: DshBootstrap, sessionId: string) {
  const remote = deps.store().remote;
  const targets = [...new Set([sessionId, ...bootstrap.runtimeAdapter.desktopRestartTargets()])].sort();
  let count = 0;
  const titles: string[] = [];
  const tasks = targets.map(id => {
    try {
      remote.assertActor(id, deps.owner());
      count++;
      const title = deps.store().getSession(id, 0)?.title?.replace(/\s+/gu, ' ').trim();
      if (title && titles.length < 5) titles.push('• ' + title.slice(0, 64));
    } catch { /* Never show titles outside the active account. */ }
    return [id, remote.run(id)?.runId];
  });
  const { pid, startedAt } = bootstrap.hostManager.getStatus();
  return { count, titles, key: JSON.stringify([pid, startedAt, tasks]) };
}

export function registerDesktopStop(deps: Dependencies): void {
  let recovering = false;
  ipcMain.handle(CoworkIpcChannel.StopSession, async (event, id: string, target?: DesktopStopTarget) => {
    if (!deps.canAccessStore()) return { success: false };
    try {
      const epoch = deps.epoch();
      const store = deps.store();
      // Older companion surfaces may not carry a message. The main composer
      // must always present the run/message it was displaying at click time.
      const original = target ?? (event.sender === deps.sender() ? {} : undefined);
      if (original && !matchesStopTarget(store, id, original)) return { success: false, stale: true };
      const runId = store.remote.run(id)?.runId;
      const check = () => {
        if (!deps.canAccessStore() || deps.epoch() !== epoch || deps.store() !== store || runId !== store.remote.run(id)?.runId) {
          throw new Error(t('authAccountChanged'));
        }
      };
      const stopping = stopOwnedSessionWithRecovery(store.remote, deps.runtime(), deps.owner(), id, check);
      check();
      deps.pause(id);
      return { success: true, pending: (await stopping) === false };
    } catch (error) {
      console.warn('[DesktopStop] Could not request stop', { sessionId: id, error: error instanceof Error ? error.name : undefined });
      return { success: false };
    }
  });

  ipcMain.handle(CoworkIpcChannel.DesktopStopControl, async (event, input: DesktopStopControl): Promise<DesktopStopSnapshot> => {
    if (!deps.canAccessStore()) return {};
    if (event.sender !== deps.sender() || !input?.sessionId || !Object.values(DesktopStopAction).includes(input.action)) return {};
    const id = input.sessionId;
    const epoch = deps.epoch();
    const store = deps.store();
    const bootstrap = deps.bootstrap();
    const check = () => {
      if (!deps.canAccessStore() || deps.epoch() !== epoch || deps.store() !== store || deps.bootstrap() !== bootstrap
        || event.sender !== deps.sender() || !matchesStopTarget(store, id, input)) throw new Error('Stop target changed');
      store.remote.assertActor(id, deps.owner());
    };
    try {
      check();
      const run = store.remote.run(id);
      const pending = bootstrap?.runtimeAdapter.describeDesktopStop(id, input.action === DesktopStopAction.Resume);
      const snapshot: DesktopStopSnapshot = pending ?? { runId: run?.runId };
      if (pending && bootstrap) {
        const manager = bootstrap.hostManager;
        if (recovering) return { ...pending, stage: DesktopStopStage.Restarting, canRestart: false };
        if (manager.hasPendingBridgeCalls()) {
          return { ...pending, stage: DesktopStopStage.Draining, canRestart: false };
        }
        if (input.action !== DesktopStopAction.Restart || !pending.canRestart || manager.isStopping()
          || bootstrap.isBootstrapInProgress()) return pending;
        recovering = true;
        try {
          const before = impact(deps, bootstrap, id);
          const resources = await snapshotRestartResources(manager.getStatus().pid);
          check();
          const { response } = await dialog.showMessageBox({
            type: 'warning', message: t('desktopStopRestartTitle'),
            detail: [t('desktopStopRestartImpact', { count: before.count }), ...before.titles].join('\n'),
            buttons: [t('desktopStopBack'), t('desktopStopRestart')], cancelId: 0, defaultId: 0, noLink: true,
          });
          if (response !== 1) return pending;
          check();
          const beforeStop = async () => {
            const current = await snapshotRestartResources(manager.getStatus().pid);
            check();
            if (current.key !== resources.key) throw new Error('Restart resources changed');
            if (before.key !== impact(deps, bootstrap, id).key || manager.isStopping() || manager.hasPendingBridgeCalls()
              || !bootstrap.runtimeAdapter.describeDesktopStop(id)?.canRestart) throw new Error('Restart scope changed');
            return current.drain;
          };
          await manager.pluginRecovery.exclusive(() => bootstrap.restart({ beforeStop }));
          check();
          if (!manager.isReady()) throw new Error('Desktop task service did not restart');
          bootstrap.runtimeAdapter.describeDesktopStop(id, true);
          return { ...pending, stage: DesktopStopStage.Restarting, canRestart: false };
        } catch (error) {
          console.warn('[DesktopStop] Recovery could not be verified', { sessionId: id, error: error instanceof Error ? error.name : undefined });
          return { ...pending, stage: DesktopStopStage.RestartFailed, canRestart: false };
        } finally { recovering = false; }
      }
      if (run?.status === RemoteRunStatus.Cancelled) snapshot.stage = DesktopStopStage.Stopped;
      else if (run?.status === RemoteRunStatus.Interrupted) snapshot.stage = DesktopStopStage.Interrupted;
      if (!snapshot.stage || !bootstrap?.hostManager.isReady()) return snapshot;
      const native = store.getSession(id, 0)?.claudeSessionId;
      if (!native) return snapshot;
      const sessionId = native.startsWith(DSH_SESSION_ID_PREFIX) ? native.slice(DSH_SESSION_ID_PREFIX.length) : native;
      const client = bootstrap.hostManager.getClient();
      const command = input.action === DesktopStopAction.EndCommand ? input.command : undefined;
      const verify = () => {
        check();
        if (client !== bootstrap.hostManager.getClient() || store.getSession(id, 0)?.claudeSessionId !== native
          || store.remote.run(id)?.status !== run.status) throw new Error('Command owner changed');
      };
      const commands = await client.callOps<DesktopCommand[]>(DshOpsAction.DesktopCommands,
        { sessionId, coworkSessionId: id, command }, AbortSignal.timeout(DesktopStopTiming.Delivery), verify)
        .catch((): undefined => undefined);
      verify();
      return { ...snapshot, commands };
    } catch { return {}; }
  });
}
