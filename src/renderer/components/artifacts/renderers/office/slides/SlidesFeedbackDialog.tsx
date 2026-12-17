import { ArrowRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { SlidesShapeKind } from '@shared/office/slides/slidesAgent';
import { RevisionStatus } from '@shared/pptCreation/revision';
import { useEffect, useState } from 'react';

import Modal from '@/components/common/Modal';
import { i18nService } from '@/services/i18n';
import type { SlidesEditorSession } from '@/services/office/slides/slidesEditorSession';
import {
  FeedbackField as F, type FeedbackRequest, type FeedbackSnapshot, isDimension, proposeFeedback, reviewFeedback,
} from '@/services/office/slides/slidesFeedback';
import { LinkedLayoutError } from '@/services/office/slides/slidesMeasurement';

const t = (key: string, n?: number) => i18nService.t('slidesFeedback' + key).replace('{n}', String(n));
const input = 'w-full min-w-0 rounded-lg border border-border bg-surface px-2.5 py-2 text-sm focus:border-primary disabled:opacity-60';
const button = 'rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-surface-raised disabled:opacity-40';
const action = 'rounded-lg bg-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-40';
const notes = F.Notes;
function objectLabel(item: FeedbackSnapshot['pages'][number]['shapes'][number]) {
  const table = item.table?.[0]?.filter(Boolean).join(' / ');
  const chart = item.chart?.map(series => series.name).filter(Boolean).join(' / ');
  const value = item.kind === SlidesShapeKind.Table ? [i18nService.t('slidesReviewField_set_table_cell'), table].filter(Boolean).join(' · ')
    : item.kind === SlidesShapeKind.Chart ? [i18nService.t('slidesChart'), chart].filter(Boolean).join(' · ')
      : item.kind === SlidesShapeKind.Picture ? i18nService.t('slidesPicture') : item.text || item.name || t('Unknown');
  return '#' + item.id + ' · ' + Array.from(value.replace(/\s+/g, ' ')).slice(0, 56).join('');
}

interface Props { session: SlidesEditorSession; open: boolean; onClose: () => void }

export function SlidesFeedbackDialog({ session, open, onClose }: Props) {
  const [snapshot, setSnapshot] = useState<FeedbackSnapshot>();
  const [slideId, setSlideId] = useState(0);
  const [shapeId, setShapeId] = useState('');
  const [preferred, setPreferred] = useState<F>(F.Text);
  const [value, setValue] = useState('');
  const [find, setFind] = useState('');
  const [row, setRow] = useState(1);
  const [column, setColumn] = useState(1);
  const [requests, setRequests] = useState<FeedbackRequest[]>([]);
  const [locked, setLocked] = useState<number[]>([]);
  const [review, setReview] = useState<ReturnType<typeof reviewFeedback>>();
  const [partial, setPartial] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => { setRequests([]); setLocked([]); setSnapshot(undefined); }, [session]);
  useEffect(() => {
    if (!open) return;
    try {
      const selected = session.chatReference();
      const state = session.feedbackSnapshot();
      const page = state.pages[session.currentIndex];
      const selectedShape = page?.shapes.find(s => s.id === selected?.shapeId);
      const passage = selectedShape?.text && selected?.text && selectedShape.text !== selected.text ? selected.text : '';
      setSnapshot(state);
      setSlideId(page?.id ?? 0);
      setShapeId(selectedShape?.id ?? '');
      setPreferred(passage ? F.Range : F.Text);
      setFind(passage);
      setValue('');
      setRow(1);
      setColumn(1);
      setReview(undefined);
      setNotice('');
      setPartial(false);
    } catch { setNotice(t('Blocked')); }
  }, [open, session]);

  if (!open) return null;
  const page = snapshot?.pages.find(p => p.id === slideId && !p.hidden) ?? snapshot?.pages.find(p => !p.hidden);
  const editNotes = shapeId === notes && !page?.notesLinked;
  const shapes = page?.shapes.filter(s => s.fields.length) ?? [];
  const shape = editNotes ? undefined : shapes.find(s => s.id === shapeId) ?? shapes[0];
  const fields = shape?.fields ?? (page && !page.notesLinked ? [F.Notes] : []);
  const field = fields.includes(preferred) ? preferred : fields[0];
  const current = field === F.Notes ? page?.notes : field === F.Cell ? shape?.table?.[row - 1]?.[column - 1]
    : field === F.Range ? shape?.text : shape?.[field];
  const protectedPage = !!page && locked.includes(page.id);
  const reset = () => { setReview(undefined); setPartial(false); setNotice(''); };
  const clear = () => { setValue(''); setFind(''); setColumn(1); setRow(1); setPreferred(F.Text); setNotice(''); };
  const add = () => {
    if (!snapshot || !page || !field || protectedPage) return;
    try {
      const request = proposeFeedback(snapshot, {
        slideId: page.id, shape: shape?.id ?? '', field, ...(field === F.Cell && { row, column }), ...(field === F.Range && { find }),
      }, value);
      if (requests.some(r => r.id === request.id)) { setNotice(t('Already')); return; }
      reset();
      setRequests([...requests, request]);
      setValue('');
      setNotice(t('Added'));
    } catch { setNotice(t('Invalid')); }
  };
  const compare = (separate: boolean) => {
    try {
      const fresh = session.feedbackSnapshot();
      setSnapshot(fresh);
      setReview(reviewFeedback(fresh, requests, locked, separate));
      setPartial(separate);
      setNotice('');
    } catch { reset(); setNotice(t('Stale')); }
  };
  const apply = async () => {
    if (busy || !review?.edits.length || !session.editable) return;
    setBusy(true);
    try {
      const latest = session.feedbackSnapshot();
      const checked = reviewFeedback(latest, requests, locked, partial);
      if (review.revision !== latest.revision || JSON.stringify(review.edits) !== JSON.stringify(checked.edits)) {
        reset(); setNotice(t('Stale')); return;
      }
      session.applyAgentEdits(checked.edits, checked.revision, [], false, true);
      setRequests(checked.rows.filter(r => r.status !== RevisionStatus.Apply && r.status !== RevisionStatus.Converged).map(r => r.request));
      reset();
      try {
        await session.document.flush();
        setNotice(session.document.dirty ? t('NotSaved') : t('Applied', checked.edits.length));
      } catch { setNotice(t('NotSaved')); }
      setSnapshot(session.feedbackSnapshot());
    } catch (error) {
      reset();
      setNotice(error instanceof LinkedLayoutError ? i18nService.t('slidesReviewLayoutBlocked').replace('{n}', String(error.slide)) : t('Blocked'));
    } finally { setBusy(false); }
  };
  const close = () => { if (!busy) onClose(); };
  return (
    <Modal onClose={close} onEscape={close} className="w-[min(760px,94vw)] rounded-2xl border border-border bg-surface text-foreground shadow-2xl">
      <div role="dialog" aria-modal="true" aria-labelledby="slides-feedback-title" className="flex max-h-[90vh] flex-col">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id="slides-feedback-title" className="text-base font-semibold">{t('Title')}</h2>
          <button type="button" onClick={close} aria-label={i18nService.t('close')} className="rounded-md p-1 hover:bg-surface-raised"><XMarkIcon className="h-5 w-5" /></button>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          <p className="text-sm text-foreground/70">{t('Intro')}</p>
          {page && <fieldset disabled={busy} className="space-y-3 text-xs">
            <div className="grid gap-2 sm:grid-cols-[7rem_minmax(0,1fr)_10rem]">
              <label>{t('Location')}<select className={input} value={page.id} onChange={e => { clear(); setSlideId(Number(e.target.value)); setShapeId(''); }}>
                {snapshot?.pages.filter(p => !p.hidden).map(p => <option key={p.id} value={p.id}>{t('Page', p.slide)}</option>)}
              </select></label>
              <label className="min-w-0">{t('Objects')}<select className={input} value={shape?.id ?? notes} onChange={e => { clear(); setShapeId(e.target.value); }}>
                {shapes.map(s => <option key={s.id} value={s.id}>{objectLabel(s)}</option>)}
                {!page.notesLinked && <option value={notes}>{t('Field_notes')}</option>}
              </select></label>
              <label>{t('Field')}<select className={input} value={field ?? ''} onChange={e => { clear(); setPreferred(e.target.value as F); }}>
                {fields.map(f => <option key={f} value={f}>{t('Field_' + f)}</option>)}
              </select></label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={protectedPage} onChange={() => {
                reset(); setLocked(protectedPage ? locked.filter(id => id !== page.id) : [...locked, page.id]);
              }} />{t('Lock')}</label>
              <span className="text-foreground/60">{t(protectedPage ? 'Protected' : shape?.linked ? 'Linked' : isDimension(field) ? 'Points' : 'Native')}</span>
            </div>
            {field === F.Cell && <div className="flex gap-2">
              <label>{t('Row')}<select className={input} value={row} onChange={e => setRow(Number(e.target.value))}>
                {shape?.table?.map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select></label>
              <label>{t('Column')}<select className={input} value={column} onChange={e => setColumn(Number(e.target.value))}>
                {shape?.table?.[0].map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select></label>
            </div>}
            {field && <>
              <p className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-surface-raised px-3 py-2">{t('Current')} · {current}</p>
              {field === F.Range && <label className="block">{t('Find')}<input className={input} value={find} onChange={e => setFind(e.target.value)} /></label>}
              <div className="flex items-end gap-3">
                <label className="flex-1">{t('New')}
                  {field === F.Color ? <input type="color" className={input + ' h-10'} value={value || String(current)} onChange={e => setValue(e.target.value)} />
                    : isDimension(field) ? <input className={input} type="number" step="0.5" placeholder={String(current)} value={value} onChange={e => setValue(e.target.value)} />
                      : <textarea rows={2} className={input} value={value} onChange={e => setValue(e.target.value)} />}
                </label>
                <button type="button" className={button} onClick={add} disabled={protectedPage || !value.trim() || requests.length >= 100}>{t('Add')}</button>
              </div>
            </>}
          </fieldset>}
          <div className="border-t border-border pt-3">
            <h3 className="mb-1 text-sm font-semibold">{t('Count', requests.length)}</h3>
            {!requests.length && <p className="text-xs text-foreground/60">{t('Empty')}</p>}
            <ol className="divide-y divide-border">
              {requests.map((r, index) => {
                const item = review?.rows[index];
                return <li key={r.id} className="space-y-1 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span>{t('Page', item?.slide ?? r.originalPage)} {r.shape && '#' + r.shape} · {t('Field_' + r.field)} {r.row && r.row + ' × ' + r.column}</span>
                    {item && <strong className={item.status === RevisionStatus.Conflict ? 'text-red-600' : 'text-primary'}>{t('Status_' + item.status)}</strong>}
                    <button type="button" disabled={busy} className="ml-auto text-foreground/70 hover:underline" onClick={() => {
                      reset(); setRequests(requests.filter(item => item !== r));
                    }}>{t('Remove')}</button>
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_1.25rem_minmax(0,1fr)] gap-2 break-words leading-5">
                    <div>{r.find ?? r.base}</div><ArrowRightIcon className="h-4 w-4" /><div>{r.incoming}</div>
                  </div>
                  {item?.status === RevisionStatus.Conflict && <p className="break-words text-amber-700 dark:text-amber-400">{t('Current')} · {item.current ?? t('Missing')}</p>}
                </li>;
              })}
            </ol>
            {!!review?.conflicts && <div className="mt-2 space-y-2 text-sm">
              <p>{t('Conflict', review.conflicts)}</p>
              <label className="flex items-center gap-2"><input type="checkbox" disabled={busy} checked={partial} onChange={() => compare(!partial)} />{t('Partial')}</label>
            </div>}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          <p role="status" className="mr-auto max-w-sm text-xs leading-relaxed">{notice}</p>
          <button type="button" className={button} onClick={close} disabled={busy}>{t('Back')}</button>
          <button type="button" className={button} onClick={() => compare(false)} disabled={busy || !requests.length}>{t('Preview')}</button>
          {review && <button type="button" className={action} disabled={!review.edits.length || busy || !session.editable} onClick={apply}>{t('Apply', review.edits.length)}</button>}
        </div>
      </div>
    </Modal>
  );
}
