import { PuzzlePieceIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { useMountedWorkbench } from './WorkbenchCommandContext';

interface Props {
  sessionId: string;
  compact?: boolean;
  disabled: boolean;
}

// Only the plugin title crosses into the trusted UI. The DSH client keeps
// ownership of the page component, its actions and any resource addresses.
export function WorkbenchArtifactTools({ sessionId, compact, disabled }: Props) {
  const workbench = useMountedWorkbench(sessionId);
  const [opening, setOpening] = useState<string | null>(null);
  const [failedView, setFailedView] = useState<string | null>(null);
  if (!workbench?.viewId || !workbench.tabs?.length) return null;

  const { viewId, tabs } = workbench;
  const open = async (id: string) => {
    setOpening(id);
    setFailedView(null);
    const opened = await dshHostService.workbench.openPreviewTab(viewId, id).catch(() => false);
    if (!opened) setFailedView(viewId);
    setOpening(null);
  };

  return (
    <div role="group" aria-label={i18nService.t('pluginsTab')} className={compact
      ? 'mt-1 max-h-44 overflow-y-auto border-t border-border pt-1'
      : 'mt-3 grid grid-cols-2 gap-3'}>
      {(compact ? tabs : tabs.slice(0, 2)).map(tab => (
        <button key={tab.id} type="button" title={tab.title} disabled={disabled || opening !== null}
          onClick={() => void open(tab.id)}
          className={`flex w-full min-w-0 items-center gap-2.5 text-left text-[13px] text-foreground transition-colors disabled:opacity-50 ${compact
            ? 'h-8 rounded-lg px-2.5 hover:bg-surface-raised dark:hover:bg-surface'
            : 'h-11 rounded-xl border border-border/60 bg-surface-raised/80 px-4 hover:border-foreground/15 hover:bg-surface-raised'}`}>
          {opening === tab.id
            ? <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            : <PuzzlePieceIcon className="h-4 w-4 shrink-0 text-secondary" />}
          <span className="truncate">{tab.title}</span>
        </button>
      ))}
      {failedView === viewId && (
        <span role="alert" className="col-span-2 px-2 text-xs text-secondary">{i18nService.t('dshPluginsEmbeddedLoadFailed')}</span>
      )}
    </div>
  );
}
