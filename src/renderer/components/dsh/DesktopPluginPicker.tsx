import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { type DesktopPlugin, type DesktopPluginList, DesktopPluginSource } from '../../../shared/dshEngine/desktopPlugins';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';

const t = (key: string) => i18nService.t(key);

function pluginSource(plugin: DesktopPlugin) {
  switch (plugin.source) {
    case DesktopPluginSource.Directory: return t('dshPluginsSourceLocal');
    case DesktopPluginSource.GitHub: return plugin.spec?.slice(0, -32);
    case DesktopPluginSource.Registry: return t('dshPluginsSourceRegistry');
    default: return t('dshDesktopUnresolved');
  }
}

export function DesktopPluginPicker({ select }: { select: (plugin: DesktopPlugin, spec: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [list, setList] = useState<DesktopPluginList>();
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setExpanded(!expanded);
    if (expanded) return;
    setBusy(true);
    try {
      setList(await dshHostService.listDesktopPlugins());
    } catch {
      setList({ ok: false, plugins: [] });
    } finally {
      setBusy(false);
    }
  };
  const pick = async (plugin: DesktopPlugin) => {
    if (plugin.source !== DesktopPluginSource.Directory) {
      if (plugin.spec) select(plugin, plugin.spec);
      return;
    }
    setBusy(true);
    try {
      const result = await dshHostService.pickLocalPluginDir();
      if (result.ok && !result.canceled && result.path) select(plugin, result.path);
    } catch {
      setList({ ok: false, plugins: [] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 text-xs text-secondary">
      <button type="button" onClick={() => void toggle()} disabled={busy} aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 font-medium hover:text-foreground disabled:opacity-60">
        <ChevronDownIcon className={`h-3.5 w-3.5 ${expanded ? 'rotate-180' : ''}`} />
        {t('dshDesktopChoose')}
      </button>
      {expanded && (
        <div className="rounded-xl border border-border bg-background px-3">
          <p role="status" className="py-2 leading-relaxed">
            {t(busy ? 'dshPluginsChecking' : !list?.ok ? 'dshDesktopFailed'
              : list.plugins.length ? 'dshDesktopExplain' : 'dshDesktopEmpty')}
          </p>
          {list?.plugins.map(plugin => {
            const local = plugin.source === DesktopPluginSource.Directory;
            const selectable = !plugin.installed && (local || !!plugin.spec);
            return (
              <div key={plugin.name} className="flex items-center gap-3 border-t border-border py-2">
                <div className="min-w-0 flex-1 space-y-1 break-all">
                  <div className="font-medium text-foreground">{plugin.name} {plugin.version}</div>
                  <div>{pluginSource(plugin)}</div>
                  {plugin.declaredDsh && <div>{t('dshDesktopDeclared').replace('{version}', plugin.declaredDsh)}</div>}
                </div>
                {plugin.installed && <span>{t('dshDesktopInstalled')}</span>}
                {selectable && <button type="button" disabled={busy} onClick={() => void pick(plugin)}
                  className="shrink-0 rounded-lg border border-border bg-surface px-2 py-1 hover:bg-surface-raised">
                  {t(local ? 'dshPluginsBrowseDir' : 'dshDesktopSelect')}
                </button>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
