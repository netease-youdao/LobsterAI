import { CheckCircleIcon, InformationCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import { DshProfileRecoveryState as State, isAutomaticBaseMode } from '../../../shared/dshEngine/pluginRecovery';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';

const messages: Record<State, string> = {
  [State.Restored]: 'dshProfileRestored',
  [State.Defaults]: 'dshProfileDefaults',
  [State.BaseConfig]: 'dshProfileBaseConfig',
  [State.BasePlugin]: 'dshProfileBasePlugin',
  [State.BaseBlocked]: 'dshProfileBaseBlocked',
};

export const ChannelsUnavailable = 'channels-unavailable';
export type RecoveryNoticeState = State | typeof ChannelsUnavailable;

interface Props {
  state: RecoveryNoticeState;
  repairing: boolean;
  error: string | null;
  onRepair: () => void;
}

export function DshRecoveryDetails({ state, repairing, error, onRepair, blocked }: Props & { blocked?: boolean }) {
  const channels = state === ChannelsUnavailable;
  const limited = channels || isAutomaticBaseMode(state);
  return (
    <div>
      {limited && !channels && <p className="font-medium text-foreground">{i18nService.t('dshProfileBaseTitle')}</p>}
      <p className={limited ? 'mt-1 text-secondary' : ''}>{i18nService.t(channels ? 'dshChannelsUnavailable' : messages[state])}</p>
      {limited && error && <p className="mt-1 text-red-600 dark:text-red-400">{error}</p>}
      {limited && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" onClick={onRepair} disabled={repairing || blocked}
            className="rounded-lg bg-action px-3 py-1 text-xs font-medium text-action-foreground hover:bg-action-hover disabled:opacity-60">
            {i18nService.t(repairing ? 'openClawRepairRunning' : channels || state === State.BaseConfig ? 'dshProfileRepair' : 'retry')}
          </button>
          {!channels && state !== State.BaseBlocked && (
            <button type="button" className="text-xs text-secondary hover:text-foreground hover:underline"
              onClick={() => { void dshHostService.openProfileDir(); }}>
              {i18nService.t('dshPluginsOpenDataDir')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function DshRecoveryNotice({ suspended, ...props }: Props & { suspended: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  const limited = props.state === ChannelsUnavailable || isAutomaticBaseMode(props.state);
  useEffect(() => {
    if (limited || suspended || dismissed) return;
    const timeout = window.setTimeout(() => setDismissed(true), 6500);
    return () => window.clearTimeout(timeout);
  }, [limited, suspended, dismissed]);
  if (suspended || dismissed) return null;
  const Icon = limited ? InformationCircleIcon : CheckCircleIcon;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-12 z-[90] flex justify-center px-4">
      <div role="status" className="non-draggable pointer-events-auto flex max-w-md items-start gap-2 rounded-xl border border-border bg-surface p-3 text-[13px] leading-5 text-foreground shadow-lg">
        <Icon className="h-5 w-5 shrink-0 text-secondary" aria-hidden="true" />
        <DshRecoveryDetails {...props} />
        <button type="button" onClick={() => setDismissed(true)} aria-label={i18nService.t('close')}
          className="shrink-0 rounded p-0.5 text-secondary hover:bg-surface-raised hover:text-foreground">
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
