import { describe, expect, test } from 'vitest';

import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import { FiberPhase, pluginHealth } from './pluginHealth';

const row = { entryId: 'plugin:abc', moduleName: 'test', rowId: 'abc' };
const bundle = { enabled: true, rows: [row] };

describe('plugin health', () => {
  test('recognizes apply failures and never guesses from registration alone', () => {
    expect(pluginHealth(bundle)).toEqual({ health: DshPluginHealth.Unverified, activeRowCount: 0 });
    expect(pluginHealth(bundle, { entries: [{ ...row, fiberPhase: FiberPhase.Failed }] }))
      .toEqual({ health: DshPluginHealth.Failed, activeRowCount: 0 });
    expect(pluginHealth(bundle, { entries: [{ ...row, moduleName: 'another', fiberPhase: FiberPhase.Active }] }).health)
      .toBe(DshPluginHealth.Unverified);
    expect(pluginHealth({ ...bundle, rows: [], error: { code: 'bad', diagnostic: 'private' } }))
      .toEqual({ health: DshPluginHealth.Failed, activeRowCount: 0 });
  });
  test('keeps preset scope, pending rows and explicit disable separate', () => {
    const active = { ...row, entryId: row.rowId, fiberPhase: FiberPhase.Active };
    const inventory = { entries: [], agentPresets: [{ rows: [active] }] };
    expect(pluginHealth(bundle, inventory).health).toBe(DshPluginHealth.Running);
    expect(pluginHealth({ ...bundle, enabled: false }, inventory).health).toBe(DshPluginHealth.Disabled);
    expect(pluginHealth(bundle, { entries: [{ ...row, fiberPhase: FiberPhase.Loading }] }).health)
      .toBe(DshPluginHealth.Starting);
    expect(pluginHealth(bundle, { ...inventory, agentPresets: [
      ...inventory.agentPresets, { rows: [{ ...active, fiberPhase: FiberPhase.Failed }] },
    ] }).health).toBe(DshPluginHealth.Partial);
  });
});
