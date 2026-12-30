import { ArrowsPointingInIcon, ArrowsPointingOutIcon, ChevronDownIcon, ChevronUpIcon, CursorArrowRaysIcon } from '@heroicons/react/24/outline';
import { CastStatus, type CastWindow } from '@shared/computerUse/constants';
import { getPersistedCoworkSessionId } from '@shared/cowork/constants';
import { useLayoutEffect, useRef, useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import { mountCastCanvas } from '@/services/nativeCast';

const t = (key: string) => i18nService.t(key);
const PointerKey = 'cua-pointer';
const PermissionFailure = 'screen-recording-required';

function CastPointer({ cast }: { cast: CastWindow }) {
  const data = cast.overlays?.find(item => item.key === PointerKey)?.data;
  const ref = useRef<HTMLSpanElement>(null);
  const bounds = cast.window;
  useLayoutEffect(() => {
    if (!data || !bounds || !ref.current) return;
    const { fromX, fromY, x, y, toX, toY, travelMs, dragMs, holdMs, startedAt, reducedMotion } = data;
    if (![fromX, fromY, x, y, toX, toY, travelMs, dragMs, holdMs, startedAt].every(Number.isFinite)) return;
    const at = (dx: unknown, dy: unknown) => ({
      left: `${100 * Number(dx) / bounds.width}%`, top: `${100 * Number(dy) / bounds.height}%`,
    });
    const duration = Math.max(1, Number(travelMs) + Number(dragMs) + Number(holdMs));
    const animation = ref.current.animate(reducedMotion ? [at(toX, toY)] : [
      { ...at(fromX, fromY), offset: 0 }, { ...at(x, y), offset: Number(travelMs) / duration },
      { ...at(toX, toY), offset: (Number(travelMs) + Number(dragMs)) / duration }, at(toX, toY),
    ], { duration: reducedMotion ? 1 : duration, delay: Math.min(0, Number(startedAt) - Date.now()), fill: 'both' });
    return () => animation.cancel();
  }, [bounds, data]);
  if (!data) return null;
  return <span ref={ref} aria-hidden className="pointer-events-none absolute -translate-x-1/3 -translate-y-1/3 text-white drop-shadow-md">
    <CursorArrowRaysIcon className="size-6 fill-blue-500" />
  </span>;
}

function CastSurface({ token, cast, maxWidth }: { token: string; cast: CastWindow; maxWidth: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState<boolean>();
  const [attempt, setAttempt] = useState(0);
  const rx = cast.media?.rx;
  useLayoutEffect(() => {
    const api = dshHostService.cast;
    setReady(undefined);
    const timeout = window.setTimeout(() => setReady(value => value ?? false), 8000);
    if (!api || !canvas.current || !rx) return () => window.clearTimeout(timeout);
    const off = mountCastCanvas(api, token, rx, canvas.current, available => {
      window.clearTimeout(timeout);
      setReady(available);
    });
    return () => { window.clearTimeout(timeout); off?.(); };
  }, [token, rx, attempt, cast.status]);
  const failed = cast.status === CastStatus.Failed || ready === false;
  return (
    <div className="relative mx-auto w-full overflow-hidden bg-black" style={{ maxWidth, aspectRatio: cast.window
      ? `${cast.window.width} / ${cast.window.height}` : '16 / 9' }}>
      {rx && <canvas ref={canvas} className="absolute inset-0 h-full w-full" />}
      {ready && !failed ? <CastPointer cast={cast} /> : (
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-neutral-900 px-4 text-center text-xs text-white">
          {failed ? t(cast.failure?.code === PermissionFailure ? 'dshCastPermission' : 'dshCastFailed') : t('dshCastWaiting')}
          {failed && (rx || cast.status === CastStatus.Failed) && <button className="rounded-md border border-white/50 px-2 py-1 hover:bg-white/10" onClick={() => {
            if (cast.status === CastStatus.Failed) void dshHostService.cast?.retry(token, cast.id);
            else setAttempt(value => value + 1);
          }}>{t('retry')}</button>}
        </div>
      )}
    </div>
  );
}

export function NativeCastPanel({ sessionId }: { sessionId: string }) {
  const [feed, setFeed] = useState<{ token: string; windows: CastWindow[] }>();
  const [folded, setFolded] = useState(false);
  const [large, setLarge] = useState(false);
  const [selection, setSelection] = useState<string>();
  useLayoutEffect(() => {
    const api = dshHostService.cast;
    const id = getPersistedCoworkSessionId(sessionId);
    if (!id) return;
    const token = crypto.randomUUID();
    const off = api?.onState((key, windows) => {
      if (token !== key) return;
      setFeed(windows.length ? { token, windows } : undefined);
      if (!windows.length) { setFolded(false); setLarge(false); setSelection(undefined); }
    });
    const leave = dshHostService.selectDesktopSession(token, id);
    return () => { off?.(); leave(); };
  }, [sessionId]);

  const cast = feed?.windows.find(item => item.id === selection)
    ?? feed?.windows.find(item => item.active) ?? feed?.windows[0];
  if (!feed || !cast) return null;
  const ratio = cast.window ? cast.window.width / cast.window.height : 16 / 9;
  const maxWidth = `${ratio * (large ? 65 : 40)}vh`;
  const name = (item: CastWindow) => item.window?.appName || t('dshCuaTitle');
  const icon = 'shrink-0 rounded-md p-1 hover:bg-black/10 dark:hover:bg-white/10';
  return (
    <section data-native-cast={cast.status} aria-label={t('dshCuaTitle')}
      className="absolute top-14 right-4 z-20 overflow-hidden rounded-xl border border-foreground/10 bg-background shadow-lg"
      style={{ width: folded ? 'fit-content' : `min(${large ? '760px' : '342px'}, ${maxWidth}, 94%)`,
        minWidth: '168px', maxWidth: '94%' }}>
      <div className="flex h-9 items-center gap-2 px-2 text-xs text-foreground">
        <span className={`ml-1 size-2 shrink-0 rounded-full ${cast.status === CastStatus.Streaming ? 'bg-green-500' : 'bg-amber-500'}`} />
        {feed.windows.length > 1 ? (
          <select className="min-w-0 flex-1 bg-transparent" aria-label={t('dshCuaTitle')} value={cast.id}
            onChange={event => setSelection(event.target.value)}>
            {feed.windows.map(item => <option key={item.id} value={item.id}>{item.window?.title || name(item)}</option>)}
          </select>
        ) : <span className="min-w-0 flex-1 truncate font-medium" title={cast.window?.title}>{name(cast)}</span>}
        {!folded && <button className={icon} aria-label={t(large ? 'dshCastRestore' : 'dshCastEnlarge')}
          onClick={() => setLarge(value => !value)}>
          {large ? <ArrowsPointingInIcon className="size-4" /> : <ArrowsPointingOutIcon className="size-4" />}
        </button>}
        <button className={icon} aria-label={t(folded ? 'expand' : 'collapse')} onClick={() => setFolded(value => !value)}>
          {folded ? <ChevronDownIcon className="size-4" /> : <ChevronUpIcon className="size-4" />}
        </button>
      </div>
      {!folded && <CastSurface key={cast.media?.rx ?? cast.id} token={feed.token} cast={cast} maxWidth={maxWidth} />}
    </section>
  );
}
