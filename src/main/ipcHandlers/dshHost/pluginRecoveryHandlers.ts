import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import { DshHostIpc, DshHostPhase, DshOpsAction, DshPluginUpdateOutcomeKind } from '../../../shared/dshEngine/hostConstants';
import { type PluginRecoveryStatus, RecoveryAction, RecoveryError, RecoveryPhase } from '../../../shared/dshEngine/pluginRecovery';
import { t } from '../../i18n';
import type { DshHostManager } from '../../libs/dsh/dshHostManager';
import { findProfileBackupDirectory } from '../../libs/dsh/dshProfileRecovery';

export function registerPluginRecovery(
  getManager: () => DshHostManager | null | undefined,
  allowed: (event: IpcMainInvokeEvent) => boolean,
) {
  const idle = async (manager: DshHostManager) => !manager.isReady() || (await manager.getClient()
    .callOps<{ idle: boolean }>(DshOpsAction.PluginRecoveryIdle, {}, AbortSignal.timeout(3_000))).idle === true;

  ipcMain.handle(DshHostIpc.Restart, async event => {
    const failure = { ok: false, error: t('dshPluginChangeUnavailable') };
    const manager = getManager();
    if (!manager || !allowed(event)) return failure;
    try {
      const restart = async () => {
        if ((await manager.pluginRecovery?.status())?.phase === RecoveryPhase.Pending && !await idle(manager)) {
          return { ok: false, error: t('dshPluginTasksRunning') };
        }
        if (!allowed(event) || manager !== getManager()) return failure;
        await manager.restart();
        return { ok: true, status: manager.getStatus() };
      };
      return await (manager.pluginRecovery?.exclusive(restart) ?? restart());
    } catch {
      return failure;
    }
  });

  ipcMain.handle(DshHostIpc.PluginRecovery, async (event, action: RecoveryAction): Promise<PluginRecoveryStatus> => {
    const failed = { safe: false, error: RecoveryError.Failed };
    if (!allowed(event) || !Object.values(RecoveryAction).includes(action)) return failed;
    const manager = getManager();
    if (!manager) return failed;
    const recovery = manager.pluginRecovery;
    try {
      if (action === RecoveryAction.Status) {
        const { profileDir } = manager.getStatus();
        const [status, backupPath] = await Promise.all([recovery.status(), findProfileBackupDirectory(profileDir)]);
        if (!allowed(event) || manager !== getManager()) return failed;
        const { phase, profileRecovery } = manager.getStatus();
        return { ...status, profileRecovery: phase === DshHostPhase.Ready ? profileRecovery : undefined, backupPath };
      }
      if (action === RecoveryAction.VerifyRestore) {
        const current = await recovery.status();
        if (current.phase !== RecoveryPhase.Applied || current.safe || current.error || current.canRestore === false) {
          return current;
        }
        const canRestore = await recovery.canRestore().catch(() => false);
        const latest = await recovery.status();
        if (latest.id !== current.id || latest.phase !== RecoveryPhase.Applied || latest.safe || latest.error) {
          return latest;
        }
        return { ...latest, canRestore };
      }
      return await recovery.exclusive(async () => {
        if (!allowed(event) || manager !== getManager()) return failed;
        if (action === RecoveryAction.Discard) {
          await recovery.discard();
          return recovery.status();
        }
        if (action === RecoveryAction.Restore && !await recovery.canRestore()) return failed;
        if (!await idle(manager)) return { ...await recovery.status(), error: RecoveryError.Busy };
        if (!allowed(event) || manager !== getManager()) return failed;
        if (action !== RecoveryAction.Restore) await recovery.setSafe(action === RecoveryAction.Safe);
        await manager.restart({ restorePlugins: action === RecoveryAction.Restore });
        const status = await recovery.status();
        if (action === RecoveryAction.Normal && status.safe) return { ...status, error: RecoveryError.Failed };
        if (action === RecoveryAction.Restore && status.phase !== RecoveryPhase.Restored) {
          return { ...status, error: RecoveryError.Failed };
        }
        return status;
      });
    } catch {
      return failed;
    }
  });

  // Keep the desktop package commands mutually exclusive through the whole RPC.
  // Cancel-install remains a separate channel so it can interrupt a running install.
  return function registerChange<A extends unknown[], R>(
    channel: string,
    run: (event: IpcMainInvokeEvent, ...args: A) => Promise<R>,
  ): void {
    ipcMain.handle(channel, async (event, ...args: A) => {
      const failure = {
        ok: false, error: t('dshPluginChangeUnavailable'), outcome: DshPluginUpdateOutcomeKind.CheckRefused,
        plugins: [] as never[], from: '', to: '',
      };
      if (!allowed(event)) return failure;
      const manager = getManager();
      if (!manager?.pluginRecovery) return run(event, ...args);
      try {
        return await manager.pluginRecovery.exclusive(async () => {
          const status = await manager.pluginRecovery.status();
          if (!allowed(event) || manager !== getManager()
            || status.error || status.phase === RecoveryPhase.Pending || status.phase === RecoveryPhase.Switching) return failure;
          if (status.safe && !(channel === DshHostIpc.SetPluginEnabled && args[1] === false)) return failure;
          return run(event, ...args);
        });
      } catch {
        return failure;
      }
    });
  };
}
