import type { CastFrame, NativeCastApi } from '@shared/computerUse/constants';

export function frameMetadata(value: unknown, rx: string) {
  if (!value || typeof value !== 'object') return;
  const packet = value as Record<string, unknown>;
  if (packet.rx !== rx) return;
  const { generation, connectionId, frameId } = packet;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1
    || typeof connectionId !== 'number' || !Number.isSafeInteger(connectionId) || connectionId < 1
    || typeof frameId !== 'number' || !Number.isSafeInteger(frameId) || frameId < 0) return;
  return { generation, connectionId, frameId };
}

// One preview draws a renderer-owned snapshot synchronously. No MediaStream,
// retained imported GPU handle or unbounded queue of pending frames.
export function mountCastCanvas(
  api: NativeCastApi, key: string, rx: string, canvas: HTMLCanvasElement,
  notify: (available: boolean) => void,
) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) { notify(false); return; }
  let disposed = false;
  let visible = false;
  let generation: number | null = null;
  let revision = 0;
  let painted = false;
  let connection = 0;
  let lastId = -1;
  let queued: CastFrame | undefined;
  let animation: number | undefined;
  const draw = (lease: CastFrame) => {
    try {
      const metadata = frameMetadata(lease.metadata, rx);
      if (!visible || !metadata || disposed) return;
      // The first frame of a static window can arrive before the HTTP ack.
      if (generation === null) {
        queued?.release();
        queued = lease;
        return;
      }
      // The main process accepts frames only from the current producer.
      // A reconnect can reuse the viewport and restart its frame counter.
      if (metadata.generation !== generation
        || (metadata.connectionId === connection && metadata.frameId <= lastId)) return;
      const { frame } = lease;
      if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
      if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
      ctx.drawImage(frame, 0, 0);
      lastId = metadata.frameId;
      connection = metadata.connectionId;
      if (!painted) { painted = true; notify(true); }
    } catch {
      painted = false;
      notify(false);
    } finally {
      if (queued !== lease) lease.release();
    }
  };
  const off = api.onFrame(draw);
  const update = () => {
    animation = undefined;
    const rect = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const size = (value: number) => Math.max(1, Math.min(4096, Math.round(value * scale)));
    visible = !disposed && !document.hidden && rect.width > 0 && rect.height > 0;
    const version = ++revision;
    generation = null;
    const next = api.viewport(key, rx, {
      width: size(rect.width), height: size(rect.height), deviceScaleFactor: scale, visible,
    });
    void next.catch(() => null).then(value => {
      if (disposed || version !== revision) return;
      generation = value ?? 0;
      lastId = -1;
      connection = 0;
      const pending = queued;
      queued = undefined;
      if (!generation) { painted = false; pending?.release(); notify(false); return; }
      if (pending) draw(pending);
    });
  };
  const resize = () => {
    if (!disposed && animation === undefined) animation = requestAnimationFrame(update);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('resize', resize);
  return () => {
    disposed = true;
    off();
    queued?.release();
    queued = undefined;
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    window.removeEventListener('resize', resize);
    if (animation !== undefined) cancelAnimationFrame(animation);
    update();
    canvas.width = 0;
  };
}
