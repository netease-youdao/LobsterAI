import { ChevronDownIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AttachmentIntakeResult } from '../../services/attachmentIntake';
import { i18nService } from '../../services/i18n';
import { captureAttachment, keepScreenshotWindow, setKeepScreenshotWindow } from '../../services/screenshot';
import Modal from '../common/Modal';

interface Props {
  workspace: string;
  sessionId?: string;
  disabled: boolean;
  onAttach(result: AttachmentIntakeResult): void;
  onError(message: string): void;
}

export default function ScreenshotButton({ workspace, sessionId, disabled, onAttach, onError }: Props) {
  const [menu, setMenu] = useState<{ right: number; bottom: number } | null>(null);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const t = (key: string) => i18nService.t(key);
  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    const outside = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!root.current?.contains(node) && !popup.current?.contains(node)) dismiss();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [menu]);

  const capture = async (visible: boolean) => {
    if (busy || disabled) return;
    setMenu(null);
    setBusy(true);
    try {
      const result = await captureAttachment(workspace, sessionId, visible);
      if (result.error) onError(t(result.error));
      if (result.intake) onAttach(result.intake);
    } finally {
      setBusy(false);
    }
  };
  const close = () => setSettings(false);
  const item = 'flex w-full rounded-md px-3 py-2 text-left text-sm hover:bg-surface-raised';
  return <>
    <div ref={root} className="flex h-7 shrink-0 items-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground">
      <button type="button" className="flex h-7 w-7 items-center justify-center rounded-lg disabled:opacity-40"
        aria-label={t('screenshotStart')} title={t('screenshotStart')} disabled={busy || disabled}
        onClick={() => void capture(keepScreenshotWindow())}>
        <svg className="h-[19px] w-[19px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M7 2l9.3 17.8a3.6 3.6 0 1 0 1.1-5L14 17 M17 2 7.7 19.8a3.6 3.6 0 1 1-1.1-5L10 17" />
        </svg>
      </button>
      <button type="button" aria-expanded={!!menu} aria-label={t('screenshotMenu')} title={t('screenshotMenu')}
        className="flex h-7 w-4 items-center rounded-md hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10"
        disabled={busy || disabled} onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          setKeep(keepScreenshotWindow());
          setMenu(menu ? null : { right: Math.max(8, window.innerWidth - rect.right), bottom: window.innerHeight - rect.top + 6 });
        }}><ChevronDownIcon className="h-3.5 w-3.5" strokeWidth={2} /></button>
    </div>
    {menu && createPortal(<div ref={popup} style={menu} className="fixed z-[100] min-w-40 rounded-xl border border-border bg-surface p-1 text-foreground shadow-lg">
      <button type="button" className={item} onClick={() => void capture(!keep)}>{t(keep ? 'screenshotHide' : 'screenshotShow')}</button>
      <div className="mx-2 my-1 border-t border-border" />
      <button type="button" className={item} onClick={() => { setMenu(null); setSettings(true); }}>{t('settings')}</button>
    </div>, document.body)}
    {settings && <Modal onClose={close} onEscape={close} className="w-[420px] max-w-[94vw] rounded-2xl border border-border bg-surface p-5 text-foreground shadow-xl">
      <div className="flex items-center justify-between border-b border-border pb-4">
        <h2 className="text-base font-semibold">{t('screenshotSettings')}</h2>
        <button type="button" onClick={close} aria-label={t('close')}><XMarkIcon className="h-5 w-5" /></button>
      </div>
      <button type="button" role="switch" aria-checked={keep} className="flex w-full items-center justify-between gap-4 pt-5 text-left text-sm"
        onClick={() => {
          if (setKeepScreenshotWindow(!keep)) setKeep(!keep);
          else onError(t('screenshotPreferenceFailed'));
        }}>
        {t('screenshotKeep')}
        <span className={`flex h-5 w-9 shrink-0 rounded-full p-0.5 ${keep ? 'justify-end bg-emerald-500' : 'bg-neutral-400'}`}>
          <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
        </span>
      </button>
    </Modal>}
  </>;
}
