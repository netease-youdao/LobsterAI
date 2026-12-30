import { CommandLineIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type KeyboardEvent, type RefObject, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { buildSelectedTextPromptSection } from '../../../shared/cowork/selectedText';
import {
  type WorkbenchCommand, workbenchCommandName, WorkbenchCommandScope, type WorkbenchCommandTarget,
} from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkPromptAttachment, PreparedCoworkPromptPayload } from '../../services/coworkPromptPayload';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';
import { collectCommandFiles } from '../../services/workbenchCommandFiles';
import { filterSlashCommands, isPluginLine, normalizeSlashPrefix, slashQuery } from './slashCommands';
import { CommandAccessContext } from './WorkbenchCommandContext';
import { appendPluginDraft } from './workbenchInteractions';
import { useWorkbenchPreference } from './workbenchPreference';

const t = (key: string) => i18nService.t(key);

interface Options {
  textarea: RefObject<HTMLTextAreaElement | null>;
  sessionId?: string;
  cwd: string;
  agentPreset?: string;
  enabled: boolean;
  busy: boolean;
  hasContext: boolean;
  attachments: readonly CoworkPromptAttachment[];
  unsupportedContext: boolean;
  hasFiles: boolean;
  revision: object;
  prepare: () => Promise<PreparedCoworkPromptPayload | null>;
  clearDraft: () => void;
  value: string;
  setValue: (value: string) => void;
}

interface Notice { text: string; error?: boolean }

function menuPosition(input: HTMLTextAreaElement) {
  const rect = (input.closest('[data-skin-prompt-input]') ?? input).getBoundingClientRect();
  const above = rect.top - 16;
  const below = window.innerHeight - rect.bottom - 16;
  const up = above > 230 || above >= below;
  return {
    left: rect.left, width: rect.width, maxHeight: Math.min(320, Math.max(90, up ? above : below)),
    ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
  };
}

