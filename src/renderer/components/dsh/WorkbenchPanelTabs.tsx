import { PuzzlePieceIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { WorkbenchPlacement, type WorkbenchTab } from '@shared/dshEngine/workbench';
import { useEffect, useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { useMountedWorkbench } from './WorkbenchCommandContext';

const t = (key: string) => i18nService.t(key);
const choices = [
  [WorkbenchPlacement.Beside, 'workbenchPanelBeside'],
  [WorkbenchPlacement.Float, 'workbenchPanelFloat'],
] as const;

// The system picker paints above the Word surface. Keep the trusted editor
// mounted and let the client perform docking within its own bounds.
export function WorkbenchPanelTabs({ sessionId }: { sessionId: string }) {
  const access = useMountedWorkbench(sessionId);
  if (!access?.viewId || !access.tabs?.length) return null;
  return <PanelPicker key={access.viewId} viewId={access.viewId} tabs={access.tabs} />;
}

function PanelPicker({ viewId, tabs }: { viewId: string; tabs: WorkbenchTab[] }) {
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = tabs.find(tab => tab.id === selected);
  useEffect(() => dshHostService.workbench.onPreviewInteraction((id, signal) => {
    if (id === viewId && 'pluginPanelOpen' in signal && !signal.pluginPanelOpen) setSelected(undefined);
  }), [viewId]);
  const open = async (id: string, placement: WorkbenchPlacement) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const opened = await dshHostService.workbench.openPreviewTab(viewId, id, placement).catch(() => false);
    if (opened) setSelected(placement === WorkbenchPlacement.Beside ? id : undefined);
    setFailed(!opened);
    setBusy(false);
  };

  return (
    <div className="non-draggable relative flex shrink-0 items-center gap-1">
      {current && (
        <div className="flex h-7 items-center gap-1 rounded-lg bg-surface-raised pl-2 pr-1 text-xs text-foreground">
          <button type="button" disabled={busy} className="max-w-24 truncate" title={current.title}
            onClick={() => void open(current.id, WorkbenchPlacement.Beside)}>{current.title}</button>
          <button type="button" disabled={busy} aria-label={t('workbenchPanelHide')} title={t('workbenchPanelHide')}
            className="rounded p-0.5 hover:bg-surface-hover" onClick={() => void open(current.id, WorkbenchPlacement.Hide)}>
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <label className="relative grid h-7 w-7 place-items-center rounded-md text-secondary hover:bg-surface-raised hover:text-foreground focus-within:ring-1 focus-within:ring-action"
        title={t('workbenchPanelTools')}>
        <PuzzlePieceIcon className="h-4 w-4" />
        <select className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label={t('workbenchPanelTools')}
          disabled={busy} value="" onChange={event => {
            const value = event.target.value;
            for (const [mode] of choices) {
              const tab = tabs.find(item => value === JSON.stringify([mode, item.id]));
              if (tab) return void open(tab.id, mode);
            }
          }}>
          <option value="" disabled hidden>{t('workbenchPanelTools')}</option>
          {choices.map(([mode, label]) => (
            <optgroup key={mode} label={t(label)}>
              {tabs.map(tab => <option key={tab.id} value={JSON.stringify([mode, tab.id])}>{tab.title}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      {failed && <span role="alert" className="text-xs text-secondary">{t('dshPluginsEmbeddedLoadFailed')}</span>}
    </div>
  );
}
