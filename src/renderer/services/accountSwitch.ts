import { DesktopStopTiming } from '@shared/cowork/desktopStop';
import type { AccountSwitchRequest, AccountSwitchSession } from '@shared/enterpriseAccount/types';

import { logEnterpriseAccountDiagnostic } from '../features/enterpriseAccount/diagnostics';
import { authService } from './auth';
import { coworkService } from './cowork';

export const SwitchStep = {
  Checking: 'checking',
  Confirm: 'confirm',
  Stopping: 'stopping',
  StopFailed: 'stopFailed',
  Switching: 'switching',
  Browser: 'browser',
  Unavailable: 'unavailable',
  Failed: 'failed',
  Done: 'done',
} as const;

export interface SwitchState {
  step: typeof SwitchStep[keyof typeof SwitchStep];
  sessions?: AccountSwitchSession[];
  stopped?: boolean;
}

async function stopConfirmedSessions(sessions: AccountSwitchSession[]): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const results = Promise.allSettled(sessions.map(({ sessionId, target }) =>
      coworkService.stopSessionForSwitch(sessionId, target)));
    return await Promise.race([
      results.then(values => values.every(result => result.status === 'fulfilled' && result.value)),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), DesktopStopTiming.Recovery); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runAccountSwitch(
  target: AccountSwitchRequest,
  confirmed: AccountSwitchSession[],
  current: () => boolean,
  update: (state: SwitchState) => void,
): Promise<void> {
  const api = window.electron.enterpriseAccount;
  let stopping = false;
  let stopped = false;
  const publish = (state: SwitchState) => {
    if (current()) update(state);
  };
  const approved = new Map(confirmed.map(({ sessionId, target }) => [sessionId, target]));
  const checkTasks = async () => {
    const sessions = await api.getSwitchSessions();
    if (!current()) return null;
    if (!sessions) {
      logEnterpriseAccountDiagnostic('warn', 'Switch blocked: cannot verify active tasks');
      publish({ step: SwitchStep.StopFailed });
      return null;
    }
    if (sessions.some(({ sessionId, target }) => {
      const previous = approved.get(sessionId);
      return !previous || previous.runId !== target.runId || previous.userMessageId !== target.userMessageId;
    })) {
      publish({ step: SwitchStep.Confirm, sessions });
      return null;
    }
    return sessions;
  };
  try {
    const active = await checkTasks();
    if (!active || !current()) return;
    logEnterpriseAccountDiagnostic('debug', `Switch requested (browser=${target.browser}, tasks=${active.length})`);
    publish({ step: SwitchStep.Switching });
    const ticket = target.browser ? null : await api.prepareSwitch(target.enterpriseId);
    if (!current()) return;
    if (!target.browser && !ticket?.success) {
      logEnterpriseAccountDiagnostic('warn', 'Switch authorization refused, keeping current session');
      publish({ step: ticket?.unavailable ? SwitchStep.Unavailable : SwitchStep.Failed });
      return;
    }

    // A task might finish or start while the user confirms or the server authorizes.
    const latest = target.browser ? active : await checkTasks();
    if (!latest || !current()) return;
    if (latest.length) {
      stopping = true;
      publish({ step: SwitchStep.Stopping });
      logEnterpriseAccountDiagnostic('debug', 'Stopping confirmed tasks: ' + latest.length);
      const complete = await stopConfirmedSessions(latest);
      if (!current()) return;
      const remaining = await checkTasks();
      if (!remaining || !current()) return;
      if (!complete || remaining.length) {
        logEnterpriseAccountDiagnostic('warn', 'Switch cancelled because task termination was not confirmed');
        publish({ step: SwitchStep.StopFailed, sessions: remaining });
        return;
      }
      stopping = false;
      stopped = true;
    }

    if (target.browser) {
      publish({ step: SwitchStep.Browser, stopped });
      await authService.login({ switchAccount: true });
      return;
    }
    publish({ step: SwitchStep.Switching });
    const success = ticket?.success && await authService.exchangeSwitchTicket(ticket.code, target.enterpriseId);
    logEnterpriseAccountDiagnostic(success ? 'debug' : 'warn', success ? 'Switch complete' : 'Switch exchange failed');
    publish({ step: success ? SwitchStep.Done : SwitchStep.Failed, stopped });
  } catch {
    logEnterpriseAccountDiagnostic('warn', 'Account switch could not finish');
    publish({ step: stopping ? SwitchStep.StopFailed : SwitchStep.Failed, stopped });
  }
}
