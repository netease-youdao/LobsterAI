import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import type { DshPluginBundleInfo, DshPluginInventory } from './dshTypertClient';

export const FiberPhase = {
  Active: 'active', Failed: 'failed', Loading: 'loading', Pending: 'pending',
} as const;

/** A loader entry survives a failed apply(). Never infer liveness from its ID. */
export function pluginHealth(
  bundle: Pick<DshPluginBundleInfo, 'rows' | 'enabled' | 'error'>,
  inventory?: DshPluginInventory,
): { health: DshPluginHealth; activeRowCount: number } {
  if (!bundle.enabled) return { health: DshPluginHealth.Disabled, activeRowCount: 0 };
  const entries = Array.isArray(inventory?.entries) ? inventory.entries : [];
  const presets = inventory?.agentPresets?.flatMap(preset => preset.rows) ?? [];
  let activeRowCount = 0;
  let failed = !!bundle.error;
  let starting = false;
  for (const row of bundle.rows) {
    const global = row.entryId && entries.find(entry => entry.entryId === row.entryId && entry.moduleName === row.moduleName);
    const matched = global ? [global] : presets.filter(entry => entry.entryId === row.rowId && entry.moduleName === row.moduleName);
    const phases = matched.filter(entry => entry.enabled !== false).map(entry => entry.fiberPhase);
    if (phases.includes(FiberPhase.Active)) activeRowCount++;
    failed ||= phases.includes(FiberPhase.Failed);
    starting ||= phases.includes(FiberPhase.Loading) || phases.includes(FiberPhase.Pending);
  }
  if (failed) return { health: activeRowCount ? DshPluginHealth.Partial : DshPluginHealth.Failed, activeRowCount };
  if (starting) return { health: DshPluginHealth.Starting, activeRowCount };
  return {
    health: activeRowCount > 0 && activeRowCount === bundle.rows.length
      ? DshPluginHealth.Running : DshPluginHealth.Unverified,
    activeRowCount,
  };
}
