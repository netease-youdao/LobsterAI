import './screenshot.css';

import { type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { companionScreenshotRect } from '../../../shared/desktopCompanion/screenshot';
import {
  type Mark, type Point, type Rect, ScreenshotAction, ScreenshotColorSpace, ScreenshotError,
  type ScreenshotState, ScreenshotTool as Tool,
} from '../../../shared/screenshot/constants';
import { i18nService } from '../../services/i18n';
import { logScreenshot } from '../../services/screenshot';
import { decodeFrame, drawMark, exportPng, pixelated } from './canvas';
import { clamp, contains, desktopBounds, type Handle, Handles, intersection, outputPlan, resize, snapToDisplay, viewportTransform } from './geometry';
import { textFontFamily, textLayout, textLeading } from './textLayout';
import { colors, Toolbar } from './Toolbar';

const api = window.electron.screenshot;
const t = (key: string) => i18nService.t(key);
const cancel = () => void api.cancel().catch(() => undefined);

async function loadFrame() {
  const started = performance.now();
  const raw = await api.frame();
  const { display, displays } = raw;
  const canvas = decodeFrame(raw);
  logScreenshot(`Frame decoded size=${display.width}x${display.height} source=${raw.colorSpace} ms=${Math.round(performance.now() - started)}`);
  // Keep the canvas only. A second copy of an 8K screen would retain another 127 MiB.
  return { display, displays, canvas };
}

type LoadedFrame = Awaited<ReturnType<typeof loadFrame>>;

export default function ScreenshotEditor() {
  const [frame, setFrame] = useState<LoadedFrame>();
  const loading = useRef<Promise<LoadedFrame>>();
  useEffect(() => {
    try {
      const lang = localStorage.getItem('lobster-language');
      if (lang === 'zh' || lang === 'en') void i18nService.setLanguage(lang, { persist: false });
    } catch {
      logScreenshot('Language preference unavailable', 'warn');
    }
    document.title = t('screenshotStart');
    loading.current ??= loadFrame();
    let active = true;
    void loading.current.then(loaded => { if (active) setFrame(loaded); }).catch(() => {
      if (!active) return;
      logScreenshot('Frame request or decode failed', 'warn');
      void api.cancel(true).catch(() => undefined);
    });
    return () => { active = false; };
  }, []);
  return frame ? <Editor frame={frame} /> : null;
}

interface Drag {
  start: Point;
  original: Rect | null;
  handle?: Handle;
  drawing?: Mark;
}

function Editor({ frame }: { frame: LoadedFrame }) {
  const { display, displays } = frame;
  const { bounds, id } = display;
  const desktop = useMemo(() => desktopBounds(displays), [displays]);
  const background = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLCanvasElement>();
  const mosaic = useRef<HTMLCanvasElement>();
  const ink = useRef<HTMLCanvasElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<Drag>();
  const tick = useRef(0);
  const [viewport, setViewport] = useState(() => viewportTransform(bounds, innerWidth, innerHeight));
  useLayoutEffect(() => {
    const refresh = () => setViewport(viewportTransform(bounds, innerWidth, innerHeight));
    window.addEventListener('resize', refresh);
    return () => window.removeEventListener('resize', refresh);
  }, [bounds]);
  const [editing, setEditing] = useState<{ anchor: Point; value: string }>();
  const measure = useRef<CanvasRenderingContext2D>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [point, setPoint] = useState<Point>();
  const [state, setState] = useState<ScreenshotState>({
    selection: null, marks: [], redo: [], tool: null, color: colors[0], weight: 3, dragging: false, owner: id,
  });
  const latest = useRef(state);
  const { selection, tool, weight, color, marks, pending, dragging } = state;
  const local = selection && viewport.rectangle(selection);
  const overlap = selection && intersection(bounds, selection);
  const area = overlap && viewport.rectangle(overlap);
  const plan = selection && outputPlan(selection, displays);
  const sample = dragging ? state.magnifier : !selection ? point : undefined;
  const zooming = sample && contains(bounds, sample);
  const pointerColor = useRef('');

  function change(patch: Partial<ScreenshotState>) {
    const next = { ...latest.current, owner: id, ...patch };
    if (next.selection) {
      const visible = displays.filter(d => intersection(d.bounds, next.selection!));
      if (!visible.some(d => d.id === next.owner)) next.owner = visible[0]?.id ?? id;
    }
    latest.current = next;
    setState(next);
    // Moving a handle must not serialize every previous stroke on every animation frame.
    if (displays.length > 1) api.sync({ ...patch, owner: next.owner });
  }

  useLayoutEffect(() => {
    const unsubscribe = api.onSync(patch => {
      const next = { ...latest.current, ...patch };
      latest.current = next;
      setState(next);
      setPoint(undefined);
    });
    if (!source.current) {
      source.current = frame.canvas;
      background.current!.appendChild(source.current);
    }
    // Wait for the compositor to receive the first frame and hit-test regions.
    // Chromium can otherwise drop a mouse-down immediately after presentation.
    const ready = () => {
      cancelAnimationFrame(paint);
      clearTimeout(fallback);
      void api.ready().catch(cancel);
    };
    let paint = requestAnimationFrame(() => { paint = requestAnimationFrame(ready); });
    // Some hidden displays throttle paint callbacks even with background throttling disabled.
    const fallback = window.setTimeout(ready, 50);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
      cancelAnimationFrame(paint);
      cancelAnimationFrame(tick.current);
    };
  }, [frame]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 2800);
    return () => clearTimeout(timer);
  }, [message]);

  useLayoutEffect(() => {
    if (!selection || (!marks.length && !pending)) return;
    const canvas = ink.current!;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(canvas.width / bounds.width, canvas.height / bounds.height);
    ctx.translate(-bounds.x, -bounds.y);
    ctx.beginPath();
    ctx.rect(selection.x, selection.y, selection.width, selection.height);
    ctx.clip();
    for (const mark of pending ? [...marks, pending] : marks) {
      if (mark.tool === Tool.Mosaic) mosaic.current ??= pixelated(source.current!, bounds);
      drawMark(ctx, mark, mosaic.current ?? source.current!, bounds);
    }
    ctx.restore();
  }, [selection, marks, pending, bounds]);

  useLayoutEffect(() => {
    if (!sample || !glass.current) return;
    const x = clamp(Math.floor((sample.x - bounds.x) * display.width / bounds.width), 0, display.width - 1);
    const y = clamp(Math.floor((sample.y - bounds.y) * display.height / bounds.height), 0, display.height - 1);
    const panel = glass.current;
    const ctx = panel.querySelector('canvas')!.getContext('2d', {
      colorSpace: ScreenshotColorSpace.SRGB, willReadFrequently: true,
    })!;
    ctx.fillStyle = '#ddd';
    ctx.fillRect(0, 0, 21, 17);
    ctx.drawImage(source.current!, x - 10, y - 8, 21, 17, 0, 0, 21, 17);
    const hex = '#' + Array.from(ctx.getImageData(10, 8, 1, 1).data.subarray(0, 3))
      .map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    pointerColor.current = hex;
    panel.querySelector('b')!.textContent = x + ', ' + y;
    panel.querySelector('strong')!.textContent = hex;
    panel.querySelector('i')!.style.background = hex;
    const px = (sample.x - bounds.x) / viewport.sx;
    const py = (sample.y - bounds.y) / viewport.sy;
    panel.style.left = (px + panel.offsetWidth + 20 < innerWidth ? px + 17 : px - panel.offsetWidth - 17) + 'px';
    panel.style.top = (py + panel.offsetHeight + 20 < innerHeight ? py + 17 : py - panel.offsetHeight - 17) + 'px';
  }, [bounds, display, sample, viewport]);

  function history(back: boolean) {
    const { marks, redo } = latest.current;
    if (back && marks.length) change({ marks: marks.slice(0, -1), redo: [...redo, marks[marks.length - 1]] });
    if (!back && redo.length) change({ redo: redo.slice(0, -1), marks: [...marks, redo[redo.length - 1]] });
  }

  const fontSize = 14 + weight * 2;
  function layout(value: string) {
    if (!editing || !area) return;
    const ctx = measure.current ??= document.createElement('canvas').getContext('2d')!;
    ctx.font = `500 ${fontSize}px ${textFontFamily}`;
    return textLayout(area, editing.anchor, value, fontSize, line => ctx.measureText(line).width);
  }
  const box = editing && layout(editing.value);

  function commitText() {
    const field = input.current;
    if (!field || !editing) return true;
    if (field.value.trim()) {
      // Read the live value, including a final composition update on blur.
      const final = layout(field.value);
      if (!final || final.overflow) {
        setMessage(t('screenshotTextOverflow'));
        field.focus();
        return false;
      }
      const origin = viewport.point(final.x, final.y);
      const mark = { points: [origin], color, weight, scale: viewport.sx, tool: Tool.Text, text: final.text };
      change({ marks: [...latest.current.marks, mark], redo: [] });
      field.value = '';
    }
    setEditing(undefined);
    return true;
  }

  async function submit(action: ScreenshotAction) {
    if (saving || !selection || drag.current || !commitText()) return;
    setSaving(true);
    try {
      const started = performance.now();
      const bytes = await exportPng(frame, source.current!, selection, latest.current.marks);
      logScreenshot(`Export action=${action} bytes=${bytes?.length ?? 0} ms=${Math.round(performance.now() - started)}`);
      const error = bytes ? await api.submit(bytes, action) : ScreenshotError.Size;
      if (error) {
        logScreenshot(`Export rejected code=${error}`, 'warn');
        setMessage(t(error));
      }
    } catch {
      logScreenshot('PNG export or submit failed', 'warn');
      setMessage(t(ScreenshotError.Write));
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || saving) return;
      const command = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (command && key === 's') {
        event.preventDefault();
        if (!event.repeat) void submit(ScreenshotAction.Save);
      } else if (key === 'escape') {
        if (editing) setEditing(undefined);
        else cancel();
      } else if (editing) {
        if (key === 'enter' && !event.shiftKey) { event.preventDefault(); commitText(); }
      } else if (command && key === 'c' && glass.current) {
        event.preventDefault();
        void navigator.clipboard.writeText(pointerColor.current).then(() => setMessage(t('screenshotCopied'))).catch(() => setMessage(pointerColor.current));
      } else if (!dragging) {
        if (command && key === 'z') { event.preventDefault(); history(!event.shiftKey); }
        if (command && key === 'a') { event.preventDefault(); change({ selection: bounds }); }
        if (key === 'enter' && selection) { event.preventDefault(); void submit(ScreenshotAction.Attach); }
        if (selection && key.startsWith('arrow')) {
          event.preventDefault();
          const x = Number(key === 'arrowright') - Number(key === 'arrowleft');
          const y = Number(key === 'arrowdown') - Number(key === 'arrowup');
          const next = event.shiftKey ? { ...selection,
            width: clamp(selection.width + x, 2, desktop.x + desktop.width - selection.x),
            height: clamp(selection.height + y, 2, desktop.y + desktop.height - selection.y),
          } : move(selection, x, y);
          if (displays.some(d => intersection(next, d.bounds))) change({ selection: next });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function move(rect: Rect, dx: number, dy: number): Rect {
    return { ...rect,
      x: clamp(rect.x + dx, desktop.x, desktop.x + desktop.width - rect.width),
      y: clamp(rect.y + dy, desktop.y, desktop.y + desktop.height - rect.height),
    };
  }

  function position(event: PointerEvent): Point {
    const p = viewport.point(event.clientX, event.clientY);
    return {
      x: clamp(p.x, desktop.x, desktop.x + desktop.width),
      y: clamp(p.y, desktop.y, desktop.y + desktop.height),
    };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current || saving) return;
    if (editing) { commitText(); return; }
    const p = position(event);
    const handle = (event.target as HTMLElement).dataset.handle as Handle | undefined;
    const within = selection && contains(selection, p);
    if (!handle && within && tool === Tool.Text) {
      // The compatibility mousedown would immediately blur the newly focused textarea.
      event.preventDefault();
      setEditing({ anchor: { x: event.clientX, y: event.clientY }, value: '' });
      return;
    }
    if (!handle && !within && marks.length) return;
    const drawing = !handle && within && tool ? { points: [p], tool, color, weight, scale: viewport.sx } : undefined;
    cancelAnimationFrame(tick.current);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: within || handle ? p : snapToDisplay(p, displays, viewport), original: within || handle ? selection : null, handle, drawing };
    change({ dragging: true, pending: drawing, selection: drag.current.original, magnifier: !within || handle ? p : undefined });
    setPoint(p);
  }

  function update(p: Point, finish = false) {
    setPoint(p);
    const active = drag.current;
    if (!active) return;
    const { original, handle, start, drawing } = active;
    const owner = displays.find(d => contains(d.bounds, p))?.id ?? id;
    if (drawing) {
      const freehand = drawing.tool === Tool.Pen || drawing.tool === Tool.Mosaic;
      drawing.points = freehand ? [...drawing.points, p] : [start, p];
      change(finish ? { dragging: false, pending: undefined, marks: [...marks, drawing], redo: [], owner }
        : { pending: { ...drawing } });
    } else {
      const edge = snapToDisplay(p, displays, viewport);
      const rect = !original ? companionScreenshotRect(start, edge) : handle
        ? resize(original, handle, edge) : move(original, p.x - start.x, p.y - start.y);
      const valid = rect.width >= 2 && rect.height >= 2 && displays.some(d => intersection(rect, d.bounds));
      const next = valid ? rect : original;
      change({ selection: next, dragging: !finish, owner, magnifier: !finish && (!original || handle) ? p : undefined });
    }
    if (finish) drag.current = undefined;
  }

  function abortDrag() {
    if (!drag.current) return;
    cancelAnimationFrame(tick.current);
    change({ selection: drag.current.original, pending: undefined, dragging: false });
    drag.current = undefined;
  }

  return <div className="shot-editor" onPointerDown={start}
    style={{ cursor: editing || tool === Tool.Text ? 'text' : selection && point && !tool && contains(selection, point) ? 'move' : 'crosshair' }}
    onPointerMove={event => {
      if (saving || (!drag.current && selection && tool)) return;
      const p = position(event);
      cancelAnimationFrame(tick.current);
      tick.current = requestAnimationFrame(() => update(p));
    }}
    onPointerLeave={() => { if (!drag.current) setPoint(undefined); }}
    onPointerUp={event => {
      if (!drag.current || event.button !== 0) return;
      cancelAnimationFrame(tick.current);
      update(position(event), true);
    }}
    onPointerCancel={abortDrag} onLostPointerCapture={abortDrag}
    onContextMenu={event => { event.preventDefault(); if (!saving && !editing) cancel(); }}>
    <div ref={background} className="shot-background" />
    {selection && (marks.length > 0 || pending) && <canvas ref={ink} className="shot-ink" width={display.width} height={display.height} />}
    <div className="shot-box" style={local ? { left: local.x, top: local.y, width: local.width, height: local.height } : {}}>
      {local && Object.entries(Handles).map(([key, [x, y]]) => <i key={key} data-handle={key}
        style={{ left: x * 100 + '%', top: y * 100 + '%', cursor: key + '-resize' }} />)}
    </div>
    {area && plan && state.owner === id && <div className="shot-size"
      style={{ left: clamp(area.x, 3, innerWidth - 110), top: area.y > 25 ? area.y - 25 : 6 }}>
      {plan.width} × {plan.height}
    </div>}
    {!selection && !dragging && <div className="shot-guide" onPointerDown={e => e.stopPropagation()}>
      {t('screenshotHint')}
      <button type="button" onClick={() => change({ selection: bounds })}>{t('screenshotFull')}</button>
      <button type="button" onClick={cancel}>{t('desktopCompanionScreenshotCancel')} Esc</button>
    </div>}
    {zooming && <div ref={glass} className="shot-glass">
      <div><canvas width={21} height={17} /></div>
      <section>{t('screenshotCoords')}<b /></section>
      <section>{t('screenshotColor')}<span><i /> <strong /></span></section>
      <small>{window.electron.platform === 'darwin' ? '⌘' : 'Ctrl'}+C {t('screenshotCopy')}</small>
    </div>}
    {editing && box && <textarea autoFocus ref={input} className="shot-text" onPointerDown={e => e.stopPropagation()}
      aria-label={t('screenshotText')} style={{ left: box.x, top: box.y, width: box.width, height: box.height,
        color, fontFamily: textFontFamily, fontSize, lineHeight: textLeading }}
      onBlur={commitText} onInput={e => setEditing({ anchor: editing.anchor, value: e.currentTarget.value })} />}
    {area && state.owner === id && !dragging && !saving && <Toolbar
      state={state} change={change} area={area}
      undo={() => history(true)} redo={() => history(false)} cancel={cancel}
      save={() => void submit(ScreenshotAction.Save)} done={() => void submit(ScreenshotAction.Attach)} />}
    {(message || saving) && <div className="shot-message" role="status">{saving ? t('screenshotWorking') : message}</div>}
  </div>;
}
