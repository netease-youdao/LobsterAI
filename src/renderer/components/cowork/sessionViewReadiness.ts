import { SessionViewReadyState } from '../../../shared/dshEngine/sessionExtensions';
import { WorkbenchIpc } from '../../../shared/dshEngine/workbench';

const POLL_INTERVAL_MS = 120;
const SLOW_AFTER_MS = 4500;
const RECOVERY_INTERVAL_MS = 750;
const EmbedSignal = { Ready: 'true', Missing: 'missing' } as const;

export interface SessionViewCheck {
  target: string;
  status: SessionViewReadyState;
}

interface EmbedSnapshot {
  ready?: string;
  target?: string;
  missingTarget?: string;
  progress?: {
    catalogsReady: boolean;
    registered: boolean;
    mounted: boolean;
    settingsReady: boolean;
    openAttempts: number;
  };
}

interface ReadySource {
  node: EventTarget & { isConnected: boolean; getURL?: () => string };
  initialUrl: string;
}

// A hash assignment completes before the guest's hashchange handler runs.
// Never consume the previous document state on the write, even on a fast A → B → A switch.
export function watchSessionView(
  target: string,
  hash: string,
  execute: (script: string) => Promise<unknown>,
  onChange: (result: SessionViewCheck) => void,
  onDiagnostic?: (message: string) => void,
  source?: ReadySource,
): () => void {
  const script = `(() => {
    const hash = ${JSON.stringify(`#${hash}`)};
    if (window.location.hash !== hash) {
      window.location.hash = hash;
      return null;
    }
    const data = document.documentElement.dataset;
    return { ready: data.lobsterEmbedReady, target: data.lobsterEmbedTarget,
      missingTarget: data.lobsterEmbedMissingTarget, progress: document.documentElement.lobsterEmbedProgress };
  })()`;
  const startedAt = performance.now();
  let changedHash = false;
  let reportedDelay = false;
  let progress: EmbedSnapshot['progress'];
  let opens = 0;
  let cancelled = false;
  let slow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status: SessionViewReadyState | undefined;
  const publish = (next: SessionViewReadyState) => {
    if (next === status) return;
    status = next;
    onChange({ target, status });
    if (next === SessionViewReadyState.Loading || (next === SessionViewReadyState.Ready && !reportedDelay)) return;
    reportedDelay = true;
    // Never include the URL, raw guest values, session id or conversation text.
    const details = progress
      ? `catalogsReady=${!!progress.catalogsReady} registered=${!!progress.registered} mounted=${!!progress.mounted} settingsReady=${!!progress.settingsReady} opens=${opens}`
      : 'progress=unknown';
    onDiagnostic?.(`status=${next} elapsedMs=${Math.round(performance.now() - startedAt)} changedHash=${changedHash} ${details}`);
  };
  // A stalled executeJavaScript request must not hide the user's retry controls.
  const slowTimer = setTimeout(() => {
    slow = true;
    if (status !== SessionViewReadyState.Missing) publish(SessionViewReadyState.Slow);
  }, SLOW_AFTER_MS);

  const stop = () => {
    cancelled = true;
    clearTimeout(timer);
    clearTimeout(slowTimer);
    source?.node.removeEventListener('ipc-message', onReady);
  };
  const confirm = () => {
    stop();
    publish(SessionViewReadyState.Ready);
  };
  // The sandboxed preload can confirm the target while executeJavaScript is
  // still waiting on subresources. A detached guest or old navigation cannot.
  const onReady = (event: Event) => {
    if (cancelled || !source || event.currentTarget !== source.node || !source.node.isConnected) return;
    const { channel, args } = event as Event & { channel?: string; args?: unknown[] };
    if (channel !== WorkbenchIpc.EmbeddedReady || args?.[0] !== target) return;
    try {
      const url = source.node.getURL?.();
      if (!url) return;
      const current = new URL(url);
      if (current.origin !== 'null' && current.origin === new URL(source.initialUrl).origin
        && current.hash === `#${hash}`) confirm();
    } catch {
      // Navigation or teardown can make getURL unavailable. Keep the poll fallback.
    }
  };

  const check = async () => {
    let state: EmbedSnapshot | null = {};
    try {
      state = await execute(script) as EmbedSnapshot | null;
    } catch {
      // Guest navigation can briefly reject both hash writes and reads.
    }
    if (cancelled) return;
    if (state === null) {
      changedHash = true;
      // Preserve an already visible target across theme or language changes.
      timer = setTimeout(check, 40);
      return;
    }
    if (state?.progress) {
      progress = state.progress;
      if (Number.isSafeInteger(progress.openAttempts)) opens = Math.max(opens, progress.openAttempts);
    }
    if (state?.ready === EmbedSignal.Ready && state.target === target) {
      confirm();
      return;
    }
    const missing = state?.ready === EmbedSignal.Missing && state.missingTarget === target;
    publish(missing ? SessionViewReadyState.Missing
      : slow ? SessionViewReadyState.Slow : SessionViewReadyState.Loading);
    timer = setTimeout(check, slow || missing ? RECOVERY_INTERVAL_MS : POLL_INTERVAL_MS);
  };
  source?.node.addEventListener('ipc-message', onReady);
  void check();
  return stop;
}