export function useWorkbenchCommands(options: Options) {
  const { textarea, sessionId, cwd, agentPreset, enabled, value, setValue, busy, hasContext } = options;
  const access = useContext(CommandAccessContext);
  const revision = useRef(options.revision);
  revision.current = options.revision;
  const { enabled: pluginsEnabled, chineseSlash } = useWorkbenchPreference();
  const native = dshHostService.nativeChat && pluginsEnabled;
  const inWorkbench = enabled && (native || (!!access && access.sessionId === sessionId));
  // Tab and question updates do not invalidate a pending command on the same view.
  const commandViewId = access?.viewId;
  const draftViewId = native && access?.sessionId === sessionId ? access?.draftViewId : commandViewId;
  const normalizeChinese = native ? chineseSlash : access?.chineseSlash;
  const target = useMemo<WorkbenchCommandTarget | null>(() => {
    if (!inWorkbench) return null;
    if (!sessionId) return { scope: WorkbenchCommandScope.Home, cwd, agentPreset };
    if (native) return { scope: WorkbenchCommandScope.Desktop, sessionId };
    return commandViewId ? { scope: WorkbenchCommandScope.Session, sessionId, viewId: commandViewId } : null;
  }, [inWorkbench, native, commandViewId, sessionId, cwd, agentPreset]);
  useEffect(() => {
    if (!inWorkbench || !draftViewId) return;
    return dshHostService.workbench.onPreviewInteraction((viewId, signal) => {
      if (viewId !== draftViewId || !('draft' in signal) || !textarea.current) return;
      setValue(appendPluginDraft(textarea.current.value, signal.draft));
      if (!native) textarea.current.focus();
    });
  }, [draftViewId, inWorkbench, native, setValue, textarea]);
  // A registered zh-slash overlay normalizes the prefix in the native
  // Lexical editor. Mirror it in the product textarea after composition.
  useEffect(() => {
    const input = textarea.current;
    if (!input || !inWorkbench || !normalizeChinese) return;
    let composing = false;
    const replace = () => {
      if (composing || input !== document.activeElement || input.selectionStart !== input.selectionEnd) return;
      const caret = input.selectionStart;
      const text = normalizeSlashPrefix(input.value, caret);
      if (text === input.value) return;
      setValue(text);
      requestAnimationFrame(() => {
        if (input === document.activeElement && input.value === text) input.setSelectionRange(caret, caret);
      });
    };
    const onInput = (event: Event) => {
      const change = event as InputEvent;
      if (!change.isComposing && !change.inputType?.startsWith('history')) queueMicrotask(replace);
    };
    const start = () => { composing = true; };
    const finish = () => { composing = false; queueMicrotask(replace); };
    input.addEventListener('input', onInput);
    input.addEventListener('compositionstart', start);
    input.addEventListener('compositionend', finish);
    return () => {
      composing = true;
      input.removeEventListener('input', onInput);
      input.removeEventListener('compositionstart', start);
      input.removeEventListener('compositionend', finish);
    };
  }, [normalizeChinese, inWorkbench, setValue, textarea]);
  const id = useId();
  const [catalog, setCatalog] = useState<WorkbenchCommand[] | null>();
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [focus, setFocus] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [running, setRunning] = useState(false);
  const pending = useRef(false);
  const loading = useRef<Promise<WorkbenchCommand[] | null> | null>(null);
  const active = useRef(target);
  const list = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<ReturnType<typeof menuPosition>>();
  const query = target ? slashQuery(value) : null;
  const name = target ? workbenchCommandName(value) : undefined;
  const lookup = !!target && (query !== null || !!name);
  const rows = useMemo(() => filterSlashCommands(catalog ?? [], query ?? '', t), [catalog, query]);
  const choice = rows[selected] ?? rows[0];
  const open = focus && query !== null && dismissed !== value && !running;
  const command = catalog?.find(item => item.name === name);

  useLayoutEffect(() => {
    active.current = target;
    setNotice(undefined);
    setDismissed(null);
    setFocus(document.activeElement === textarea.current);
    return () => { active.current = null; };
  }, [target, textarea]);

  useEffect(() => {
    setSelected(0);
    setDismissed(null);
    if (value) setNotice(undefined);
  }, [value]);

  useEffect(() => {
    setCatalog(undefined);
    if (!target || !lookup) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      loading.current = dshHostService.workbench.listPreviewCommands(target).catch(() => null);
      void loading.current.then(result => {
        if (request === revision && active.current === target) setCatalog(result);
      });
    };
    refresh();
    const stop = dshHostService.onPluginsChanged(refresh);
    return () => { revision++; loading.current = null; stop(); };
  }, [lookup, target]);

  useLayoutEffect(() => {
    const input = textarea.current;
    if (!open || !input) return;
    const update = () => setPosition(menuPosition(input));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(input);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [open, textarea]);

  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected, position, open]);

  const pick = (item: WorkbenchCommand) => {
    const text = '/' + item.name + ' ';
    const input = textarea.current;
    input?.focus({ preventScroll: true });
    // Changing a textarea's value puts the caret at the end. When the
    // command is already complete, move it now so a subsequent selection wins.
    if (input?.value === text) input.setSelectionRange(text.length, text.length);
    setValue(text);
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (event.key === 'Escape') setDismissed(value);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      if (rows.length) setSelected((selected + delta + rows.length) % rows.length);
    } else if (event.key === 'Tab' || event.key === 'Enter') {
      if (event.key === 'Enter' && choice && !choice.native && query === choice.name) return false;
      if (choice && catalog !== undefined) pick(choice);
      else if (event.key === 'Tab') return false;
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const submit = async () => {
    if (pending.current) return;
    const error = (key: string) => setNotice({ text: t(key), error: true });
    if (!target) return error('workbenchCommandUnavailable');
    if (busy) return error('coworkSessionStillRunning');
    if (options.unsupportedContext) return error('workbenchCommandUnsupportedContext');
    if (value === '/') {
      setDismissed(null);
      textarea.current?.focus();
      return;
    }
    const temporary: string[] = [];
    pending.current = true;
    setRunning(true);
    setNotice(undefined);
    setDismissed(value);
    try {
      const entries = catalog === undefined ? await loading.current : catalog;
      if (active.current !== target || textarea.current?.value !== value) return;
      const item = entries?.find(entry => entry.name === name);
      if (!item) return error(entries === null ? 'workbenchCommandUnavailable' : 'workbenchCommandUnknown');
      if (item.hint && !value.slice(item.name.length + 1).trim()) {
        pick(item);
        return;
      }
      if (options.hasFiles && !item.acceptsAttachments) return error('workbenchCommandTextOnly');
      const payload = hasContext ? await options.prepare() : null;
      if (hasContext && !payload) return;
      if (active.current !== target || revision.current !== options.revision) return;
      const excerpts = buildSelectedTextPromptSection(payload?.selectedTextSnippets);
      const line = [payload?.localInput?.text ?? value, excerpts].filter(Boolean).join('\n\n');
      const files = options.hasFiles && payload
        ? await collectCommandFiles(options.attachments, payload, temporary) : undefined;
      if (active.current !== target || revision.current !== options.revision) return;
      if (options.hasFiles && !files) return error('workbenchCommandFileFailed');
      const result = await dshHostService.workbench.runPreviewCommand(target, line, files);
      if (active.current !== target) return;
      if (result.ok && textarea.current?.value === value && revision.current === options.revision) {
        options.clearDraft();
        const root = textarea.current.closest('[data-skin-prompt-input]');
        if (document.activeElement === document.body || root?.contains(document.activeElement)) {
          textarea.current.focus({ preventScroll: true });
        }
      }
      // A mounted conversation already renders the command/run and command/done events.
      if (native || !sessionId || !result.ok) {
        setNotice({ text: result.text || t(result.ok ? 'workbenchCommandDone' : 'workbenchCommandUnavailable'), error: !result.ok });
      }
    } catch {
      if (active.current === target) error('workbenchCommandUnavailable');
    } finally {
      for (const stageId of temporary) {
        void window.electron.attachments.discardStaged({ stageId }).catch(() => undefined);
      }
      pending.current = false;
      setRunning(false);
    }
  };

  const menu = open && position && createPortal(
    <div ref={list} id={id} role="listbox" aria-label={t('workbenchPluginCommands')}
      style={position} onMouseDown={event => event.preventDefault()}
      className="fixed z-[120] overflow-y-auto rounded-2xl border border-border bg-surface p-1.5 text-sm text-foreground shadow-popover">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-secondary">
        <CommandLineIcon className="h-4 w-4" />{t('workbenchPluginCommands')}
        <span className="ml-auto text-[11px]">{t('workbenchCommandKeys')}</span>
        {access?.openEditor && !busy && (
          <button type="button" className="rounded-md px-2 py-1 text-foreground hover:bg-surface-raised"
            onClick={() => {
              setDismissed(value);
              setFocus(false);
              textarea.current?.blur();
              access.openEditor?.();
            }}>
            {t('workbenchPluginInput')}
          </button>
        )}
      </div>
      {catalog === undefined ? <div className="px-3 py-2 text-secondary">{t('loading')}</div> : (
        <>
          {catalog === null && <div className="px-3 py-2 text-secondary">{t('workbenchCommandUnavailable')}</div>}
          {rows.map((item, index) => (
            <button key={item.name} id={id + index} type="button" tabIndex={-1} role="option"
              aria-selected={item === choice} onMouseEnter={() => setSelected(index)} onClick={() => pick(item)}
              title={item.description}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ${item === choice ? 'bg-surface-raised' : ''}`}>
              <span className="min-w-[112px] max-w-[45%] shrink-0 truncate font-medium">/{item.name}</span>
              <span className="flex-1 truncate text-xs text-secondary">{item.description}</span>
              {item.native && <span className="rounded-md border border-border px-1.5 py-0.5 text-[10px] text-secondary">{t('workbenchCommandSource')}</span>}
            </button>
          ))}
          {!rows.length && catalog !== null && <div className="px-3 py-2 text-secondary">{t('workbenchCommandUnknown')}</div>}
        </>
      )}
    </div>, document.body);

  const hint = !open && command?.hint && !value.slice(command.name.length + 1).trim() ? command.hint : undefined;
  const message = running ? t('workbenchCommandRunning') : notice?.text || hint;
  return {
    open, keyDown, submit, running, handles: inWorkbench && !command?.skill && isPluginLine(value),
    inputProps: target ? {
      onFocusCapture: () => { setFocus(true); setDismissed(null); },
      onBlur: () => setFocus(false),
      'aria-controls': open ? id : undefined,
      'aria-activedescendant': open && choice && catalog !== undefined ? id + rows.indexOf(choice) : undefined,
      'aria-autocomplete': 'list' as const,
    } : {},
    content: inWorkbench && (
      <>
        {menu}
        {message && (
          <div role="status" className="mb-1 flex items-start gap-2 rounded-xl bg-surface-raised px-3 py-2 text-xs text-secondary">
            <CommandLineIcon className="h-4 w-4 shrink-0" />
            <span className={`max-h-24 flex-1 overflow-auto whitespace-pre-wrap break-words leading-4 ${notice?.error ? 'text-red-500' : ''}`}>{message}</span>
            {notice && <button type="button" aria-label={t('close')} onClick={() => setNotice(undefined)}><XMarkIcon className="h-4 w-4" /></button>}
          </div>
        )}
      </>
    ),
  };
}
