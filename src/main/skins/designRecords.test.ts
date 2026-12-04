import path from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { PortraitAsset, PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { MediaPreferenceMode, MediaSelectionMode, MediaSelectionSource } from '../../shared/media/defaultPolicy';
import { DesignWorkflow, SkinAssetSlot, SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import { DesignRecords, portraitOrigin } from './designRecords';
import { SkinWorkflowRegistry } from './skinWorkflowRegistry';

const kitIds = [SkinPackKitId.BuiltIn, CompanionPortrait.KitId];
const kit = (id: string, workflowKind: SkinWorkflowKind): InstalledKitRecord => ({
  id, workflowKind, version: '1', installedAt: 1, skills: null, mcpServers: [], connectors: [],
});
const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });
function setup() {
  const db = new Database(':memory:');
  dbs.push(db);
  const records = new DesignRecords(db);
  const registry = () => new SkinWorkflowRegistry({ records, getParentSessionId: () => null,
    getInstalledKits: () => ({
      [kitIds[0]]: kit(kitIds[0], SkinWorkflowKind.SkinPack),
      [kitIds[1]]: kit(kitIds[1], SkinWorkflowKind.CompanionPortrait),
    }),
  });
  return { records, registry };
}

describe('dual design selection and asset ownership', () => {
  test.each([kitIds, [...kitIds].reverse()])('selection order %s, %s leaves the decision to the first design action', (one, two) => {
    const { registry } = setup();
    const oneSession = registry();
    const prepare = (sessionId: string) => oneSession.prepareTurn({ sessionId, kitIds: [one, two],
      preferredModel: { modelId: 'character-default', displayName: 'Character' }, mediaGenerationEntitled: true,
      mediaSelection: { mode: MediaSelectionMode.Image, imagePreference: MediaPreferenceMode.Inherit, imageModelId: 'usual' } });
    expect(prepare('app')).toMatchObject({ workflowKind: DesignWorkflow.Choose, mediaSelection: { imageModelId: 'usual' } });
    oneSession.bind('app', SkinWorkflowKind.SkinPack);
    const design = oneSession.resolve('app')!.state.designId;
    expect(oneSession.imageSelection('app', PortraitAsset.Concept, prepare('app').mediaSelection)?.imageModelId).toBe('usual');
    expect(registry().resolve('app')?.state).toMatchObject({ designId: design, workflowKind: SkinWorkflowKind.SkinPack });
    const pending = prepare('pet');
    expect(oneSession.imageSelection('pet', PortraitAsset.Concept, pending.mediaSelection)?.imageModelId).toBe('character-default');
    expect(prepare('pet').workflowKind).toBe(SkinWorkflowKind.CompanionPortrait);
    const manual = { mode: MediaSelectionMode.Image, imageSource: MediaSelectionSource.User, imageModelId: 'my-model' };
    expect(oneSession.imageSelection('pet', PortraitSheet.Intro, manual)?.imageDefault).toMatchObject({ modelId: 'my-model', maxOutputsPerTurn: 3 });
    oneSession.finishWorkflow('app');
    expect(prepare('app').workflowKind).toBe(DesignWorkflow.Choose);
    expect(oneSession.resolve('app')?.state.designId).not.toBe(design);
  });

  test('a reviewed revision and its files survive a restart while old concepts, other designs and swapped roles are rejected', () => {
    const { registry, records } = setup();
    const active = registry();
    active.prepareTurn({ sessionId: 'chat', kitIds, mediaGenerationEntitled: true });
    active.bind('chat', SkinWorkflowKind.CompanionPortrait);
    const state = active.resolve('chat')!.state;
    const file = (name: string) => path.resolve(name + '.png');
    state.conceptOrder = { turnId: 'first', callId: 'one' };
    records.record(portraitOrigin(state, PortraitAsset.Concept), 'task1', [{ filePath: file('orange') }]);
    state.conceptOrder = { turnId: 'revision', callId: 'two' };
    state.approvedConcept = file('mint');
    state.reviewing = true;
    active.save('chat');
    const restored = registry().resolve('chat')!.state;
    expect(restored.reviewing).toBeUndefined();
    expect(restored.approvedConcept).toBe(file('mint'));
    const concept = portraitOrigin(restored, PortraitAsset.Concept);
    const intro = portraitOrigin(restored, PortraitSheet.Intro);
    const travel = portraitOrigin(restored, PortraitSheet.Travel);
    records.record(concept, 'task2', [{ filePath: file('mint') }]);
    records.record(intro, 'task3', [{ filePath: file('wave') }]);
    records.record(travel, 'task4', [{ filePath: file('run') }]);
    records.record(travel, 'task4', [{ filePath: file('run') }]);
    records.record({ ...concept, designId: 'earlier', workflow: SkinWorkflowKind.SkinPack, role: SkinAssetSlot.WorkspaceBackdrop }, 'task0', [{ filePath: file('wallpaper') }]);
    for (const wrong of ['orange', 'wallpaper', 'wave']) expect(() => records.require(concept, file(wrong))).toThrow(file('mint'));
    expect(() => records.require(travel, file('wave'))).toThrow(file('run'));
    expect(records.require(travel, pathToFileURL(file('run')).href)).toBe(file('run'));
    expect(() => records.require(intro, 'file:')).toThrow(file('wave'));
  });
});
