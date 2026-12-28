import { DshPluginHealth, DshPluginPanelKind, DshPluginSurface } from '../../../shared/dshEngine/hostConstants';
import { type DshPluginPanel, PluginSlotKind, type RuntimePluginSlot } from '../../../shared/dshEngine/pluginSlots';
import type { DshPluginSessionCapabilities, SessionExtensionLocale } from '../../../shared/dshEngine/sessionExtensions';

interface PluginOwner {
  name: string;
  modules?: readonly string[];
  enabled: boolean;
  managed: boolean;
  health?: DshPluginHealth;
  surface?: DshPluginSurface;
}

export interface PluginUi {
  catalogPending?: boolean;
  panelModule?: string;
  panels?: DshPluginPanel[];
  panelId?: string;
  panelKind?: DshPluginPanelKind;
  sessionCapabilities?: DshPluginSessionCapabilities;
}

function priority(panel: DshPluginPanel): number {
  if (panel.sidebar) return 0;
  if (panel.panelKind === DshPluginPanelKind.Main) return 1;
  return panel.panelKind === DshPluginPanelKind.PluginsTab ? 2 : 3;
}

// DSH's Loader stamps entry.module on the winning slot registration. As in
// the native plugin manager, associate row modules first, then bundle names.
// Never use a sidebar id, localized label or a prefix match as package identity.
export function projectPluginSlots<T extends PluginOwner>(
  plugins: readonly T[], slots: readonly RuntimePluginSlot[], locale?: SessionExtensionLocale,
): (T & PluginUi)[] {
  const owners = new Map<string, T | null>();
  const register = (module: string, plugin: T) => {
    const prior = owners.get(module);
    owners.set(module, prior === undefined || prior === plugin ? plugin : null);
  };
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.health === DshPluginHealth.Failed || !plugin.modules) continue;
    for (const name of plugin.modules) {
      // Mirror the DSH client Loader's package/client alias, never arbitrary subpaths.
      register(name.replace(/^((?:@[^/]+\/)?[^@/]+)\/client$/, '$1'), plugin);
    }
  }
  for (const plugin of plugins) {
    if (plugin.modules && plugin.enabled && plugin.health !== DshPluginHealth.Failed && !owners.has(plugin.name)) {
      register(plugin.name, plugin);
    }
  }

  const byPlugin = new Map<T, PluginUi>();
  for (const { module, kind, id, sidebar, label, order } of slots) {
    const plugin = owners.get(module);
    if (!plugin || plugin.managed) continue;
    const ui = byPlugin.get(plugin) ?? {};
    byPlugin.set(plugin, ui);
    if (kind === PluginSlotKind.Main || kind === PluginSlotKind.SettingsSection || kind === PluginSlotKind.PluginsTab) {
      (ui.panels ??= []).push({ panelModule: module, panelId: id, panelKind: kind, sidebar, label, order });
      continue;
    }
    const caps = ui.sessionCapabilities ??= {};
    const localized = label && locale ? { [locale]: label } : undefined;
    if (kind === PluginSlotKind.ConversationView) {
      (caps.conversationViews ??= []).push({ id, label: localized, order });
    } else if (kind === PluginSlotKind.RightSidebarTab) {
      (caps.rightSidebarTabs ??= []).push({ id, label: localized });
    } else if (kind === PluginSlotKind.HeaderActionGroup) {
      caps.hasHeaderActions = true;
    } else {
      caps.hasWorkbenchFeatures = true;
    }
  }
  return plugins.map(plugin => {
    const ui = byPlugin.get(plugin);
    if (!ui) return plugin;
    const first = ui.panels?.sort((a, b) => priority(a) - priority(b) || (a.order ?? 0) - (b.order ?? 0))[0];
    return {
      ...plugin, ...ui,
      ...(first ? { panelId: first.panelId, panelKind: first.panelKind, panelModule: first.panelModule } : {}),
      isThemePlugin: false,
      surface: plugin.surface === DshPluginSurface.WebOnly ? DshPluginSurface.WebOnly : DshPluginSurface.Hybrid,
    };
  });
}
