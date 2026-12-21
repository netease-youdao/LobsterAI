import { useEffect, useState } from 'react';

import type { RecoveredSteer } from '../../../shared/cowork/steer';
import { readDurableImageDataUrl } from '../../services/attachmentIntake';
import { i18nService } from '../../services/i18n';
import { deleteRecoveredSteer, sendRecoveredSteer, watchRecoveredSteers } from '../../services/recoveredSteers';

function Attachment({ sessionId, item }: { sessionId: string; item: RecoveredSteer['attachments'][number] }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    if (item.image) void readDurableImageDataUrl(sessionId, item.image).then(data => {
      if (current) setUrl(data);
    });
    return () => { current = false; };
  }, [sessionId, item.image]);
  return url ? <img src={url} alt={item.name} title={item.name} className="h-10 w-10 rounded-md border border-border object-contain" />
    : <span className="break-all text-secondary">{item.name}</span>;
}

export function RecoveredSteers({ sessionId, disabled }: { sessionId: string; disabled: boolean }) {
  const [items, setItems] = useState<RecoveredSteer[]>([]);
  const [edit, setEdit] = useState<{ id: string; text: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const t = i18nService.t.bind(i18nService);

  useEffect(() => watchRecoveredSteers(sessionId, setItems), [sessionId, disabled]);
  if (!items.length) return null;

  const apply = async (id: string, send: boolean, text: string) => {
    if (pending || disabled) return;
    setPending(true);
    setError(false);
    try {
      if (send) {
        if (!await sendRecoveredSteer(sessionId, id, text)) return;
      } else {
        await deleteRecoveredSteer(sessionId, id);
      }
      setItems(rows => rows.filter(row => row.id !== id));
      setEdit(undefined);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };

  return <section aria-label={t('coworkRecoveredSteers')} className="mx-3 mt-2 max-h-48 overflow-y-auto rounded-xl bg-surface-raised px-3 py-2 text-xs">
    <div role="status" className="text-secondary">{t('coworkRecoveredSteers')}</div>
    {items.map(item => {
      const editing = edit?.id === item.id;
      const text = editing ? edit.text : item.text;
      const locked = pending || disabled || Boolean(edit && !editing);
      return <div key={item.id} className="mt-1.5 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          {editing ? <textarea autoFocus aria-label={t('coworkRecoveredEdit')} value={text} disabled={locked}
            onChange={event => setEdit({ id: item.id, text: event.target.value })}
            className="w-full rounded border border-border bg-surface p-1.5 text-foreground" />
            : <div className="line-clamp-3 whitespace-pre-wrap break-all text-foreground" title={text}>{text}</div>}
          {item.attachments.length > 0 && <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {item.attachments.map((file, index) => <Attachment key={index} item={file} sessionId={sessionId} />)}
          </div>}
        </div>
        <button type="button" className="text-accent hover:underline disabled:opacity-50" disabled={locked || !text.trim() && !item.attachments.length}
          onClick={() => void apply(item.id, true, text)}>{t('coworkRecoveredSend')}</button>
        <button type="button" disabled={locked} className="text-secondary hover:underline"
          onClick={() => setEdit(editing ? undefined : { id: item.id, text })}>{t(editing ? 'cancel' : 'edit')}</button>
        {!editing && <button type="button" disabled={locked} className="text-secondary hover:underline"
          onClick={() => void apply(item.id, false, text)}>{t('delete')}</button>}
      </div>;
    })}
    {error && <div role="alert" className="mt-1 text-warning">{t('coworkRecoveredError')}</div>}
  </section>;
}
