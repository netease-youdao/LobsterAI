import { DarklineOperation } from '@shared/darkline/constants';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);
const fields = {
  [DarklineOperation.Search]: { title: 'darklineSearch', label: 'darklineSearchPrompt', initial: '' },
  [DarklineOperation.Split]: { title: 'darklineSplit', label: 'darklineSplitPrompt', initial: '1' },
  [DarklineOperation.Rotate]: { title: 'darklineRotate', label: 'darklineRotatePrompt', initial: '90' },
};
export type DarklineDialogOperation = keyof typeof fields;

interface Props {
  operation: DarklineDialogOperation;
  fileName: string;
  actions: {
    onSearch: (query: string) => void;
    onRotate: (degrees: number) => void;
    onSplit: (every: number) => void;
    isBusy?: boolean;
  };
  onDismiss: () => void;
}

const inputClass = 'mt-2 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20';

export default function DarklineActionDialog({ operation, fileName, actions, onDismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = fields[operation];
  const [value, setValue] = useState(field.initial);
  const isSplit = operation === DarklineOperation.Split;
  const valid = isSplit ? /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) : Boolean(value.trim());

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector('input')?.select();
    return () => element?.close();
  }, []);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || actions.isBusy) return;
    onDismiss();
    switch (operation) {
      case DarklineOperation.Search: actions.onSearch(value.trim()); break;
      case DarklineOperation.Split: actions.onSplit(Number(value)); break;
      case DarklineOperation.Rotate: actions.onRotate(Number(value)); break;
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label={t(field.title)}
      className="m-auto w-[400px] max-w-[92vw] rounded-2xl border border-border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/30"
      onCancel={onDismiss}
      onKeyDown={event => event.stopPropagation()}
    >
      <form onSubmit={submit}>
        <h2 className="text-base font-semibold">{t(field.title)}</h2>
        <p className="mt-1 truncate text-xs text-secondary" title={fileName}>{fileName}</p>
        <label className="mt-5 block text-sm">
          {t(field.label)}
          {operation === DarklineOperation.Rotate ? (
            <select className={inputClass} value={value} onChange={event => setValue(event.target.value)}>
              {[90, 180, 270].map(angle => <option key={angle} value={angle}>{angle}°</option>)}
            </select>
          ) : (
            <input
              type={isSplit ? 'number' : 'search'}
              min={isSplit ? 1 : undefined}
              step={isSplit ? 1 : undefined}
              className={inputClass}
              value={value}
              onChange={event => setValue(event.target.value)}
              required
            />
          )}
        </label>
        {operation !== DarklineOperation.Search && (
          <p className="mt-2 text-xs text-secondary">{t('darklineSaveCopy')}</p>
        )}
        <div className="mt-5 flex justify-end gap-2 text-sm">
          <button type="button" onClick={onDismiss} className="rounded-lg border border-border px-4 py-2 hover:bg-surface">
            {t('cancel')}
          </button>
          <button type="submit" disabled={!valid || actions.isBusy} className="rounded-lg bg-primary px-4 py-2 text-white hover:opacity-90 disabled:opacity-40">
            {t(field.title)}
          </button>
        </div>
      </form>
    </dialog>
  );
}
