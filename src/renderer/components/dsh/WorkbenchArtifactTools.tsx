import { PuzzlePieceIcon } from '@heroicons/react/24/outline';
import type { WorkbenchTab } from '@shared/dshEngine/workbench';
import { useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { ArtifactToolButton } from '../artifacts/ArtifactToolButton';
import { toggleToolPin } from '../artifacts/artifactToolPins';
import { selectWorkbenchArtifactTabs } from './workbenchArtifactTabs';
import { useMountedWorkbench } from './WorkbenchCommandContext';

interface Props {
  sessionId: string;
  plugins?: { tabs: WorkbenchTab[]; open: (id: string) => Promise<boolean> };
  compact?: boolean;
  disabled: boolean;
  pinnedIds?: string[];
  onPinChange: (ids: string[]) => void;
}

// Only the plugin title crosses into the trusted UI. The DSH client keeps
// ownership of the page component, its actions and any resource addresses.
export function WorkbenchArtifactTools({ sessionId, compact, disabled, plugins, pinnedIds, onPinChange }: Props) {
  const workbench = useMountedWorkbench(sessionId);
  const [opening, setOpening] = useState<string | null>(null);
  const [failedView, setFailedView] = useState<string | null>(null);
  const tabs = plugins?.tabs ?? workbench?.tabs;
  const viewId = plugins ? sessionId : workbench?.viewId;
  if (!tabs?.length) return null;
  const visibleTabs = selectWorkbenchArtifactTabs(tabs, compact, pinnedIds);
  if (!visibleTabs.length) return null;

  const open = async (id: string) => {
    if (!viewId) return;
    setOpening(id);
    setFailedView(null);
    const opened = await (plugins ? plugins.open(id) : dshHostService.workbench.openPreviewTab(viewId, id)).catch(() => false);
    if (!opened) setFailedView(viewId);
    setOpening(null);
  };

  return (
    <div role="group" aria-label={i18nService.t('pluginsTab')} className={compact
      ? 'mt-1 border-t border-border pt-1 first:mt-0 first:border-0 first:pt-0'
      : 'contents'}>
      {visibleTabs.map(tab => (
        <ArtifactToolButton key={tab.id} label={tab.title} disabled={disabled || opening !== null}
          pinned={!compact} onOpen={() => void open(tab.id)}
          onTogglePin={() => {
            const current = pinnedIds ?? selectWorkbenchArtifactTabs(tabs).map(item => item.id);
            onPinChange(toggleToolPin(current, tab.id));
          }}
          icon={opening === tab.id
            ? <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            : <PuzzlePieceIcon className="h-4 w-4 shrink-0 text-secondary" />}
        />
      ))}
      {failedView === viewId && (
        <span role="alert" className="col-span-2 px-2 text-xs text-secondary">{i18nService.t('dshPluginsEmbeddedLoadFailed')}</span>
      )}
    </div>
  );
}
