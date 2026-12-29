import { ScheduleAccess, type ScheduleAccessChange, type ScheduleAccessPanel } from '@shared/remote/desktopSchedules';
import { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { loadScheduleAccess } from '../../services/scheduleAccess';

const t = (key: string) => i18nService.t(key);
const titles = {
  [ScheduleAccess.Off]: 'remoteSchedulesOff',
  [ScheduleAccess.View]: 'remoteSchedulesView',
  [ScheduleAccess.Manage]: 'remoteSchedulesManage',
};

export function ScheduleAccessList({ online, onOpenTasks }: { online: boolean; onOpenTasks?: () => void }) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<ScheduleAccessPanel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<ScheduleAccessChange>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPanel(null);
    setBusy(true);
    setError('');
    setConfirm(undefined);
    void loadScheduleAccess().then(result => {
      if (!current) return;
      setPanel(result);
      if (!result) setError('remoteSchedulesUnavailable');
    }).catch(() => {
      if (current) setError('remoteSchedulesUnavailable');
    }).finally(() => {
      if (current) setBusy(false);
    });
    return () => { current = false; };
  }, [open, online, refresh]);

  const save = async (change: ScheduleAccessChange) => {
    setConfirm(undefined);
    setBusy(true);
    setError('');
    try {
      const result = await loadScheduleAccess(change);
      setPanel(result);
      if (!result) setError('remoteSchedulesUnavailable');
    } catch {
      setPanel(null);
      setError('remoteSaveFailed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-t border-border px-5 py-3 text-[13px]">
      <button type="button" aria-expanded={open} className="flex w-full items-center justify-between font-medium"
        onClick={() => setOpen(!open)}>
        {t('remoteSchedulesTitle')}<span aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && <div className="mt-2 space-y-2 text-xs">
        {busy && <p role="status">{t('loading')}</p>}
        {error && <div role="alert" className="text-red-600">{t(error)}
          <button type="button" className="ml-2 underline" onClick={() => setRefresh(value => value + 1)}>{t('retry')}</button>
        </div>}
        {panel && <>
          <p className="break-words text-secondary">{panel.desktop} · {panel.account}</p>
          <p className="text-secondary">{t(panel.items.length ? 'remoteSchedulesHint' : 'remoteSchedulesEmpty')}</p>
          {onOpenTasks && <button type="button" className="text-primary hover:underline" onClick={onOpenTasks}>
            {t('shortcutOpenScheduledTasks')}
          </button>}
          {panel.items.map(item => (
            <div key={item.token} className="space-y-2 border-t border-border pt-2">
              <div className="break-words font-medium">{item.displayName} · {item.mobileDeviceId.slice(-6)}</div>
              {item.pending && <p role="status">{t('remoteSchedulesPending')}</p>}
              {item.schedules.length > 0 && <details>
                <summary className="cursor-pointer text-secondary">{t('remoteSchedulesEdited')}</summary>
                <ul>{item.schedules.map((name, index) => <li key={index} className="truncate">{name}</li>)}</ul>
              </details>}
              <div className="flex gap-1 rounded-lg bg-black/5 p-1 dark:bg-white/5">
                {Object.values(ScheduleAccess).map(mode => {
                  const change = { token: item.token, mode };
                  return <button type="button" key={mode} aria-pressed={item.mode === mode}
                    className="flex-1 rounded-md px-1 py-1.5 aria-pressed:bg-surface aria-pressed:shadow-sm disabled:opacity-60"
                    disabled={busy || item.mode === mode || mode !== ScheduleAccess.Off && (!online || !panel.online)
                      || mode === ScheduleAccess.Manage && !item.canManage}
                    onClick={() => mode === ScheduleAccess.Manage ? setConfirm(change) : void save(change)}>
                    {t(titles[mode])}
                  </button>;
                })}
              </div>
              {confirm?.token === item.token && <div className="space-y-2 rounded-lg bg-amber-500/10 p-2 leading-5">
                <p>{t('remoteSchedulesConfirm')}</p>
                <div className="flex justify-end gap-3">
                  <button type="button" onClick={() => setConfirm(undefined)}>{t('cancel')}</button>
                  <button type="button" className="font-semibold" disabled={busy || !online}
                    onClick={() => void save(confirm)}>{t('remoteSchedulesAllow')}</button>
                </div>
              </div>}
            </div>
          ))}
        </>}
      </div>}
    </section>
  );
}
