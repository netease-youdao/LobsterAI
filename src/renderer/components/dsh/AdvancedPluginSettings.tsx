import { AdjustmentsHorizontalIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import { DSH_DELEGATE_MAX_DEPTH, DshAdvancedPluginPanel } from '../../../shared/dshEngine/hostConstants';
import { DshEmbeddedPluginView } from './DshEmbeddedPluginView';
import type { getAdvancedPluginPanels } from './pluginViewModel';

// Leave room for the original Save button, with inner scrolling for smaller
// windows and for the expandable list of allowed subagent models.
const panelHeights = {
  [DshAdvancedPluginPanel.Subagent]: 'h-[min(55vh,440px)]',
  [DshAdvancedPluginPanel.AgentLoop]: 'h-[min(40vh,210px)]',
  [DshAdvancedPluginPanel.Shell]: 'h-[min(45vh,310px)]',
};

export function AdvancedPluginSettings({ panels }: { panels: ReturnType<typeof getAdvancedPluginPanels> }) {
  const t = (key: string) => i18nService.t(key);
  const [selected, setSelected] = useState<DshAdvancedPluginPanel>(DshAdvancedPluginPanel.Subagent);
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLElement>(null);
  const contentId = useId();
  const active = panels.find(panel => panel.panelId === selected) ?? panels[0];
  useLayoutEffect(() => {
    if (open) card.current?.scrollIntoView({ block: 'nearest' });
  }, [active?.panelId, open]);
  if (!active) return null;

  return (
    <section ref={card} className="overflow-hidden rounded-2xl border border-border bg-surface" data-advanced-plugin-settings>
      <button
        type="button"
        aria-label={t('advancedSettings')}
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-surface-raised"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-muted text-primary">
          <AdjustmentsHorizontalIcon className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">{t('advancedSettings')}</span>
          {!open && <span className="mt-0.5 block truncate text-xs leading-5 text-secondary">
            {panels.map(panel => panel.title).join(' · ')}
          </span>}
        </span>
        <ChevronDownIcon className={`h-4 w-4 text-secondary transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div id={contentId} hidden={!open}>
        {open && <>
          <div role="group" aria-label={t('advancedSettings')} className="mx-4 mb-3 flex rounded-lg bg-surface-raised p-1">
            {panels.map(panel => (
              <button
                key={panel.panelId}
                type="button"
                aria-pressed={panel === active}
                onClick={() => setSelected(panel.panelId)}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${panel === active
                  ? 'bg-surface text-foreground shadow-sm' : 'text-secondary hover:text-foreground'}`}
              >
                {panel.title}
              </button>
            ))}
          </div>
          {active.panelId === DshAdvancedPluginPanel.Subagent && (
            <p className="mx-5 mb-2 text-xs leading-5 text-secondary">
              {t('dshSubagentSettingsHint').replace('{depth}', String(DSH_DELEGATE_MAX_DEPTH))}
            </p>
          )}
          <div className={`border-t border-border ${panelHeights[active.panelId]}`}>
            <DshEmbeddedPluginView plugin={active} settingsOnly />
          </div>
        </>}
      </div>
    </section>
  );
}
