import { describe, expect, test, vi } from 'vitest';

import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { MediaPreferenceMode, MediaSelectionMode } from '../../shared/media/defaultPolicy';
import { SkinToolAction, SkinToolName, SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import { buildDshMediaTurnInstruction } from '../libs/dsh/dshMediaGenerationTool';
import { applyMediaDefaultParameters, MediaDefaultImageBudget } from '../mediaDefaultExecution';
import { SkinMediaBridge } from '../skins/skinMediaBridge';
import { buildInstalledSkinPackKitRecord } from '../skins/skinPackKit';
import type { SkinStore } from '../skins/skinStore';
import { SkinWorkflowRegistry } from '../skins/skinWorkflowRegistry';
import { installedCompanionPortraitKit } from './companionPortraitKit';

describe('companion portrait workflow', () => {
  const image = { mode: MediaSelectionMode.Image, imageModelId: 'selected-image-model' };
  const reference = { token: '@image1', mediaType: 'image' as const, index: 1, fileId: 'id', fileName: 'ref.png', mimeType: 'image/png' };

  test('guides three referenced action sheets using the selected model and respects image off', () => {
    const instruction = buildDshMediaTurnInstruction(image, [reference], SkinWorkflowKind.CompanionPortrait);
    for (const text of [image.imageModelId, reference.token, 'n=1', '4:3', 'actionSheets', 'travel', 'reactions', SkinToolName.Manage, SkinToolAction.SaveCompanionPortrait]) {
      expect(instruction).toContain(text);
    }
    expect(instruction).not.toContain(SkinToolAction.CreateDraft);
    const off = buildDshMediaTurnInstruction({ ...image, imagePreference: MediaPreferenceMode.Off }, [], SkinWorkflowKind.CompanionPortrait);
    expect(off).not.toContain(SkinToolName.Manage);
    expect(off).not.toContain('lobsterai_image_generate');
  });

  test('allows one order per sheet and asks before a fourth even with a manually selected model', () => {
    const registry = new SkinWorkflowRegistry({
      getInstalledKits: () => ({ [CompanionPortrait.KitId]: installedCompanionPortraitKit() }),
      getParentSessionId: () => null,
    });
    const input = { sessionId: 'portrait', kitIds: [CompanionPortrait.KitId], mediaGenerationEntitled: true, mediaSelection: image };
    const defaults = registry.prepareTurn(input).mediaSelection?.imageDefault;
    expect(defaults?.modelId).toBe(image.imageModelId);
    expect(applyMediaDefaultParameters({ n: 3 }, defaults, 'image').n).toBe(1);
    const budget = new MediaDefaultImageBudget();
    expect(budget.needsConfirmation(defaults, 'first')).toBe(false);
    expect(budget.needsConfirmation(defaults, 'travel')).toBe(false);
    expect(budget.needsConfirmation(defaults, 'reactions')).toBe(false);
    expect(budget.needsConfirmation(defaults, 'reactions')).toBe(false);
    expect(budget.needsConfirmation(defaults, 'retouch')).toBe(true);
    expect(budget.needsConfirmation(registry.prepareTurn(input).mediaSelection?.imageDefault, 'new-turn')).toBe(false);
  });

  test('saves only from the selected portrait kit, handles a retry, and closes the workflow after saving', async () => {
    const registry = new SkinWorkflowRegistry({
      getInstalledKits: () => ({
        [CompanionPortrait.KitId]: installedCompanionPortraitKit(),
        [SkinPackKitId.BuiltIn]: buildInstalledSkinPackKitRecord(),
      }),
      getParentSessionId: id => id === 'child' ? 'portrait' : null,
    });
    const context = (sessionKey: string) => ({ sessionKey, toolCallId: 'tool-1' });
    const save = vi.fn(async (_sessionId: string, _args: Record<string, unknown>, current: () => boolean) => {
      expect(current()).toBe(true);
      return { id: 'portrait-result', applied: false };
    });
    const bridge = new SkinMediaBridge({
      store: {} as SkinStore, workflowRegistry: registry,
      resolveSessionId: key => key, resolveMediaSelection: () => image, saveCompanionPortrait: save,
    });
    const args = { action: SkinToolAction.SaveCompanionPortrait, name: 'Luna', sourcePath: 'file', apply: false };
    await bridge.handleToolRequest({ context: context('ordinary'), args });
    registry.prepareTurn({ sessionId: 'theme', kitIds: [SkinPackKitId.BuiltIn], mediaGenerationEntitled: true });
    await bridge.handleToolRequest({ context: context('theme'), args });
    expect(save).not.toHaveBeenCalled();

    const defaults = { enabled: true as const, modelId: 'selected-image-model', modelName: 'Image', params: { n: 1 }, maxOutputsPerTurn: 2 };
    const turn = registry.prepareTurn({ sessionId: 'portrait', kitIds: [CompanionPortrait.KitId],
      mediaGenerationEntitled: true, mediaSelection: { ...image, imageDefault: defaults } });
    expect(turn.mediaSelection?.imageDefault?.maxOutputsPerTurn).toBe(3);
    expect(defaults.maxOutputsPerTurn).toBe(2);
    expect((await bridge.handleToolRequest({ context: context('child'), args: { action: SkinToolAction.CreateDraft } })).isError).toBe(true);
    save.mockRejectedValueOnce(new Error('missing generated file'));
    expect((await bridge.handleToolRequest({ context: context('child'), args })).isError).toBe(true);
    registry.handleRuntimeComplete('portrait');
    const result = await bridge.handleToolRequest({ context: context('child'), args });
    expect(result.details).toEqual({ portraitId: 'portrait-result', applied: false });
    expect(save).toHaveBeenLastCalledWith('portrait', args, expect.any(Function), undefined);
    expect(registry.resolve('child')).toBeUndefined();
    expect(registry.resolve('theme')?.state.workflowKind).toBe(SkinWorkflowKind.SkinPack);
  });
});
