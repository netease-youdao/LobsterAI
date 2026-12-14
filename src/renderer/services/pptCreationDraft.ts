import { usesInheritedAgentModel } from '../../shared/agent/modelSelection';
import { UsageEntry } from '../../shared/analytics/usage';
import { pptImageType } from '../../shared/pptCreation/authoring';
import { type PptCatalog, PptCreation, PptCreationError, type PptExample, type PptExampleMode, type PptPreparedFile, PptWorkflow } from '../../shared/pptCreation/constants';
import { MaterialRole, type MaterialUse } from '../../shared/pptCreation/materials';
import { store } from '../store';
import { captureAccountContext } from '../store/accountSessionBoundary';
import { selectHomeDirectory } from '../store/selectors/homeDirectory';
import { setDraftAttachments, setDraftCollaborationMode, setHomeDraftDirectory } from '../store/slices/coworkSlice';
import { clearAgentSelectedModel, isSameModelIdentity, type Model, setSelectedModel } from '../store/slices/modelSlice';
import { CoworkCollaborationMode } from '../types/cowork';
import { agentService } from './agent';
import { openExpertDraft } from './expertOnboarding';
import { captureImageCreationDraft, type ImageCreationDraftBackup, restoreImageCreationDraft } from './imageCreationDraft';
import { prepareExpertAnalytics, resetDraftAnalytics } from './usageAnalytics';

export interface PptDraftOptions {
  prompt: string; mode: PptExampleMode; workflow: PptWorkflow; useDemo: boolean;
  templateId?: string; files: (PptPreparedFile & MaterialUse)[];
  illustrationPaths?: string[];
  project?: string;
}
export type PptDraftBackup = ImageCreationDraftBackup & { modelSelection?: { agentId: string; previous?: Model } };

export async function preparePptCreationDraft(
  catalog: PptCatalog, example: PptExample, options: PptDraftOptions, isCurrent: () => boolean,
): Promise<PptDraftBackup | null> {
  const backup = captureImageCreationDraft();
  const sameAccount = captureAccountContext(() => store.getState().auth);
  const project = options.project ?? selectHomeDirectory(store.getState());
  const stillPreparing = () => sameAccount() && isCurrent() && !store.getState().cowork.currentSessionId
    && store.getState().agent.currentAgentId === backup.agentId && selectHomeDirectory(store.getState()) === project;
  const previousModels = store.getState().model.selectedModelByAgent;
  const previousDefault = store.getState().model.defaultSelectedModel;
  const attachmentCount = backup.attachments.length + options.files.length
    + (options.useDemo ? example.materials.length : 0) + (options.templateId ? 1 : 0);
  if (!options.prompt.trim() || attachmentCount > PptCreation.MaxAttachments) throw new Error('Invalid PPT draft');
  if (!stillPreparing()) return null;
  const agent = await agentService.addPreset(catalog.expertPresetId);
  if (!stillPreparing()) return null;
  if (!agent) throw new Error('PPT expert preparation failed');
  // Preparing an inherited expert clears its old override. Allow that expected
  // cleanup while still rejecting model changes made during preparation.
  const expectedModels = { ...previousModels };
  if (usesInheritedAgentModel(agent)) delete expectedModels[agent.id];
  const files = [...options.files];
  if (options.useDemo) {
    for (const material of example.materials) {
      if (!stillPreparing()) return null;
      files.push(await window.electron.pptCreation.getAsset({
        version: catalog.version, exampleId: example.id, assetId: material.id,
      }));
    }
  }
  if (options.templateId) {
    if (!stillPreparing()) return null;
    const template = catalog.templates.find(item => item.id === options.templateId);
    if (!template) throw new Error('PPT template changed');
    files.push(await window.electron.pptCreation.getAsset({ version: catalog.version, templateId: template.id, assetId: template.file.id }));
  }
  // For placement-only artwork, keep the original file for the layout tool without adding a vision input.
  const illustrations = new Set(options.illustrationPaths);
  const attachments = backup.attachments.map(item => {
    if (!illustrations.has(item.path)) return item;
    if (!pptImageType(item.name) || item.path.startsWith('inline:') || item.imageEdit) throw new Error('Expected a file-backed illustration.');
    return { ...item, isImage: false, dataUrl: undefined };
  });
  for (const file of files) {
    if (!stillPreparing()) return null;
    const result = await window.electron.dialog.saveInlineFile({ dataBase64: file.base64Data, fileName: file.name, mimeType: file.mimeType, cwd: project || agent.workingDirectory || undefined });
    if (!result.success || !result.path) throw new Error('PPT material could not be staged');
    attachments.push({ path: result.path, name: file.name, isImage: file.role !== MaterialRole.Illustration && Boolean(pptImageType(file.name)) });
  }
  if (!stillPreparing()
    || JSON.stringify(store.getState().model.selectedModelByAgent) !== JSON.stringify(expectedModels)
    || JSON.stringify(store.getState().model.defaultSelectedModel) !== JSON.stringify(previousDefault)
    || JSON.stringify(captureImageCreationDraft()) !== JSON.stringify(backup)) return null;
  const recommended = store.getState().model.availableModels.find(model => model.isServerModel
    && model.presetId === catalog.recommendedModelPreset && model.accessible !== false && !model.busy);
  if (!recommended) throw new Error(PptCreationError.ModelUnavailable);
  openExpertDraft(agent, options.prompt);
  if (project) store.dispatch(setHomeDraftDirectory({ agentId: agent.id, cwd: project }));
  store.dispatch(setSelectedModel({ agentId: agent.id, model: recommended }));
  store.dispatch(setDraftAttachments({ draftKey: PptCreation.HomeDraft, attachments }));
  store.dispatch(setDraftCollaborationMode({ draftKey: PptCreation.HomeDraft,
    mode: options.workflow === PptWorkflow.Outline ? CoworkCollaborationMode.Plan : CoworkCollaborationMode.Default }));
  prepareExpertAnalytics(agent.id, catalog.expertPresetId, { entry: UsageEntry.Starter, catalogVersion: catalog.version,
    exampleId: example.id, exampleMode: options.mode, exampleWorkflow: options.workflow });
  return { ...backup, modelSelection: { agentId: agent.id, previous: previousModels[agent.id] } };
}

export function restorePptCreationDraft(backup: PptDraftBackup): boolean {
  const restored = restoreImageCreationDraft(backup);
  if (restored) {
    const selection = backup.modelSelection;
    if (selection) {
      const previous = selection.previous;
      const available = previous && store.getState().model.availableModels.find(model => isSameModelIdentity(model, previous)
        && model.accessible !== false && !model.busy);
      if (available) store.dispatch(setSelectedModel({ agentId: selection.agentId, model: { ...available, presetThinkingLevel: previous.presetThinkingLevel } }));
      else store.dispatch(clearAgentSelectedModel(selection.agentId));
    }
    resetDraftAnalytics();
  }
  return restored;
}
