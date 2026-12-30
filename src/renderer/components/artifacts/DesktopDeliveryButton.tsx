import { ArrowPathIcon, CheckCircleIcon, ClockIcon, CloudIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DesktopDeliveryAction, type DesktopDeliveryItem, DesktopDeliveryState } from '@shared/remote/desktopDelivery';
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { desktopDelivery, desktopFileStatus, sendDesktopFiles } from '@/services/desktopDelivery';
import { i18nService } from '@/services/i18n';
import { ownershipBatchService } from '@/services/ownershipBatch';
import { remoteSettingsService } from '@/services/remoteSettings';

import Modal from '../common/Modal';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import { formatLibrarySize } from '../library/libraryItemPresentation';
import { isCloudSyncEnabled } from '../settings/remoteControlState';
import Tooltip, { TooltipAlign } from '../ui/Tooltip';

const t = (key: string) => i18nService.t(key);
const iconButton = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50';
const actionButton = 'shrink-0 rounded-lg bg-action px-3 py-1.5 text-sm font-medium text-action-foreground disabled:opacity-40';
const refreshDelays = [2000, 5000, 10000];

interface DialogProps {
  sessionId: string;
  epoch: string;
  account: string;
  close: () => void;
}

function DeliveryDialog({ sessionId, epoch, account, close }: DialogProps) {
  const { summary } = useSyncExternalStore(ownershipBatchService.subscribeSummary,
    ownershipBatchService.getSummarySnapshot, ownershipBatchService.getSummarySnapshot);
  const owner = summary?.accountGeneration === epoch ? summary.account : null;
  const destination = owner ? [owner.label, owner.scopeLabel].join(' · ') : account;
  useEffect(() => {
    if (ownershipBatchService.getSummarySnapshot().summary?.accountGeneration !== epoch) void ownershipBatchService.refreshSummary();
  }, [epoch]);
  const active = useRef(true);
  const [items, setItems] = useState<DesktopDeliveryItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [next, setNext] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const busy = loading || sending;
  const available = items.filter(item => item.ticket);
  const single = available.length === 1;
  const others = items.filter(item => !item.ticket);
  const load = useCallback(async (after?: string) => {
    setLoading(true);
    setNotice('');
    const page = await desktopDelivery({ action: DesktopDeliveryAction.List, sessionId, expectedAccountEpoch: epoch, after });
    if (!active.current) return;
    setLoading(false);
    const entries = page.items;
    if (!entries) {
      setNotice(t('desktopDeliveryUnavailable'));
      return;
    }
    if (!after) setSelected(new Set());
    setItems(previous => after ? [...previous, ...entries] : entries);
    setNext(page.next);
    if (!after && !entries.length && !page.next) setNotice(t('desktopDeliveryEmpty'));
  }, [sessionId, epoch]);
  useEffect(() => {
    active.current = true;
    void load();
    return () => { active.current = false; };
  }, [load]);

  // Refresh only pending rows, without replacing selections or continuously polling the file system.
  const pending = items.filter(item => item.state === DesktopDeliveryState.Queued).map(item => item.id).join(',');
  useEffect(() => {
    if (!pending || busy || next || items.length > 20 || available.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async (index: number) => {
      const page = await desktopDelivery({ action: DesktopDeliveryAction.List, sessionId, expectedAccountEpoch: epoch });
      if (cancelled || !page.items) return;
      const changes = new Map(page.items.filter(item => item.state !== DesktopDeliveryState.Queued).map(item => [item.id, item]));
      if (pending.split(',').some(id => changes.has(id))) {
        setItems(rows => rows.map(item => item.state === DesktopDeliveryState.Queued ? changes.get(item.id) ?? item : item));
        setNotice('');
      } else if (index + 1 < refreshDelays.length) {
        timer = setTimeout(() => void refresh(index + 1), refreshDelays[index + 1]);
      }
    };
    timer = setTimeout(() => void refresh(0), refreshDelays[0]);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pending, busy, next, items.length, available.length, sessionId, epoch]);

  const send = async (chosen: Set<string>) => {
    if (busy || !chosen.size) return;
    setSending(true);
    const result = await sendDesktopFiles(sessionId, epoch, items, chosen, () => {
      const { state } = remoteSettingsService.getSnapshot();
      return state?.accountEpoch === epoch && isCloudSyncEnabled(state);
    });
    if (!active.current) return;
    setSending(false);
    setNotice(result.count === chosen.size ? t('desktopDeliveryAccepted')
      : t('desktopDeliveryResult').replace('{count}', String(result.count)).replace('{total}', String(chosen.size)));
    setItems(result.items);
    setSelected(new Set());
  };

  return (
    <Modal onClose={close} onEscape={close} className="mx-4 w-[480px] max-w-full rounded-2xl border border-border bg-background shadow-modal">
      <div role="dialog" aria-modal="true" aria-label={t('desktopDeliveryTitle')} className="flex max-h-[80vh] flex-col">
        <div className="flex items-center gap-2 px-5 pb-3 pt-4">
          <CloudIcon className="h-5 w-5 text-secondary" aria-hidden="true" />
          <h3 className="flex-1 text-base font-semibold text-foreground">{t('desktopDeliveryTitle')}</h3>
          <button type="button" className={iconButton} aria-label={t('artifactRefresh')} title={t('artifactRefresh')}
            disabled={busy || !!selected.size} onClick={() => void load()}>
            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button type="button" className={iconButton} aria-label={t('close')} onClick={close}><XMarkIcon className="h-4 w-4" /></button>
        </div>
        <div className="px-5 pb-3 text-xs leading-5 text-secondary">
          <div className="truncate" title={destination}>{t('desktopDeliveryAccount').replace('{account}', destination)}</div>
          {available.length > 0 && <p>{t('desktopDeliveryHint')}</p>}
        </div>
        <div className="min-h-0 overflow-y-auto border-t border-border/70 px-5">
          {[...available, ...others].map(item => {
            const pick = item.ticket && !single;
            const Row = pick ? 'label' : 'div';
            const complete = item.state === DesktopDeliveryState.Published;
            return (
              <Row key={item.id} className={`flex items-center gap-3 border-b border-border/60 py-3 last:border-0 ${pick ? 'cursor-pointer' : ''}`}>
                <FileTypeIcon fileName={item.name} className="h-7 w-7" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground" title={item.name}>{item.name}</div>
                  {item.location && <div className="truncate text-xs text-secondary" title={item.location}>{item.location}</div>}
                  <div className={`mt-0.5 flex items-center gap-1 text-xs ${complete ? 'text-emerald-700 dark:text-emerald-400' : 'text-secondary'}`}>
                    {complete && <CheckCircleIcon className="h-3.5 w-3.5 shrink-0" />}
                    {item.state === DesktopDeliveryState.Queued && <ClockIcon className="h-3.5 w-3.5 shrink-0" />}
                    <span>{t(desktopFileStatus(item))}</span>
                    {item.size > 0 && <span className="shrink-0 text-secondary">· {formatLibrarySize(item.size)}</span>}
                  </div>
                </div>
                {pick && <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={selected.has(item.id)} disabled={busy}
                  onChange={event => {
                    const chosen = new Set(selected);
                    if (event.target.checked) chosen.add(item.id); else chosen.delete(item.id);
                    setSelected(chosen);
                  }} />}
                {single && item.ticket && <button type="button" className={actionButton} disabled={busy}
                  onClick={() => void send(new Set([item.id]))}>{t('desktopDeliverySingle')}</button>}
              </Row>
            );
          })}
          {next && <button type="button" className="my-2 text-sm text-primary" disabled={busy}
            onClick={() => void load(next)}>{t('desktopDeliveryMore')}</button>}
        </div>
        {(busy || notice || available.length > 1) && (
          <div className="flex items-center justify-end gap-3 border-t border-border/70 px-5 py-3">
            <span role="status" className="flex-1 text-xs text-secondary">{sending ? t('desktopDeliverySending') : loading ? t('desktopDeliveryWorking') : notice}</span>
            {available.length > 1 && <button type="button" className={actionButton}
              disabled={!selected.size || busy} onClick={() => void send(selected)}>
              {selected.size ? t('desktopDeliverySend').replace('{count}', String(selected.size)) : t('desktopDeliveryChoose')}
            </button>}
          </div>
        )}
      </div>
    </Modal>
  );
}

export const ProjectedDeliveryContext = createContext<(() => void) | undefined>(undefined);

function DeliveryControl({ sessionId, epoch, account, onOpen }: Omit<DialogProps, 'close'> & { onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip portal align={TooltipAlign.End} content={t('desktopDeliveryTitle')} delay={280} disabled={open}>
        <button type="button" className={iconButton} aria-label={t('desktopDeliveryTitle')} aria-haspopup="dialog"
          aria-expanded={open} onClick={() => onOpen ? onOpen() : setOpen(true)}>
          <CloudIcon className="h-4 w-4" />
        </button>
      </Tooltip>
      {open && <DeliveryDialog sessionId={sessionId} epoch={epoch} account={account} close={() => setOpen(false)} />}
    </>
  );
}

export function useDesktopDestination() {
  const { state } = useSyncExternalStore(remoteSettingsService.subscribeSummary,
    remoteSettingsService.getSnapshot, remoteSettingsService.getSnapshot);
  if (!state?.owner || !state.accountEpoch || state.accountTransitionPending || !isCloudSyncEnabled(state)
    || !window.electron?.remote?.desktopDelivery) return null;
  return state;
}

export function ProjectedDeliveryDialog({ sessionId, close }: Pick<DialogProps, 'sessionId' | 'close'>) {
  const state = useDesktopDestination();
  if (!state?.owner || !state.accountEpoch) return null;
  return <DeliveryDialog key={state.accountEpoch} sessionId={sessionId} epoch={state.accountEpoch}
    account={[state.owner.userId, state.owner.scopeKey].join(' · ')} close={close} />;
}

export function DesktopDeliveryButton({ sessionId }: { sessionId: string }) {
  const onOpen = useContext(ProjectedDeliveryContext);
  if (onOpen) return <DeliveryControl sessionId={sessionId} epoch="" account="" onOpen={onOpen} />;
  return window.electron?.remote?.desktopDelivery ? <LocalDeliveryButton sessionId={sessionId} /> : null;
}

function LocalDeliveryButton({ sessionId }: { sessionId: string }) {
  const state = useDesktopDestination();
  if (!state?.owner || !state.accountEpoch) return null;
  return <DeliveryControl key={state.accountEpoch} sessionId={sessionId} epoch={state.accountEpoch}
    account={[state.owner.userId, state.owner.scopeKey].join(' · ')} />;
}
