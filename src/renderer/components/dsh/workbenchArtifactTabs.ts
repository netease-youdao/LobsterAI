import type { WorkbenchTab } from '@shared/dshEngine/workbench';

export const WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT = 2;

// Show the first few plugin tabs outside the overflow menu and move only the
// remaining tabs into the "More tools" menu so visible entries are not repeated.
export function selectWorkbenchArtifactTabs(
  tabs: readonly WorkbenchTab[],
  compact?: boolean,
  pins?: readonly string[],
): WorkbenchTab[] {
  if (!pins) return compact
    ? tabs.slice(WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT)
    : tabs.slice(0, WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT);
  if (compact) return tabs.filter(tab => !pins.includes(tab.id));
  const byId = new Map(tabs.map(tab => [tab.id, tab]));
  return pins.flatMap(id => byId.get(id) ?? []);
}
