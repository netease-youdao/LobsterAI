import { type CSSProperties, useLayoutEffect, useRef } from 'react';

import { type Rect, type ScreenshotState, ScreenshotTool as Tool } from '../../../shared/screenshot/constants';
import { i18nService } from '../../services/i18n';
import { clamp } from './geometry';

const icons = {
  [Tool.Rectangle]: ['screenshotRect', 'M4 4h16v16H4Z'],
  [Tool.Ellipse]: ['screenshotEllipse', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0'],
  [Tool.Arrow]: ['screenshotArrow', 'M4 20 20 4M7 4h13v13'],
  [Tool.Pen]: ['screenshotPen', 'm4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1ZM14 6l4 4'],
  [Tool.Mosaic]: ['screenshotMosaic', 'M3 3h18v18H3Z M6 6h2v2H6ZM11 11h2v2h-2ZM16 16h2v2h-2ZM16 6h2v2h-2ZM6 16h2v2H6Z'],
  [Tool.Text]: ['screenshotText', 'M4 7V4h16v3M12 4v16M9 20h6'],
  undo: ['screenshotUndo', 'M4 10h10a5.5 5.5 0 0 1 0 11h-3M10 4l-6 6 6 6'],
  redo: ['screenshotRedo', 'M20 10H10a5.5 5.5 0 0 0 0 11h3M14 4l6 6-6 6'],
  save: ['screenshotSave', 'M4 8v12h16V8M12 2v13m-4-4 4 4 4-4'],
  cancel: ['desktopCompanionScreenshotCancel', 'M5 5l14 14M19 5 5 19'],
  done: ['screenshotDone', 'M3 12l6 6L21 6'],
};

interface ButtonProps {
  name: keyof typeof icons;
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}

function Action({ name, active, disabled, onClick }: ButtonProps) {
  const [key, path] = icons[name];
  const title = i18nService.t(key);
  return <button type="button" className={name} aria-pressed={active} title={title} aria-label={title}
    disabled={disabled} onClick={onClick}>
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
  </button>;
}

export const colors = ['#F44B43', '#FFAE20', '#0FBE73', '#297BFF', '#A965ED', '#25252B', '#FFFFFF'];

interface Props {
  area: Rect;
  state: ScreenshotState;
  change(patch: Partial<ScreenshotState>): void;
  undo(): void;
  redo(): void;
  save(): void;
  done(): void;
  cancel(): void;
}

export function Toolbar({ area, state, change, undo, redo, save, done, cancel }: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const { tool, color, weight } = state;
  useLayoutEffect(() => {
    const el = bar.current!;
    const below = area.y + area.height + 10;
    const above = area.y - el.offsetHeight - 10;
    const flip = below + el.offsetHeight > innerHeight - 6 && above >= 6;
    const y = flip ? above : below + el.offsetHeight <= innerHeight - 6 ? below : area.y + area.height - el.offsetHeight - 10;
    el.style.left = clamp(area.x + area.width - el.offsetWidth, 6, innerWidth - el.offsetWidth - 6) + 'px';
    el.style.top = clamp(y, 6, innerHeight - el.offsetHeight - 6) + 'px';
    el.style.flexDirection = flip ? 'column-reverse' : 'column';
  }, [area, tool]);
  return <div ref={bar} className="shot-controls" onPointerDown={event => event.stopPropagation()}>
    <div className="shot-strip" role="toolbar" aria-label={i18nService.t('screenshotTools')}>
      {Object.values(Tool).map(name => <Action key={name} name={name} active={tool === name}
        onClick={() => change({ tool: tool === name ? null : name })} />)}
      <i />
      <Action name="undo" disabled={!state.marks.length} onClick={undo} />
      <Action name="redo" disabled={!state.redo.length} onClick={redo} />
      <i />
      <Action name="save" onClick={save} />
      <i />
      <Action name="cancel" onClick={cancel} />
      <Action name="done" onClick={done} />
    </div>
    {tool && <div className="shot-strip shot-options">
      {[2, 3, 5].map(w => <button type="button" key={w} aria-pressed={weight === w}
        aria-label={i18nService.t('screenshotWeight') + ' ' + w} onClick={() => change({ weight: w })}>
        <span style={{ width: w * 2, height: w * 2, background: '#303034' }} />
      </button>)}
      {tool !== Tool.Mosaic && <><i />
        {colors.map(c => <button type="button" key={c} aria-pressed={color === c} aria-label={c}
          onClick={() => change({ color: c })}>
          <span style={{ background: c } as CSSProperties} />
        </button>)}
      </>}
    </div>}
  </div>;
}
