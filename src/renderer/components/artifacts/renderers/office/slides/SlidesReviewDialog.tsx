import { ArrowRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { SlidesEditType } from '@shared/office/slides/slidesAgent';
import { PptPath, pptPathEnabled } from '@shared/pptCreation/authoring';
import { validMetricNumber } from '@shared/pptCreation/metrics';
import { useCallback, useEffect, useState } from 'react';

import Modal from '@/components/common/Modal';
import { i18nService } from '@/services/i18n';
import { cellReference } from '@/services/office/sheet/sheetAddress';
import type { SlidesEditorSession } from '@/services/office/slides/slidesEditorSession';
import { LinkedLayoutError } from '@/services/office/slides/slidesMeasurement';
import type { MetricChange, MetricEdit } from '@/services/office/slides/slidesMetricBindings';
import { blocksLinkedUpdate, ReviewKind, ReviewStatus, type SlidesReview } from '@/services/office/slides/slidesReview';
import { metricSegments, presentFindings } from '@/services/office/slides/slidesReviewPresentation';

const t = (key: string, n?: number) => i18nService.t('slidesReview' + key).replace('{n}', String(n));
function locationOf(change: MetricEdit) {
  const { edit } = change;
  if (change.type === SlidesEditType.SetTableCell) {
    return t('Field_' + change.type) + ' ' + cellReference(Number(edit.row) - 1, Number(edit.column) - 1);
  }
  if (change.type === SlidesEditType.SetChartValue) return t('Point', Number(edit.series)).replace('{p}', String(edit.point));
  return t('Field_' + (change.field ?? change.type));
}

const button = 'rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-surface-raised disabled:opacity-40';
const input = 'min-w-0 rounded-lg border border-border bg-surface px-2 py-2 text-sm focus:border-primary';
const statusClass = {
  [ReviewStatus.Failed]: 'text-red-600 dark:text-red-400',
  [ReviewStatus.Unchecked]: 'text-amber-700 dark:text-amber-400',
  [ReviewStatus.Review]: 'text-amber-700 dark:text-amber-400',
  [ReviewStatus.Passed]: 'text-emerald-700 dark:text-emerald-400',
  [ReviewStatus.NotApplicable]: 'text-foreground/60',
};

interface Props {
  session: SlidesEditorSession;
  readOnly: boolean;
  onClose: () => void;
}

function Findings({ report, jump }: { report: SlidesReview; jump: (slide: number) => void }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" title={t('Coverage')}>
        {Object.values(ReviewKind).map(kind => {
          const scope = report.checks[kind];
          return (
            <div key={kind} className="rounded-xl border border-border p-2.5">
              <p className="text-xs text-foreground/70">{t('Check_' + kind)}</p>
              <div className={`mt-1 text-sm font-medium ${statusClass[scope.status]}`}>{t('Status_' + scope.status)}</div>
              {scope.total > 0 && <p className="text-xs tabular-nums text-foreground/60">{scope.checked} / {scope.total}</p>}
            </div>
          );
        })}
      </div>
      {report.issueCount > 0 && (
        <div className="mt-4">
          <h3 className="mb-1 text-sm font-medium">{t('Count', report.issueCount)}</h3>
          <ul className="max-h-44 divide-y divide-border overflow-y-auto">
            {presentFindings(report.issues).map((item, index) => (
              <li key={index} className="flex items-start gap-2 py-2 text-sm">
                <span className={`shrink-0 text-xs leading-5 ${statusClass[item.status]}`}>{t('Status_' + item.status)}</span>
                <span className="flex-1">{item.column && t('Column', item.column)} {t('Issue_' + item.code)}</span>
                {item.slide && (
                  <button type="button" title={[t('Jump'), ...item.shapes].join(' · ')} className="max-w-[42%] shrink-0 break-all text-right text-primary hover:underline" onClick={() => jump(item.slide!)}>
                    {t('Page', item.slide)}{item.shapes.slice(0, 4).map(id => ' · #' + id).join('')}{item.shapes.length > 4 ? ' …' : ''}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function SlidesReviewDialog({ session, readOnly, onClose }: Props) {
  const [report, setReport] = useState<SlidesReview>();
  const [revision, setRevision] = useState(-1);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [preview, setPreview] = useState<{ update: MetricChange; changes: MetricEdit[]; unsafe: boolean }>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(true);
  const refresh = useCallback((message = '') => {
    setPreview(undefined);
    try {
      const next = session.presentationReview();
      setRevision(session.document.currentRevision);
      setReport(next);
      setKey(previous => next.metrics?.inputs.some(item => item.key === previous) ? previous : next.metrics?.inputs[0]?.key ?? '');
      setValue('');
      setNotice(message);
    } catch {
      setReport(undefined);
      setNotice(t('Failed'));
    } finally { setBusy(false); }
  }, [session]);
  useEffect(() => {
    const timer = requestAnimationFrame(() => refresh());
    return () => cancelAnimationFrame(timer);
  }, [refresh]);

  const options = report?.metrics?.inputs ?? [];
  const current = options.find(item => item.key === key);
  const canUpdate = pptPathEnabled[PptPath.Revision] && !readOnly && session.editable && Boolean(current);
  const blocked = report && blocksLinkedUpdate(report);
  const reset = () => { setPreview(undefined); setNotice(''); };

  const prepare = () => {
    const number = Number(value);
    reset();
    if (!current || !value.trim() || !validMetricNumber(number) || current.value === number) {
      setNotice(t('Same'));
      return;
    }
    try {
      const update = { key, value: number, expectedValue: current.value };
      const candidate = session.presentationReview(update).metrics;
      if (!candidate?.changes.length || session.document.currentRevision !== revision) setNotice(t('Changed'));
      else {
        const risk = candidate.risks?.[0];
        if (risk) setNotice(t('Page', risk.slide) + ' · ' + t('Issue_fixedDecision'));
        setPreview({ update, changes: candidate.changes, unsafe: Boolean(risk) });
      }
    } catch { setNotice(t('Changed')); }
  };

  const apply = async () => {
    if (!canUpdate || busy || !preview || preview.unsafe || blocked) return;
    const { update } = preview;
    setBusy(true);
    try {
      session.applyAgentEdits([{
        type: SlidesEditType.SetMetric, metricKey: update.key, expectedValue: update.expectedValue, value: update.value,
      }], revision, [], true);
    } catch (error) {
      reset();
      setNotice(error instanceof LinkedLayoutError ? t('LayoutBlocked', error.slide) : t('Changed'));
      setBusy(false);
      return;
    }
    try {
      await session.document.flush();
      refresh(session.document.dirty ? t('NotSaved') : t('Applied', preview.changes.length));
    } catch { refresh(t('NotSaved')); }
  };

  return (
    <Modal onClose={onClose} onEscape={onClose} className="w-[min(740px,94vw)] rounded-2xl border border-border bg-surface text-foreground shadow-2xl">
      <div role="dialog" aria-modal="true" aria-labelledby="slide-review-title" className="flex max-h-[88vh] flex-col">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id="slide-review-title" className="text-base font-semibold">{t('Title')}</h2>
          <button type="button" className="rounded-md p-1 hover:bg-surface-raised" aria-label={i18nService.t('close')} onClick={onClose}>
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto p-5">
          <p className="mb-3 text-sm leading-relaxed text-foreground/70">{t('Intro')}</p>
          {report && <Findings report={report} jump={n => { onClose(); session.selectSlide(n - 1); }} />}
          {canUpdate && (
            <section className="mt-5 border-t border-border pt-4">
              <h3 className="font-semibold">{t('Update')}</h3>
              <p className="my-2 text-xs text-foreground/70">{t(blocked ? 'Blocked' : 'Hint')}</p>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex min-w-0 flex-[2] flex-col gap-1 text-xs">{t('Input')}
                  <select className={input} disabled={busy || blocked} value={key} onChange={e => { reset(); setKey(e.target.value); setValue(''); }}>
                    {options.map(item => <option key={item.key} value={item.key}>{item.label} · {item.value} {item.unit}</option>)}
                  </select>
                </label>
                <label className="flex min-w-24 flex-1 flex-col gap-1 text-xs">{t('Value')}{current?.unit && ' (' + current.unit + ')'}
                  <input type="number" className={input} disabled={busy || blocked} value={value} step="any"
                    onChange={e => { reset(); setValue(e.target.value); }} />
                </label>
                <button type="button" disabled={busy || blocked} className={button} onClick={prepare}>{t('Preview')}</button>
              </div>
              {preview && (
                <div className="mt-4">
                  <p className="mb-1 text-xs font-medium">{t('Affected', new Set(preview.changes.map(c => c.slide)).size)}</p>
                  <ol className="divide-y divide-border">
                    {preview.changes.map((change, index) => {
                      const parts = metricSegments(change);
                      return (
                        <li key={index} className="grid grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)] items-center gap-2 py-2 text-xs leading-relaxed sm:grid-cols-[7.5rem_minmax(0,1fr)_1rem_minmax(0,1fr)]">
                          <span className="col-span-3 text-foreground/70 sm:col-span-1">{t('Page', change.slide)} · {locationOf(change)}</span>
                          <span className="whitespace-pre-wrap break-words text-foreground/70">
                            {parts.map((part, i) => part.changed ? <del key={i}>{part.before}</del> : part.before)}
                          </span>
                          <ArrowRightIcon className="h-4 w-4 text-foreground/50" />
                          <span className="whitespace-pre-wrap break-words">
                            {parts.map((part, i) => part.changed ? <strong key={i} className="font-semibold text-primary">{part.after}</strong> : part.after)}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}
            </section>
          )}
          <div role="status" className="mt-2 text-sm">{busy ? t('Busy') : notice}</div>
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <button type="button" className={button} disabled={busy} onClick={() => refresh()}>{t('Run')}</button>
          {preview && <button type="button" disabled={busy || !canUpdate || preview.unsafe || blocked} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-40" onClick={() => void apply()}>{t('Apply', preview.changes.length)}</button>}
        </div>
      </div>
    </Modal>
  );
}
