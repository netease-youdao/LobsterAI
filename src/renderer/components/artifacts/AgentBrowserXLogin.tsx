import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import {
  XInput,
  XLoginAction,
  XLoginPhase,
  type XLoginRequest,
  type XLoginState,
} from '@shared/browserWebAccess/xLogin';
import { useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { xLoginService } from '@/services/xLogin';

const helpKeys = {
  [XLoginPhase.Available]: 'xLoginHelp',
  [XLoginPhase.Requested]: 'xLoginRequested',
  [XLoginPhase.Waiting]: 'xLoginWaiting',
  [XLoginPhase.Connecting]: 'xLoginConnecting',
  [XLoginPhase.Connected]: 'xLoginConnected',
  [XLoginPhase.ChromeMissing]: 'xLoginChromeMissing',
  [XLoginPhase.Failed]: 'xLoginFailed',
} as const;

export function AgentBrowserXLogin({ pageId, phase }: XLoginState) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const waiting = phase === XLoginPhase.Waiting;
  const connected = phase === XLoginPhase.Connected;
  const act = async (action: XLoginRequest['action']) => {
    setPending(true);
    setFailed(false);
    try {
      if (!await xLoginService.act({ pageId, action })) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs">
      <span role="status" className="min-w-[150px] flex-1 text-secondary">
        {i18nService.t(failed ? 'agentBrowserActionFailed' : helpKeys[phase])}
      </span>
      {!connected && phase !== XLoginPhase.Connecting && (
        <button type="button"
          className="inline-flex items-center gap-1 rounded-md bg-action px-2.5 py-1.5 font-medium text-action-foreground hover:bg-action-hover disabled:opacity-50"
          disabled={pending} onClick={() => void act(waiting ? XLoginAction.Continue : XLoginAction.Open)}>
          {!waiting && <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />}
          {i18nService.t(waiting ? 'xLoginContinue' : 'xLoginOpen')}
        </button>
      )}
      {phase !== XLoginPhase.Available && (
        <button type="button" className="rounded-md px-2 py-1.5 text-secondary hover:bg-surface-raised"
          onClick={() => void act(XLoginAction.Cancel)}>
          {i18nService.t(connected ? 'xLoginDisconnect' : 'cancel')}
        </button>
      )}
    </div>
  );
}

export function ConnectedXPage({ pageId }: { pageId: number }) {
  const [loaded, setLoaded] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);

  useLayoutEffect(() => {
    const element = image.current;
    if (!element) return;
    const unsubscribe = xLoginService.subscribe(frame => {
      if (frame.pageId === pageId) element.src = `data:image/jpeg;base64,${frame.jpeg}`;
    });
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height) xLoginService.send({ pageId, kind: XInput.Viewport, width, height });
    });
    observer.observe(element);
    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, [pageId]);

  const sendText = (element: HTMLTextAreaElement) => {
    if (element.value) xLoginService.send({ pageId, kind: XInput.Text, text: element.value });
    element.value = '';
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      {!loaded && (
        <span role="status" className="absolute inset-0 flex items-center justify-center text-xs text-secondary">
          {i18nService.t('xLoginConnecting')}
        </span>
      )}
      <img ref={image} draggable={false} alt={i18nService.t('xLoginConnected')}
        onLoad={() => setLoaded(true)}
        className={`h-full w-full select-none ${loaded ? '' : 'invisible'}`}
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          keyboard.current?.focus({ preventScroll: true });
          xLoginService.send({
            pageId, kind: XInput.Click,
            x: (event.clientX - bounds.left) / bounds.width,
            y: (event.clientY - bounds.top) / bounds.height,
          });
        }}
        onWheel={event => xLoginService.send({
          pageId, kind: XInput.Scroll, dx: event.deltaX, dy: event.deltaY,
        })}
      />
      <textarea ref={keyboard} className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
        autoComplete="off" spellCheck={false} aria-label={i18nService.t('xLoginKeyboard')}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={event => { composing.current = false; sendText(event.currentTarget); }}
        onChange={event => { if (!composing.current) sendText(event.currentTarget); }}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.key.length === 1
            || event.metaKey || event.ctrlKey || event.altKey || event.key === 'Tab') return;
          event.preventDefault();
          xLoginService.send({ pageId, kind: XInput.Key, key: event.key });
        }}
      />
    </div>
  );
}
