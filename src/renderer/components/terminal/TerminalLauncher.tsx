import { CheckIcon, ChevronDownIcon, CommandLineIcon } from '@heroicons/react/24/outline';
import type { TerminalShell } from '@shared/terminal/constants';
import { useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { preferredShell, terminalService } from '@/services/terminal';

import { preloadTerminalScreen } from './useTerminalTabs';

export interface TerminalLauncherProps {
  sessionId: string;
  create: (shellPath?: string) => void;
  busy: boolean;
  loadShells?: () => Promise<TerminalShell[]>;
}

export default function TerminalLauncher({ sessionId, create, busy, loadShells }: TerminalLauncherProps) {
  const t = (key: string) => i18nService.t(key);
  const [open, setOpen] = useState(false);
  const [shells, setShells] = useState<TerminalShell[] | null>(null);
  const [retry, setRetry] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    setShells(null);
    const request = loadShells ? loadShells() : terminalService.shells(sessionId).then(result => result.ok ? result.value : []);
    void request.catch(() => []).then(items => {
      if (!disposed) setShells(items);
    });
    return () => {
      disposed = true;
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open, retry, sessionId, loadShells]);

  useEffect(() => {
    void preloadTerminalScreen().catch(() => undefined);
  }, []);

  const launch = (path?: string) => { setOpen(false); create(path); };
  const selected = shells?.find(item => item.path === preferredShell()) ?? shells?.[0];
  return (
    <div ref={root} className="relative mt-3 [container-type:inline-size]">
      <div className="flex h-11 items-stretch overflow-hidden rounded-2xl border border-border/60 bg-surface-raised/80 dark:bg-surface">
        <button type="button" disabled={busy} onClick={() => launch()} aria-label={t('terminalNew')} aria-keyshortcuts="Control+`" title={t('terminalNew')}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-[13px] hover:bg-surface-raised disabled:opacity-50 dark:hover:bg-surface-raised pl-4 pr-2 font-medium [@container_(max-width:165px)]:gap-1 [@container_(max-width:165px)]:px-2">
          <CommandLineIcon className="h-5 w-5 shrink-0 text-indigo-500 dark:text-indigo-400" />
          <span className="truncate">{t(busy ? 'terminalStarting' : 'terminalNew')}</span>
          <kbd className="ml-auto shrink-0 font-sans text-xs font-normal text-muted [@container_(max-width:220px)]:hidden">Ctrl + &#96;</kbd>
        </button>
        <button type="button" ref={toggle} disabled={busy} onClick={() => setOpen(value => !value)}
          title={t('terminalShell')} aria-label={t('terminalShell')} aria-expanded={open}
          className="flex w-9 shrink-0 items-center justify-center text-secondary hover:bg-surface-raised hover:text-foreground">
          <ChevronDownIcon className="h-4 w-4" />
        </button>
      </div>
      {open && (
        <div role="group" aria-label={t('terminalShell')}
          className="absolute bottom-full right-0 z-40 mb-1 max-h-52 w-52 max-w-full overflow-auto rounded-xl border border-border bg-background p-1.5 text-[13px] shadow-lg dark:bg-surface-raised">
          {shells === null ? <div className="p-2 text-secondary">{t('loading')}</div> : !shells.length ? (
            <button type="button" className="p-2 text-secondary" onClick={() => setRetry(value => value + 1)}>
              {t('terminalShellFailed')} · {t('retry')}
            </button>
          ) : shells.map(shell => (
            <button key={shell.path} type="button" title={shell.path} onClick={() => launch(shell.path)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised dark:hover:bg-surface">
              <span className="min-w-0 flex-1 truncate">{shell.name}</span>
              {shell === selected && <CheckIcon className="h-4 w-4 text-primary" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
