import { AgentModelSelectionMode, AgentSource } from '@shared/agent/constants';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { pptCatalogFixture } from '../../../tests/fixtures/pptCreation';
import { makeStagedAttachmentPath, StagedAttachmentKind } from '../../shared/attachments/constants';
import { ModelPresetId } from '../../shared/modelPresets/constants';
import { PptCreation, PptCreationError, PptExampleMode, PptWorkflow } from '../../shared/pptCreation/constants';
import { MaterialRole } from '../../shared/pptCreation/materials';
import { store } from '../store';
import { selectHomeDirectory } from '../store/selectors/homeDirectory';
import { setAgents, setCurrentAgentId } from '../store/slices/agentSlice';
import { invalidateAuthAccountContext } from '../store/slices/authSlice';
import { clearCurrentSession, clearDraftAttachments, setDraftAttachments, setDraftCollaborationMode, setDraftPrompt, setDraftSkillIds } from '../store/slices/coworkSlice';
import { setActiveKitIds } from '../store/slices/kitSlice';
import { clearAgentSelectedModel, setSelectedModel, setServerModels } from '../store/slices/modelSlice';
import { setActiveSkillIds } from '../store/slices/skillSlice';
import type { Agent } from '../types/agent';
import { CoworkCollaborationMode } from '../types/cowork';
import { prepareCoworkPromptPayload } from './coworkPromptPayload';
import { captureImageCreationDraft } from './imageCreationDraft';
import { modelPresetToModel } from './modelPresets';
import { type PptDraftOptions, preparePptCreationDraft, restorePptCreationDraft } from './pptCreationDraft';
import { prepareExpertAnalytics } from './usageAnalytics';

vi.mock('./cowork', () => ({ coworkService: { clearSession: () => store.dispatch(clearCurrentSession()) } }));
vi.mock('./usageAnalytics', () => ({ prepareExpertAnalytics: vi.fn(), resetDraftAnalytics: vi.fn() }));
const expert: Agent = {
  id: 'ppt-expert', name: 'PPT expert', description: '', systemPrompt: 'User-customized expert instructions', identity: '',
  model: '', thinkingLevel: '', workingDirectory: '', icon: '', skillIds: ['pptx', 'xlsx'],
  subagentAllowAgentIds: [], enabled: true, pinned: false, isDefault: false, source: AgentSource.Preset,
  presetId: 'powerpoint-deck-builder', createdAt: 1, updatedAt: 1,
};
const addPreset = vi.fn(), getAsset = vi.fn(), saveInlineFile = vi.fn(), setPreference = vi.fn();
const key = PptCreation.HomeDraft;
const fast = modelPresetToModel({ presetId: ModelPresetId.Balanced, costMultiplier: 0.5, accessible: true, supportsImage: true });
const flagship = modelPresetToModel({ presetId: ModelPresetId.Ultimate, costMultiplier: 2, accessible: true, supportsImage: true });
const options = (): PptDraftOptions => ({ prompt: 'Build my presentation', mode: PptExampleMode.Guided,
  workflow: PptWorkflow.Outline, useDemo: true, files: [] });
beforeEach(() => {
  vi.stubGlobal('window', { electron: { agents: { addPreset }, pptCreation: { getAsset }, dialog: { saveInlineFile }, modelPresets: { setPreference } } });
  addPreset.mockReset().mockResolvedValue(expert);
  setPreference.mockReset().mockResolvedValue({ success: true });
  getAsset.mockReset().mockResolvedValue({ name: 'quarterly.csv', mimeType: 'text/csv', base64Data: 'cXVhcnRlcg==' });
  saveInlineFile.mockReset().mockResolvedValue({ success: true, path: '/task-materials/quarterly.csv' });
  vi.mocked(prepareExpertAnalytics).mockClear();
  store.dispatch(clearCurrentSession()); store.dispatch(setAgents([])); store.dispatch(setCurrentAgentId('main'));
  store.dispatch(setServerModels([fast, flagship])); store.dispatch(clearAgentSelectedModel(expert.id));
  store.dispatch(setDraftPrompt({ sessionId: key, draft: 'Unfinished user draft' }));
  store.dispatch(setDraftAttachments({ draftKey: key, attachments: [{ path: '/original/notes.txt', name: 'notes.txt' }] }));
  store.dispatch(setDraftSkillIds({ draftKey: key, skillIds: ['previous-skill'], inheritedSkillIds: [] }));
  store.dispatch(setActiveKitIds(['previous-kit'])); store.dispatch(setActiveSkillIds(['previous-skill']));
  store.dispatch(setDraftCollaborationMode({ draftKey: key, mode: CoworkCollaborationMode.Default }));
});
afterEach(() => vi.unstubAllGlobals());

