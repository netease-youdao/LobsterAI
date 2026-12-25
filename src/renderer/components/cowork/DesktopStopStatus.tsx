import React, { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import {
  type DesktopCommand, DesktopStopAction, type DesktopStopSnapshot, DesktopStopStage, DesktopStopTiming,
} from '../../../shared/cowork/desktopStop';
import { CoworkStopPhase } from '../../../shared/cowork/steer';
import { accountBoundRequest } from '../../services/accountBoundRequest';
import { coworkService } from '../../services/cowork';
import { displayedStopTarget } from '../../services/desktopStop';
import { i18nService } from '../../services/i18n';
import { type RootState, store } from '../../store';
import { endStopRequest } from '../../store/slices/coworkSlice';
import type { CoworkSession } from '../../types/cowork';

const actionClass = 'text-primary hover:underline focus-visible:underline';

export function DesktopStopStatus({ session, input, hasQueue, sendingQueuedInput }: {
  session: CoworkSession;
  input: React.RefObject<HTMLTextAreaElement | null>;
  hasQueue: boolean;
  sendingQueuedInput?: boolean;
}) {
  const sessionId = session.id;
  const { runId, userMessageId } = displayedStopTarget(session);
  const running = session.status === CoworkSessionStatusValue.Running;
  const request = useSelector((state: RootState) => state.cowork.stopRequests[sessionId]);
  const requestId = request?.id;
  const [snapshot, setSnapshot] = useState<DesktopStopSnapshot>({});
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unresponsive, setUnresponsive] = useState(false);
  const [commandUnknown, setCommandUnknown] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const previous = useRef(requestId);
  const hasCommand = !!snapshot.commands?.length;
  useEffect(() => {
    if (previous.current && !requestId && !running && document.hasFocus()
      && (document.activeElement === document.body || document.activeElement?.closest('[data-desktop-stop]'))) {
      input.current?.focus();
    }
    previous.current = requestId;
  }, [input, requestId, running]);

  useEffect(() => {
    setExpanded(false);
    setSnapshot({});
    setCommandUnknown(false);
    setRestartFailed(false);
    setUnresponsive(false);
  }, [runId, userMessageId]);

  useEffect(() => {
    if (requestId && request?.runId && runId && request.runId !== runId) {
      store.dispatch(endStopRequest({ sessionId, id: requestId }));
      return;
    }
    if ((!runId && !userMessageId) || !window.electron?.cowork.desktopStopControl || busy) return;
    let disposed = false;
    let timer: number | undefined;
    let watchdog: number | undefined;
    let waiting = false;
    const inspect = async (action: DesktopStopAction) => {
      if (disposed || waiting || (document.hidden && !requestId)) return;
      waiting = true;
      clearTimeout(timer);
      if (requestId) watchdog = window.setTimeout(() => setUnresponsive(true), DesktopStopTiming.Delivery);
      try {
        const next = await accountBoundRequest(() => window.electron.cowork.desktopStopControl({
          action, sessionId, runId, userMessageId,
        }));
        if (disposed || next.runId && runId && next.runId !== runId) return;
        setUnresponsive(false);
        setCommandUnknown(hasCommand && !next.commands);
        setSnapshot(previous => !next.commands && previous.runId === next.runId && previous.commands?.length
          ? { ...next, commands: previous.commands } : next);
        if (next.pending && !requestId) coworkService.restoreStop(sessionId, runId);
      } catch {
        if (!disposed && requestId) setUnresponsive(true);
      } finally {
        waiting = false;
        clearTimeout(watchdog);
        if (!disposed && (running || requestId || hasCommand)) {
          timer = window.setTimeout(() => void inspect(DesktopStopAction.Inspect), requestId ? 1500 : hasCommand ? 3000 : 30000);
        }
      }
    };
    const wake = () => { if (!document.hidden) void inspect(DesktopStopAction.Resume); };
    if (requestId) timer = window.setTimeout(() => void inspect(DesktopStopAction.Inspect), DesktopStopTiming.Delivery);
    else wake();
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [busy, hasCommand, requestId, request?.runId, runId, running, sessionId, userMessageId]);

  const control = async (action: DesktopStopAction, command?: DesktopCommand) => {
    if (busy) return;
    setBusy(true);
    if (action === DesktopStopAction.Restart) setRestartFailed(false);
    try {
      const next = await accountBoundRequest(() => window.electron.cowork.desktopStopControl({
        action, sessionId, runId, userMessageId, command: command && { id: command.id, startedAt: command.startedAt },
      }));
      if (next.runId === runId && (!command || next.commands)) {
        setSnapshot(next);
        if (next.stage === DesktopStopStage.RestartFailed) setRestartFailed(true);
      }
      if (command && !next.commands) setCommandUnknown(true);
    } catch {
      setUnresponsive(true);
    } finally {
      setBusy(false);
    }
  };

  const stage = snapshot.runId === runId ? snapshot.stage : undefined;
  const stopped = !running && stage === DesktopStopStage.Stopped;
  const interrupted = !running && stage === DesktopStopStage.Interrupted;
  if (!request && !stopped && !interrupted) return null;
  const uncertain = request?.phase === CoworkStopPhase.Unconfirmed;
  const commands = snapshot.commands ?? [];
  const details = uncertain || interrupted || hasCommand;
  const label = interrupted ? 'coworkStopInterrupted' : stopped ? 'coworkStopConfirmed'
    : request?.failed ? 'coworkStopFailed' : stage === DesktopStopStage.Restarting ? 'coworkStopRestarting'
      : uncertain ? 'coworkStopAwaitingConfirmation' : snapshot.foreground ? 'coworkStopDraining' : 'coworkStopRequested';
  const detail = interrupted ? 'coworkStopUnknownResult' : unresponsive ? 'coworkStopUnresponsive'
    : restartFailed ? 'coworkStopRestartFailed'
      : stage === DesktopStopStage.Disconnected ? 'coworkStopDisconnected'
        : stage === DesktopStopStage.Draining ? snapshot.foreground ? 'coworkStopDraining' : 'coworkStopProvider'
          : stage === DesktopStopStage.Cancelling ? 'coworkStopCancelling' : 'coworkStopChecking';
  return (
    <div data-desktop-stop className="px-4 py-1.5 text-sm text-secondary">
      <div role="status" className="flex flex-wrap items-center gap-x-2">
        <span className={uncertain || interrupted ? 'text-warning' : undefined}>{i18nService.t(label)}</span>
        {hasCommand && <span>· {commandUnknown ? i18nService.t('coworkStopCommandUnknown')
          : i18nService.t('coworkStopBackground').replace('{count}', String(commands.length))}</span>}
        {request?.failed ? (
          <button type="button" className={actionClass} onClick={() => void coworkService.stopSession(sessionId)}>
            {i18nService.t('coworkStopRetry')}
          </button>
        ) : details && (
          <button type="button" className={actionClass} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
            {i18nService.t(uncertain ? 'coworkStopDetails' : 'coworkStopExpand')} {expanded ? '⌃' : '›'}
          </button>
        )}
        {hasQueue && <span className="text-xs text-muted">{i18nService.t(sendingQueuedInput && request?.phase === CoworkStopPhase.Requesting
          ? 'coworkSteerAfterStop' : 'coworkStopQueueHeld')}</span>}
      </div>
      {expanded && details && (
        <div className="mt-2 space-y-2 text-xs">
          {(uncertain || interrupted) && <p>{i18nService.t(detail)}</p>}
          {snapshot.canRestart && !unresponsive && (
            <button type="button" className={`inline-flex items-center gap-1.5 ${actionClass}`} disabled={busy}
              aria-busy={busy} onClick={() => void control(DesktopStopAction.Restart)}>
              {busy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
              {i18nService.t('coworkStopRestart')}
            </button>
          )}
          {commands.map(command => (
            <div key={command.id} className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all select-text">{command.label}</code>
              <button type="button" className={actionClass} disabled={commandUnknown || command.stopping || busy}
                onClick={() => void control(DesktopStopAction.EndCommand, command)}>
                {i18nService.t(command.stopping ? 'coworkStopRequested' : 'coworkStopEndCommand')}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
