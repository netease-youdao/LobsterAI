import { useState } from 'react';

import { type PluginRecoveryStatus, RecoveryAction, RecoveryError, RecoveryPhase } from '../../../shared/dshEngine/pluginRecovery';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';

const t = (key: string) => i18nService.t(key);
const actionStyle = 'rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-surface-raised disabled:opacity-50';

export function PluginRecoveryPanel({ status, opened, close, refresh, blocked }: {
  status: PluginRecoveryStatus;
  opened: boolean;
  close: () => void;
  refresh: () => Promise<void>;
  blocked: boolean;
}) {
  const [confirm, setConfirm] = useState<RecoveryAction>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RecoveryError>();
  const pending = status.phase === RecoveryPhase.Pending || status.phase === RecoveryPhase.Stale;
  const run = async (action: RecoveryAction) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await dshHostService.pluginRecovery(action);
      if (result.error) setError(result.error);
      else close();
      await refresh();
    } catch {
      setError(RecoveryError.Failed);
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  };
  const dismiss = () => { if (!busy) setConfirm(undefined); };
  const button = (action: RecoveryAction) => (
    <button type="button" className={actionStyle} disabled={busy || blocked} onClick={() => setConfirm(action)}>
      {t(`dshRecoveryAction_${action}`)}
    </button>
  );
  const issue = error ?? status.error;
  if (!opened && !status.safe && !status.phase && !issue && !busy && !confirm) return null;
  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface p-3 text-xs text-secondary">
      {status.phase && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{status.name}</span>
          <span className="font-mono">{status.from} → {status.to}</span>
          {t(`dshRecoveryPhase_${status.phase}`)}
          {pending && button(RecoveryAction.Discard)}
          {status.phase === RecoveryPhase.Applied && !status.safe && button(RecoveryAction.Restore)}
        </div>
      )}
      {(opened || status.safe || issue) && (
        <div className="flex flex-wrap items-center gap-2">
          {status.safe ? t('dshRecoverySafeActive') : t('dshRecoveryBaseHelp')}
          {button(status.safe ? RecoveryAction.Normal : RecoveryAction.Safe)}
          {opened && <button type="button" onClick={close} className={actionStyle}>{t('close')}</button>}
        </div>
      )}
      {busy && <p role="status">{t('loading')}</p>}
      {issue && <p role="alert" className="text-red-500">{t(`dshRecoveryError_${issue}`)}</p>}
      {confirm && (
        <Modal isOpen onClose={dismiss} onEscape={dismiss}
          overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
          className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal">
          <h3 className="mb-3 text-base font-semibold text-foreground">{t(`dshRecoveryAction_${confirm}`)}</h3>
          <p className="text-sm text-secondary">{confirm === RecoveryAction.Discard
            ? t('dshRecoveryDiscardHelp') : t('dshRecoveryRestartHelp') + ' ' + t(
              confirm === RecoveryAction.Restore ? 'dshRecoveryRestoreHelp'
                : confirm === RecoveryAction.Safe ? 'dshRecoveryBaseHelp' : 'dshRecoveryNormalHelp',
            )}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button className={actionStyle} type="button" disabled={busy} onClick={dismiss}>{t('cancel')}</button>
            <button className={actionStyle} type="button" disabled={busy} onClick={() => void run(confirm)}>
              {busy ? t('loading') : t(`dshRecoveryAction_${confirm}`)}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