test('the project follows the draft and staged files only, never replacing an expert default', async () => {
  const catalog = pptCatalogFixture();
  const owner = { ...expert, id: 'main', workingDirectory: '/conference' };
  store.dispatch(setAgents([owner]));
  addPreset.mockResolvedValue({ ...expert, workingDirectory: '/expert' });
  const draft = { ...options(), project: owner.workingDirectory };
  const backup = await preparePptCreationDraft(catalog, catalog.examples[0], draft, () => true);
  expect(saveInlineFile).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/conference' }));
  expect(store.getState().agent.currentAgentId).toBe(expert.id);
  expect(selectHomeDirectory(store.getState())).toBe('/conference');
  store.dispatch(clearDraftAttachments('unrelated-session'));
  expect(selectHomeDirectory(store.getState())).toBe('/conference');
  store.dispatch(clearDraftAttachments(key));
  expect(selectHomeDirectory(store.getState())).toBe('/expert');
  expect(restorePptCreationDraft(backup!)).toBe(true);
  expect(selectHomeDirectory(store.getState())).toBe('/conference');
  await preparePptCreationDraft(catalog, catalog.examples[0], draft, () => true);
  store.dispatch(setCurrentAgentId(owner.id));
  store.dispatch(setCurrentAgentId(expert.id));
  expect(selectHomeDirectory(store.getState())).toBe('/expert');
});

test('changing the project during preparation cancels the draft before writing an attachment', async () => {
  const catalog = pptCatalogFixture();
  store.dispatch(setAgents([{ ...expert, id: 'main', workingDirectory: '/first' }]));
  getAsset.mockImplementationOnce(async () => {
    store.dispatch(setAgents([{ ...expert, id: 'main', workingDirectory: '/second' }]));
    return { name: 'file.csv', base64Data: 'eA==' };
  });
  expect(await preparePptCreationDraft(catalog, catalog.examples[0], { ...options(), project: '/first' }, () => true)).toBeNull();
  expect(saveInlineFile).not.toHaveBeenCalled();
  expect(selectHomeDirectory(store.getState())).toBe('/second');
});

