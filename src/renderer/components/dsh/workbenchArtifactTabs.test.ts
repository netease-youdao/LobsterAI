import type { WorkbenchTab } from '@shared/dshEngine/workbench';
import { describe, expect, test } from 'vitest';

import {
  selectWorkbenchArtifactTabs,
  WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT,
} from './workbenchArtifactTabs';

const makeTabs = (count: number): WorkbenchTab[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `plugin-${index + 1}`,
    title: `Plugin ${index + 1}`,
  }));

describe('selectWorkbenchArtifactTabs', () => {
  test('returns empty lists when no plugin tabs are registered', () => {
    expect(selectWorkbenchArtifactTabs([], false)).toEqual([]);
    expect(selectWorkbenchArtifactTabs([], true)).toEqual([]);
  });

  test('does not repeat outside plugin tabs in the overflow menu when at or below the primary limit', () => {
    const oneTab = makeTabs(1);
    expect(selectWorkbenchArtifactTabs(oneTab, false)).toEqual(oneTab);
    expect(selectWorkbenchArtifactTabs(oneTab, true)).toEqual([]);

    const primaryLimitTabs = makeTabs(WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT);
    expect(selectWorkbenchArtifactTabs(primaryLimitTabs, false)).toEqual(primaryLimitTabs);
    expect(selectWorkbenchArtifactTabs(primaryLimitTabs, true)).toEqual([]);
  });

  test('places only overflow plugin tabs in the compact menu without overlap', () => {
    const tabs = makeTabs(WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT + 2);
    const primary = selectWorkbenchArtifactTabs(tabs, false);
    const overflow = selectWorkbenchArtifactTabs(tabs, true);

    expect(primary).toEqual(tabs.slice(0, WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT));
    expect(overflow).toEqual(tabs.slice(WORKBENCH_ARTIFACT_PRIMARY_TAB_LIMIT));
    expect([...primary, ...overflow]).toEqual(tabs);
  });
});

test('explicit plugin pins survive reordering, temporary removal and changing labels', () => {
  const [a, b, c] = makeTabs(3);
  const pins = [c.id, a.id];
  const renamed = { ...a, title: 'Renamed' };
  expect(selectWorkbenchArtifactTabs([b, renamed], false, pins)).toEqual([renamed]);
  expect(selectWorkbenchArtifactTabs([b, renamed, c], false, pins)).toEqual([c, renamed]);
  expect(selectWorkbenchArtifactTabs([a, b, c], true, pins)).toEqual([b]);
  expect(selectWorkbenchArtifactTabs([a, b, c], false, [])).toEqual([]);
  expect(selectWorkbenchArtifactTabs([a, b, c], true, [])).toEqual([a, b, c]);
});
