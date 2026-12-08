import { useEffect, useState } from 'react';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { FollowUpPhase, type FollowUpSubmission } from '../../store/slices/followUpSlice';

export function FollowUpDelivery({ item, onRetry, onEdit }: {
  item: FollowUpSubmission;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const [showSending, setShowSending] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShowSending(true), 180);
    return () => window.clearTimeout(timer);
  }, []);
  const { phase, sessionId, submissionId } = item;
  useEffect(() => {
    if (phase !== FollowUpPhase.Checking && phase !== FollowUpPhase.Sending) return;
    let stopped = false;
    let timeout: number;
    const check = async (delay: number) => {
      await coworkService.checkFollowUpReceipt(sessionId, submissionId);
      if (!stopped && delay < 8000) timeout = window.setTimeout(() => void check(delay * 2), delay * 2);
    };
    const initialDelay = phase === FollowUpPhase.Checking ? 1000 : 2000;
    timeout = window.setTimeout(() => void check(initialDelay), initialDelay);
    return () => { stopped = true; window.clearTimeout(timeout); };
  }, [phase, sessionId, submissionId]);
  const failed = item.phase === FollowUpPhase.Failed;
  const label = failed ? 'coworkDeliveryUnsent' : item.phase === FollowUpPhase.Cancelled ? 'coworkDeliveryCancelled'
    : item.phase === FollowUpPhase.Checking ? 'coworkDeliveryChecking' : 'coworkDeliverySending';
  if (item.phase === FollowUpPhase.Accepted || (phase === FollowUpPhase.Preparing || phase === FollowUpPhase.Sending) && !showSending) return null;
  return <div className="mt-1 flex items-center justify-end gap-2 text-xs text-secondary">
    <span role="status">{i18nService.t(label)}</span>
    {phase === FollowUpPhase.Checking && <button type="button" className="underline underline-offset-2"
      onClick={() => void coworkService.checkFollowUpReceipt(sessionId, submissionId)}>{i18nService.t('refresh')}</button>}
    {failed && onRetry && <button type="button" className="underline underline-offset-2" onClick={onRetry}>{i18nService.t('coworkDeliveryResend')}</button>}
    {failed && onEdit && <button type="button" className="underline underline-offset-2" onClick={onEdit}>{i18nService.t('coworkReEdit')}</button>}
  </div>;
}
