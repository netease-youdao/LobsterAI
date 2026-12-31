import { ArrowPathIcon, ExclamationTriangleIcon, GlobeAltIcon } from '@heroicons/react/24/outline';
import type { AccountSwitchSession } from '@shared/enterpriseAccount/types';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import Modal from '../../../components/common/Modal';
import { useBrowserLoginSession } from '../../../components/login/useBrowserLoginSession';
import { runAccountSwitch, type SwitchState, SwitchStep } from '../../../services/accountSwitch';
import { authService } from '../../../services/auth';
import { BrowserLoginStatus } from '../../../services/browserLoginSession';
import { i18nService } from '../../../services/i18n';
import { store } from '../../../store';
import { captureAccountContext } from '../../../store/accountSessionBoundary';
import type { SwitchChoice } from './AccountSwitchEntry';

export function AccountSwitchDialog({ target, onClose }: { target: SwitchChoice; onClose: () => void }) {
  const titleId = useId();
  const session = useBrowserLoginSession();
  const [state, setState] = useState<SwitchState>({ step: SwitchStep.Checking });
  const [confirmed, setConfirmed] = useState<AccountSwitchSession[]>([]);
  const { step, sessions = [] } = state;
  const web = step === SwitchStep.Browser;
  const verifying = session?.status === BrowserLoginStatus.Verifying;
  const waiting = web && session?.status === BrowserLoginStatus.Waiting;
  const opening = web && (!session || session.status === BrowserLoginStatus.Opening);
  const busy = step === SwitchStep.Checking || step === SwitchStep.Stopping ||
    step === SwitchStep.Switching || step === SwitchStep.Done || (web && verifying);
  // Block input immediately, but avoid flashing the full-window surface before a task confirmation.
  const backdrop = step === SwitchStep.Checking
    ? 'bg-surface motion-safe:animate-[fade-in_80ms_ease-out_120ms_backwards]'
    : busy ? 'bg-surface' : 'modal-backdrop';
  const t = i18nService.t.bind(i18nService);
  const progress = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (busy) progress.current?.focus();
  }, [busy]);

  useLayoutEffect(() => {
    let active = true;
    const sameAccount = captureAccountContext(() => store.getState().auth);
    void runAccountSwitch(target, confirmed, () => active && sameAccount(), setState);
    return () => { active = false; };
  }, [target, confirmed]);

  useEffect(() => () => {
    if (target.browser) authService.cancelPendingSwitchLogin();
  }, [target]);

  useEffect(() => {
    if (step === SwitchStep.Done) onClose();
  }, [step, onClose]);

  const cancel = () => {
    if (busy) return;
    onClose();
  };
  const confirm = step === SwitchStep.Confirm;
  const stopFailed = step === SwitchStep.StopFailed;
  const unavailable = step === SwitchStep.Unavailable;
  const interrupt = confirm || (stopFailed && sessions.length > 0);
  const title = confirm ? t('accountSwitchConfirm')
    : stopFailed ? t('accountSwitchStopFailed')
      : waiting || opening ? t('browserLoginWaitingTitle')
        : unavailable ? t('accountSwitchUnavailable') : t('accountSwitchFailed');
  const message = confirm
    ? t(target.browser ? 'accountSwitchConfirmBrowser' : 'accountSwitchConfirmMessage')
      .replace('{count}', String(sessions.length)).replace('{name}', () => target.name)
    : stopFailed ? t('accountSwitchStopUnconfirmed')
      : waiting || opening ? t('browserLoginWaitingHint')
        : unavailable ? t('accountSwitchUseBrowser')
          : state.stopped ? t('accountSwitchStopped') : t('accountSwitchRetained');
  const retry = () => {
    if (web) authService.cancelPendingSwitchLogin();
    setState({ step: SwitchStep.Checking });
    setConfirmed(interrupt ? [...sessions] : []);
  };

  return (
    <Modal
      onClose={cancel}
      onEscape={cancel}
      overlayClassName={`fixed inset-0 z-[9999] flex items-center justify-center px-4 ${backdrop}`}
      className={busy ? '' : 'modal-content w-full max-w-sm overflow-hidden rounded-2xl border border-border bg-surface shadow-modal'}
    >
      {busy ? (
        <div
          ref={progress} role="status" tabIndex={-1}
          onKeyDown={event => { if (event.key === 'Tab') event.preventDefault(); }}
          className="flex flex-col items-center gap-3 text-sm text-secondary outline-none"
        >
          <ArrowPathIcon className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden />
          {t(step === SwitchStep.Stopping ? 'accountSwitchStopping' : 'accountSwitchWorking')}
        </div>
      ) : (
        <div
          className="flex max-h-[calc(100vh-2rem)] flex-col"
          role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={titleId + '-body'}
          onKeyDown={event => {
            if (event.key !== 'Tab') return;
            const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (event.target === (event.shiftKey ? first : last)) {
              event.preventDefault();
              (event.shiftKey ? last : first)?.focus();
            }
          }}
        >
          <div className="flex min-h-0 items-start gap-3 overflow-y-auto px-5 py-4">
            <div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-raised text-warning">
              {web ? <GlobeAltIcon className="h-5 w-5 text-secondary" /> : <ExclamationTriangleIcon className="h-5 w-5" />}
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-semibold text-foreground">{title}</h2>
              <p id={titleId + '-body'} className="mt-1.5 break-words text-sm leading-5 text-secondary">{message}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">
            <button type="button" autoFocus onClick={cancel} className="rounded-lg px-4 py-2 text-sm font-medium text-secondary hover:bg-surface-raised">
              {t(confirm || waiting || opening ? 'cancel' : 'back')}
            </button>
            {!unavailable && (
              <button
                type="button"
                disabled={opening}
                onClick={retry}
                className={`${opening ? 'invisible' : ''} rounded-lg px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 ${
                  interrupt ? 'bg-destructive text-destructive-foreground' : 'bg-action text-action-foreground'
                }`}
              >
                {t(interrupt ? 'accountSwitchInterrupt' : waiting || opening ? 'firstRunReopenLogin' : 'retry')}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