test('prepares a planning draft without submitting, preserves attachments and can restore the old draft', async () => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  const sessions = store.getState().cowork.sessions;
  const backup = await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true);
  expect(backup).toMatchObject(before); expect(store.getState().cowork.sessions).toEqual(sessions);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(fast);
  expect(store.getState().cowork.currentSessionId).toBeNull();
  expect(store.getState().cowork.draftAttachments[key].map(file => file.path)).toEqual(['/original/notes.txt', '/task-materials/quarterly.csv']);
  expect(store.getState().cowork.draftCollaborationModes[key]).toBe(CoworkCollaborationMode.Plan);
  expect(prepareExpertAnalytics).toHaveBeenCalledWith(expert.id, catalog.expertPresetId, expect.objectContaining({
    exampleId: catalog.examples[0].id, exampleMode: PptExampleMode.Guided, exampleWorkflow: PptWorkflow.Outline, catalogVersion: catalog.version,
  }));
  expect(restorePptCreationDraft(backup!)).toBe(true); expect(captureImageCreationDraft()).toEqual(before);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toBeUndefined();
});
test('a download or staging failure leaves the original draft intact', async () => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  getAsset.mockRejectedValueOnce(new Error('Checksum mismatch'));
  await expect(preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).rejects.toThrow('Checksum');
  expect(captureImageCreationDraft()).toEqual(before);
  saveInlineFile.mockResolvedValueOnce({ success: false });
  await expect(preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).rejects.toThrow('staged');
  expect(captureImageCreationDraft()).toEqual(before);
});
test('existing attachments and automatic example materials count toward the limit before any preparation', async () => {
  const catalog = pptCatalogFixture();
  store.dispatch(setDraftAttachments({ draftKey: key, attachments: Array.from({ length: PptCreation.MaxAttachments }, (_, index) => ({
    path: `/original/note-${index}.txt`, name: `note-${index}.txt`,
  })) }));
  const before = captureImageCreationDraft();
  await expect(preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).rejects.toThrow('Invalid PPT draft');
  expect(addPreset).not.toHaveBeenCalled();
  expect(getAsset).not.toHaveBeenCalled();
  expect(saveInlineFile).not.toHaveBeenCalled();
  expect(captureImageCreationDraft()).toEqual(before);
});
test('a newer user edit wins over an asynchronous material preparation', async () => {
  const catalog = pptCatalogFixture();
  getAsset.mockImplementationOnce(async () => {
    store.dispatch(setDraftPrompt({ sessionId: key, draft: 'My newer draft' }));
    return { name: 'quarterly.csv', mimeType: 'text/csv', base64Data: 'cXVhcnRlcg==' };
  });
  expect(await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).toBeNull();
  expect(store.getState().cowork.draftPrompts[key]).toBe('My newer draft');
  expect(store.getState().agent.currentAgentId).toBe('main');
});
test('account changes invalidate both in-flight preparation and an earlier restore', async () => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  getAsset.mockImplementationOnce(async () => {
    store.dispatch(invalidateAuthAccountContext());
    return { name: 'quarterly.csv', mimeType: 'text/csv', base64Data: 'cXVhcnRlcg==' };
  });
  expect(await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).toBeNull();
  expect(saveInlineFile).not.toHaveBeenCalled();
  expect(restorePptCreationDraft(before)).toBe(false);
});

test('uses the current configured preset and restores the previous expert selection', async () => {
  const catalog = pptCatalogFixture();
  store.dispatch(setSelectedModel({ agentId: expert.id, model: flagship }));
  const backup = await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(fast);
  expect(restorePptCreationDraft(backup!)).toBe(true);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(flagship);
  catalog.recommendedModelPreset = ModelPresetId.Ultimate;
  await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(flagship);
});

test('repeated examples tolerate inherited model cleanup and still apply the configured recommendation', async () => {
  const catalog = pptCatalogFixture();
  addPreset.mockResolvedValue({ ...expert, modelSelectionMode: AgentModelSelectionMode.Inherit });
  const first = await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true);
  expect(first).not.toBeNull();
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(fast);

  catalog.recommendedModelPreset = ModelPresetId.Ultimate;
  const second = await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true);
  expect(second).not.toBeNull();
  expect(setPreference).toHaveBeenLastCalledWith(expert.id, null);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(flagship);
  expect(restorePptCreationDraft(second!)).toBe(true);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(fast);
});

test.each([{ accessible: false }, { busy: true }])('an unavailable recommendation never silently uses a different model: %j', async restriction => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  store.dispatch(setServerModels([{ ...fast, ...restriction }, flagship]));
  await expect(preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).rejects.toThrow(PptCreationError.ModelUnavailable);
  expect(captureImageCreationDraft()).toEqual(before);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toBeUndefined();
});

test.each([AgentModelSelectionMode.Explicit, AgentModelSelectionMode.Inherit])('a user model change during material preparation is not overwritten in %s mode', async modelSelectionMode => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  addPreset.mockResolvedValue({ ...expert, modelSelectionMode });
  getAsset.mockImplementationOnce(async () => {
    store.dispatch(setSelectedModel({ agentId: expert.id, model: flagship }));
    return { name: 'quarterly.csv', mimeType: 'text/csv', base64Data: 'cXVhcnRlcg==' };
  });
  expect(await preparePptCreationDraft(catalog, catalog.examples[0], options(), () => true)).toBeNull();
  expect(captureImageCreationDraft()).toEqual(before);
  expect(store.getState().model.selectedModelByAgent[expert.id]).toEqual(flagship);
});

