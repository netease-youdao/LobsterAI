import '@xterm/xterm/css/xterm.css';

import { InformationCircleIcon } from '@heroicons/react/24/outline';
import {
  TerminalError, TerminalFrameType as Frame, TerminalInputType as Input, TerminalState, type TerminalTab,
} from '@shared/terminal/constants';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useLayoutEffect, useRef, useState } from 'react';

import { copyTextToClipboard } from '@/services/clipboard';
import { i18nService } from '@/services/i18n';
import { terminalService } from '@/services/terminal';

const t = (key: string) => i18nService.t(key);

interface Props {
  id: string;
  sessionId: string;
  scroll: Map<string, number>;
  onUpdate: (info: TerminalTab) => void;
  onCreate: () => void;
}

interface ScreenState {
  info?: TerminalTab;
  writable?: boolean;
  error?: TerminalError;
}

function colors(node: HTMLElement) {
  const style = getComputedStyle(node);
  return {
    background: style.backgroundColor, foreground: style.color, cursor: style.color,
    cursorAccent: style.backgroundColor, selectionBackground: '#719afe66',
  };
}

// A composition-aware keyboard may insert text after xterm's textarea diff.
// Forward only commits xterm didn't already send for that keystroke.
function watchIme(terminal: Terminal, node: HTMLElement) {
  let key: { delivered: string[] } | undefined;
  let disposed = false;
  const down = (event: KeyboardEvent) => {
    key = event.keyCode === 229 ? { delivered: [] } : undefined;
  };
  const up = () => { key = undefined; };
  const data = terminal.onData(text => key?.delivered.push(text));
  const commit = (event: Event) => {
    if (!(event instanceof InputEvent)) return;
    const mark = key;
    const text = event.data;
    if (!mark || !text || event.isComposing || event.inputType !== 'insertText') return;
    window.setTimeout(() => {
      if (!disposed && !mark.delivered.some(part => part.includes(text))) terminal.input(text, true);
    }, 0);
  };
  node.addEventListener('keydown', down, true);
  node.addEventListener('keyup', up, true);
  node.addEventListener('input', commit, true);
  return () => {
    disposed = true;
    data.dispose();
    node.removeEventListener('keydown', down, true);
    node.removeEventListener('keyup', up, true);
    node.removeEventListener('input', commit, true);
  };
}

export default function TerminalScreen({ sessionId, id, onUpdate, scroll, onCreate }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ScreenState>({});

  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;
    setState({});
    let disposed = false;
    let writable = false;
    let initialized = false;
    const term = new Terminal({
      cursorBlink: true, fontFamily: 'Menlo, Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 13, lineHeight: 1.15, scrollback: 1000, minimumContrastRatio: 4.5,
      theme: colors(node), disableStdin: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    term.textarea?.setAttribute('aria-label', t('terminalLabel'));
    const theme = new MutationObserver(() => { term.options.theme = colors(node); });
    theme.observe(document.documentElement, { attributeFilter: ['class', 'style', 'data-theme'] });
    const removeIme = watchIme(term, node);
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return true;
      if (event.code === 'KeyC' && term.hasSelection()) {
        event.preventDefault();
        void copyTextToClipboard(term.getSelection());
        return false;
      }
      if (event.code === 'KeyV') {
        event.preventDefault();
        void navigator.clipboard.readText().then(text => {
          if (!disposed && writable) term.paste(text);
        }).catch(() => undefined);
        return false;
      }
      return true;
    });

    const measure = () => {
      if (!initialized || !node.clientWidth || !node.clientHeight) return;
      const size = fit.proposeDimensions();
      if (!size) return;
      const cols = Math.min(500, size.cols);
      const rows = Math.min(200, size.rows);
      if (cols === term.cols && rows === term.rows) return;
      term.resize(cols, rows);
      if (writable) connection.input({ type: Input.Resize, cols, rows });
    };
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    const connection = terminalService.attach(sessionId, id, frame => {
      if (disposed) return;
      if (frame.type === Frame.Output) {
        term.write(frame.data, () => connection.rendered(frame.sequence));
        return;
      }
      if (frame.type === Frame.Disconnected) {
        writable = false;
        term.options.disableStdin = true;
        setState({ error: frame.error });
        return;
      }
      writable = frame.writable;
      term.options.disableStdin = !writable;
      onUpdate(frame.info);
      setState({ info: frame.info, writable });
      if (frame.type === Frame.Snapshot) {
        term.resize(frame.cols, frame.rows);
        term.write(frame.screen, () => {
          if (disposed) return;
          initialized = true;
          measure();
          const line = scroll.get(id);
          if (line !== undefined) term.scrollToLine(line);
          if (writable) term.focus();
        });
      }
    });
    term.onData(data => {
      if (writable) connection.input({ type: Input.Write, data });
    });

    return () => {
      disposed = true;
      if (initialized) {
        const { viewportY, baseY } = term.buffer.active;
        if (viewportY < baseY) scroll.set(id, viewportY);
        else scroll.delete(id);
      }
      connection.detach();
      removeIme();
      theme.disconnect();
      resize.disconnect();
      term.dispose();
    };
  }, [sessionId, id, onUpdate, scroll, attempt]);

  const exited = state.info?.state === TerminalState.Exited;
  const failed = state.info?.state === TerminalState.Failed || state.error === TerminalError.Unavailable;
  const readonly = state.info?.state === TerminalState.Running && !state.writable;
  const reconnect = () => setAttempt(value => value + 1);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground" data-user-terminal>
      <div className="min-h-0 flex-1 overflow-hidden pb-1 pl-3 pr-1 pt-3" onKeyDown={event => event.stopPropagation()}>
        <div ref={container} className="h-full w-full bg-background text-foreground" />
      </div>
      <div role="status" className="flex min-h-7 items-center gap-2 border-t border-border/60 px-3 py-1 text-xs text-secondary">
        {exited || failed ? (
          <>
            <span className="min-w-0 flex-1">{exited ? t('terminalExited').replace('{code}', String(state.info?.exitCode ?? '–'))
              : t(state.error ? 'terminalUnavailable' : 'terminalFailed')}</span>
            <button type="button" className="text-primary hover:underline" onClick={() => onCreate()}>{t('terminalNew')}</button>
          </>
        ) : state.error || readonly ? (
          <>
            <span className="min-w-0 flex-1">{t(readonly ? 'terminalReadOnly' : 'terminalDisconnected')}</span>
            <button type="button" className="text-primary hover:underline" onClick={reconnect}>
              {t(readonly ? 'terminalTakeOver' : 'terminalReconnect')}
            </button>
          </>
        ) : state.info ? (
          <>
            <InformationCircleIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate" title={t('terminalPermissions')}>{t('terminalPermissions')}</span>
          </>
        ) : t('terminalConnecting')}
      </div>
    </div>
  );
}
