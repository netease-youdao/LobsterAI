import { CheckIcon } from '@heroicons/react/20/solid';
import { useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';

import { CompanionPortrait, type CompanionPortraitSummary, companionPortraitUrl, isAnimatedCompanionPortrait } from '../../../shared/desktopCompanion/portraits';
import { i18nService } from '../../services/i18n';
import { prepareSkinKitOnboarding } from '../../services/skinKitOnboarding';
import { setInstalledKits, setMarketplaceKits } from '../../store/slices/kitSlice';
import MagicIcon from '../icons/MagicIcon';
import TrashIcon from '../icons/TrashIcon';
import SkinDeleteConfirmDialog from '../skin/SkinDeleteConfirmDialog';

interface Props {
  activeId?: string;
  disabled: boolean;
  onApply: (id: string) => Promise<void>;
  onStart?: (text: string, kitId: string) => void;
}

export default function CompanionPortraitSettings({ activeId, disabled, onApply, onStart }: Props) {
  const t = (key: string) => i18nService.t(key);
  const dispatch = useDispatch();
  const api = window.electron.desktopCompanion;
  const [portraits, setPortraits] = useState<CompanionPortraitSummary[] | null>(null);
  const [deletion, setDeletion] = useState<CompanionPortraitSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const items = await api.listPortraits();
        if (current === revision) setPortraits(items);
      } catch {
        if (current === revision) setError('desktopCompanionRequestFailed');
      }
    };
    const unsubscribe = api.onPortraitsChanged(() => void refresh());
    void refresh();
    return () => { ++revision; unsubscribe(); };
  }, [api]);

  const perform = async (operation: () => Promise<void>, errorKey: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch { setError(errorKey); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const start = () => perform(async () => {
    const kit = await prepareSkinKitOnboarding(undefined, CompanionPortrait.KitId);
    dispatch(setMarketplaceKits(kit.marketplaceKits));
    dispatch(setInstalledKits(kit.installedKits));
    onStart?.(kit.prompt, kit.kitId);
  }, 'desktopCompanionPortraitCreateFailed');

  return (
    <div className="px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-medium text-foreground">{t('desktopCompanionPortraits')}</h4>
          <p className="mt-1 text-xs leading-5 text-secondary">{t('desktopCompanionPortraitGuide')}</p>
        </div>
        {onStart && <button type="button" disabled={busy || disabled} onClick={() => void start()}
          className="inline-flex h-8 items-center rounded-lg bg-action px-3.5 text-xs font-medium text-action-foreground hover:bg-action-hover disabled:opacity-50">
          <MagicIcon className="mr-1.5 h-3.5 w-3.5" />{t('desktopCompanionPortraitCreate')}
        </button>}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{t(error)}</p>}
      {portraits?.length === 0 && <p className="mt-3 text-xs text-secondary">{t('desktopCompanionPortraitEmpty')}</p>}
      {!!portraits?.length && <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('desktopCompanionPortraits')}>
        {portraits.map(portrait => {
          const selected = activeId === portrait.id;
          return <div key={portrait.id} className={'flex min-w-0 items-center rounded-xl border px-2 ' + (selected ? 'border-action bg-surface-raised' : 'border-border')}>
            <button type="button" role="radio" aria-checked={selected} disabled={busy || disabled} title={portrait.name} aria-label={portrait.name}
              className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-xs font-medium text-foreground disabled:opacity-50"
              onClick={() => { if (!selected) void perform(() => onApply(portrait.id), 'desktopCompanionRequestFailed'); }}>
              <img src={companionPortraitUrl(portrait.id)} alt="" draggable={false} className="h-12 w-12 shrink-0 object-contain" />
              <span className="min-w-0">
                <span className="block truncate">{portrait.name}</span>
                <span className="mt-0.5 block text-[11px] font-normal text-secondary">
                  {t(isAnimatedCompanionPortrait(portrait.id) ? 'desktopCompanionPortraitAnimated' : 'desktopCompanionPortraitStatic')}
                </span>
              </span>{selected && <CheckIcon className="h-4 w-4 shrink-0" />}
            </button>
            <button type="button" disabled={busy || disabled} aria-label={t('desktopCompanionPortraitDeleteLabel').replace('{name}', portrait.name)}
              onClick={() => setDeletion(portrait)} className="rounded p-1.5 text-secondary hover:text-destructive"><TrashIcon className="h-4 w-4" /></button>
          </div>;
        })}
      </div>}
      {deletion && <SkinDeleteConfirmDialog companionPortrait skinName={deletion.name} isActive={deletion.id === activeId} isDeleting={busy}
        onCancel={() => setDeletion(null)} onConfirm={() => void perform(async () => {
          try { await api.deletePortrait(deletion.id); } finally { setDeletion(null); }
        }, 'desktopCompanionRequestFailed')} />}
    </div>
  );
}