test('stages local pictures alongside data and restores the previous attachments on cancellation', async () => {
  const catalog = pptCatalogFixture(), before = captureImageCreationDraft();
  const files = [
    { name: 'scene.JPEG', mimeType: 'image/jpeg', base64Data: '/9j/' },
    { name: 'orders.csv', mimeType: 'text/csv', base64Data: 'YQ==' },
  ];
  saveInlineFile.mockImplementation(async ({ fileName }) => ({ success: true, path: '/task-materials/' + fileName }));
  const draft = await preparePptCreationDraft(catalog, catalog.examples[0], { ...options(), files, useDemo: false }, () => true);
  expect(getAsset).not.toHaveBeenCalled();
  expect(store.getState().cowork.draftAttachments[key].slice(-2)).toMatchObject([
    { name: files[0].name, isImage: true }, { name: files[1].name, isImage: false },
  ]);
  expect(restorePptCreationDraft(draft!)).toBe(true);
  expect(captureImageCreationDraft()).toEqual(before);
});

test('keeps approved artwork out of vision inputs without changing a visual reference or the restorable original', async () => {
  const catalog = pptCatalogFixture();
  const stageId = '522ae22b-ec37-45be-85db-15b68eda78bc';
  const stagedPath = makeStagedAttachmentPath(stageId);
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const original = [
    { path: '/local/source.jpg', name: 'source.jpg', isImage: true, dataUrl: image },
    { path: stagedPath, stageId, name: 'existing.png', isImage: true, dataUrl: image },
  ];
  store.dispatch(setDraftAttachments({ draftKey: key, attachments: original }));
  const files = [
    { name: 'placed.jpg', mimeType: 'image/jpeg', base64Data: '/9j/', role: MaterialRole.Illustration },
    { name: 'look.png', mimeType: 'image/png', base64Data: 'iVBORw0KGgo=', role: MaterialRole.Style },
    { name: 'report.pptstyle.json', mimeType: 'application/json', base64Data: 'e30=', role: MaterialRole.SavedStyle },
  ];
  saveInlineFile.mockImplementation(async ({ fileName }) => ({
    success: true, path: '/task/' + fileName.replace(/(\.[^.]+)$/, '-123$1'),
  }));
  const draft = await preparePptCreationDraft(catalog, catalog.examples[0], {
    ...options(), useDemo: false, files, illustrationPaths: original.map(x => x.path),
  }, () => true);
  const attachments = store.getState().cowork.draftAttachments[key];
  const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: image }));
  const result = await prepareCoworkPromptPayload({
    basePrompt: 'Use saved style', attachments, selectedTextSnippets: [], modelSupportsImage: true,
    readFileAsDataUrl, fileLabel: 'File', folderLabel: 'Folder',
  });
  expect(result.success).toBe(true);
  if (!result.success) return;
  expect(result.payload.stagedAttachments).toEqual([{ stageId, name: 'existing.png', kind: StagedAttachmentKind.File }]);
  expect(result.payload.imageAttachments?.map(i => i.name)).toEqual(['look.png']);
  expect(readFileAsDataUrl.mock.calls).toEqual([['/task/look-123.png']]);
  for (const path of ['/local/source.jpg', '/task/placed-123.jpg', '/task/report.pptstyle-123.json']) {
    expect(result.payload.finalPrompt).toContain(path);
  }
  expect(restorePptCreationDraft(draft!)).toBe(true);
  expect(captureImageCreationDraft().attachments).toEqual(original);
});

test('stops staging additional files on account changes', async () => {
  const catalog = pptCatalogFixture();
  saveInlineFile.mockImplementationOnce(async () => {
    store.dispatch(invalidateAuthAccountContext());
    return { success: true, path: '/task/first.csv' };
  });
  const files = ['first.csv', 'second.csv'].map(name => ({ name, mimeType: 'text/csv', base64Data: 'YQ==' }));
  const draft = await preparePptCreationDraft(catalog, catalog.examples[0], { ...options(), useDemo: false, files }, () => true);
  expect(draft).toBeNull();
  expect(saveInlineFile).toHaveBeenCalledTimes(1);
});
