import { PORTRAIT_FRAMES, PORTRAIT_SHEETS, PortraitAsset, PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import {
  DesignWorkflow, SKIN_ASSET_SLOTS, type SkinAssetSlot,
  SkinStoreErrorCode,
  SkinToolAction,
  SkinWorkflowKind,
} from '../../shared/skin/constants';
import { ConceptStage, type ConceptStatus,conceptStatus, type LookupConceptTask } from '../desktopCompanion/companionConceptOrder';
import { ConceptDecision, type ConceptReview } from '../desktopCompanion/companionPortraitReview';
import {
  MediaSelectionMode,
  type MediaSelectionState,
} from '../mediaGenerationPolicy';
import {
  MediaAttachmentKind,
  type MediaAttachmentRefMain,
} from '../mediaGenerationReferences';
import { designFileKey, type DesignRecords, portraitOrigin } from './designRecords';
import { type SkinStore, SkinStoreError } from './skinStore';
import {
  createSkinToolHandler,
  type ResolvedSkinAssetSource,
  type SkinToolRequest,
  type SkinToolResult,
} from './skinToolHandler';
import type { SkinWorkflowRegistry } from './skinWorkflowRegistry';

export interface SkinMediaBridgeOptions {
  records?: DesignRecords;
  store: SkinStore;
  workflowRegistry: SkinWorkflowRegistry;
  resolveSessionId: (sessionKey: string) => string | null;
  resolveMediaSelection: (sessionId: string | null) => MediaSelectionState | undefined;
  resolveMediaReferences?: (sessionId: string | null) => MediaAttachmentRefMain[] | undefined;
  resolveConcept?: (ownerId: string, source: string) => string | undefined;
  reviewConcept?: (sessionKey: string, source: string) => Promise<ConceptReview>;
  lookupConceptTask?: LookupConceptTask;
  repairCompanionPortrait?: (sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean) => Promise<{ portraitId: string; applied: boolean; actionSheets: Record<string, string> }>;
  saveCompanionPortrait?: (sessionId: string, args: Record<string, unknown>, isCurrent: () => boolean, verifiedFiles?: string[]) => Promise<{ id: string; applied: boolean }>;
  onChanged?: () => void;
}

const DATA_URL_BASE64_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/;

const decodeDataUrlBuffer = (dataUrl: string): Buffer | null => {
  const match = DATA_URL_BASE64_RE.exec(dataUrl.trim());
  if (!match) return null;
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64) return null;
  const decoded = Buffer.from(base64, 'base64');
  return decoded.length > 0 ? decoded : null;
};

const CONCEPT_REQUIRED = 'concept_required';
const conceptResult = (status: ConceptStatus): SkinToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(status) }], details: { ...status },
});
const actionCount = Object.values(PORTRAIT_SHEETS).flat().length;
const animationReceipt = `${actionCount} actions, ${PORTRAIT_FRAMES} keyframes per action, ${actionCount * PORTRAIT_FRAMES} total keyframes.`;

const workflowError = (message: string, code: string): SkinToolResult => ({
  content: [{ type: 'text', text: message }],
  isError: true,
  details: { status: 'failed', code },
});

const readRequestedSkinId = (args: Record<string, unknown>): string => {
  if (typeof args.skinId === 'string') return args.skinId.trim();
  if (typeof args.draftId === 'string') return args.draftId.trim();
  return '';
};

export class SkinMediaBridge {
  private readonly skinToolHandler: ReturnType<typeof createSkinToolHandler>;

  constructor(private readonly options: SkinMediaBridgeOptions) {
    this.skinToolHandler = createSkinToolHandler({
      store: options.store,
      isWorkflowAllowed: (sessionKey) => {
        const sessionId = options.resolveSessionId(sessionKey);
        return options.workflowRegistry.resolve(sessionId)?.state.workflowKind
          === SkinWorkflowKind.SkinPack;
      },
      resolveSourceReference: (sessionKey, source) => this.resolveSourceReference(sessionKey, source),
      onChanged: options.onChanged,
    });
  }

  private resolveSourceReference(sessionKey: string, source: string): ResolvedSkinAssetSource | null {
    const token = source.trim();
    if (!token || !this.options.resolveMediaReferences) return null;

    const sessionId = this.options.resolveSessionId(sessionKey);
    const ownerSessionId = this.options.workflowRegistry.resolve(sessionId)?.ownerSessionId ?? null;
    const candidateRefs = [
      ...(this.options.resolveMediaReferences(sessionId) ?? []),
      ...(ownerSessionId && ownerSessionId !== sessionId
        ? (this.options.resolveMediaReferences(ownerSessionId) ?? [])
        : []),
    ];
    const key = designFileKey(token);
    const match = candidateRefs.find(ref => (
      ref.mediaType === MediaAttachmentKind.Image && (ref.token.trim() === token || (key && ref.localPath && designFileKey(ref.localPath) === key))
    ));
    if (!match) return null;

    if (match.localPath?.trim()) {
      return { kind: 'path', path: match.localPath.trim() };
    }
    if (match.dataUrl?.trim()) {
      const data = decodeDataUrlBuffer(match.dataUrl);
      if (data) return { kind: 'buffer', data };
    }
    throw new SkinStoreError(
      SkinStoreErrorCode.InvalidSource,
      `Attached image reference "${token}" does not have usable local image data.`,
    );
  }

  async handleToolRequest(request: SkinToolRequest): Promise<SkinToolResult> {
    const sessionId = this.options.resolveSessionId(request.context.sessionKey);
    if (request.args.action === SkinToolAction.CreateDraft) this.options.workflowRegistry.bind(sessionId, SkinWorkflowKind.SkinPack);
    if (sessionId && request.args.action === SkinToolAction.RepairCompanionPortrait && this.options.repairCompanionPortrait) {
      try {
        const isCurrent = () => this.options.resolveSessionId(request.context.sessionKey) === sessionId;
        const pending = this.options.workflowRegistry.resolve(sessionId)?.state.workflowKind === DesignWorkflow.Choose;
        const result = await this.options.repairCompanionPortrait(sessionId, request.args, isCurrent);
        if (pending && this.options.workflowRegistry.resolve(sessionId)?.state.workflowKind === DesignWorkflow.Choose) this.options.workflowRegistry.finishWorkflow(sessionId);
        const message = result.applied ? 'Companion repaired, validated and applied using its original action sheets.' : 'Companion repaired and validated using its original action sheets.';
        return { content: [{ type: 'text', text: message + ' ' + animationReceipt }], details: result };
      } catch (error) {
        return workflowError(error instanceof Error ? error.message : 'Could not validate the saved character.', 'companion_repair_failed');
      }
    }
    const resolved = this.options.workflowRegistry.resolve(sessionId);
    if (sessionId && resolved?.state.workflowKind === SkinWorkflowKind.CompanionPortrait) {
      const state = resolved.state;
      const status = () => conceptStatus(resolved.ownerSessionId, state, this.options.records, this.options.lookupConceptTask);
      if (request.args.action === SkinToolAction.Status) return conceptResult(status());
      if (request.args.action === SkinToolAction.ReviewCompanionConcept) {
        const currentStage = status();
        if (currentStage.stage !== ConceptStage.Ready && currentStage.stage !== ConceptStage.Approved) return conceptResult(currentStage);
        let path: string | undefined;
        try {
          path = this.options.records
            ? this.options.records.require(portraitOrigin(state, PortraitAsset.Concept), request.args.sourcePath)
            : typeof request.args.sourcePath === 'string' ? this.options.resolveConcept?.(resolved.ownerSessionId, request.args.sourcePath) : undefined;
        } catch (error) { return workflowError((error as Error).message, 'design_asset_mismatch'); }
        if (!path || !this.options.reviewConcept || !state.conceptOrder || state.reviewing) return workflowError('Show the saved concept from this session before requesting approval.', CONCEPT_REQUIRED);
        if (state.approvedConcept !== path) {
          state.reviewing = true;
          try {
            const order = state.conceptOrder;
            const { decision, feedback } = await this.options.reviewConcept(request.context.sessionKey, path);
            if (this.options.workflowRegistry.resolve(sessionId)?.state !== state) return workflowError('The design session has ended.', 'workflow_finished');
            if (state.conceptOrder !== order || decision === ConceptDecision.Deferred) {
              return { content: [{ type: 'text', text: 'No review decision was received for this concept. Keep the saved file and resume its review when the user returns.' }] };
            }
            if (decision === ConceptDecision.Stop) {
              this.options.workflowRegistry.finishWorkflow(sessionId);
              return { content: [{ type: 'text', text: 'Design review ended. Stop here and do not generate any more images.' }] };
            }
            if (decision === ConceptDecision.Revise) {
              order.revisionRequested = true;
              order.feedback = feedback;
              order.referencePath = path;
              this.options.workflowRegistry.save(sessionId);
              return conceptResult({ stage: ConceptStage.Revise, feedback, referencePath: path,
                next: feedback ? 'Generate one revised concept using this user feedback now, then show it for review.' : 'Ask what to change if the user has not told you yet. Their answer in the card or chat can be used immediately.' });
            }
            state.approvedConcept = path;
            this.options.workflowRegistry.save(sessionId);
            const current = this.options.resolveMediaSelection(resolved.ownerSessionId)?.imageDefault;
            if (current) current.maxOutputsPerTurn = 4;
          } finally {
            state.reviewing = false;
          }
        }
        return { content: [{ type: 'text', text: 'The user approved this design. Generate the three sheets using the approved concept.' }] };
      }
      if (request.args.actionSheets && !state.approvedConcept) return workflowError('Confirm the character design before saving animation.', CONCEPT_REQUIRED);
      if (request.args.action === SkinToolAction.SaveCompanionPortrait && state.conceptOrder?.revisionRequested) return conceptResult(status());
      if (request.args.action !== SkinToolAction.SaveCompanionPortrait || !this.options.saveCompanionPortrait) {
        return workflowError('This workflow can only save its generated desktop companion portrait.', 'workflow_not_allowed');
      }
      let verifiedFiles: string[] | undefined;
      try {
        if (this.options.records) {
          const records = this.options.records;
          if (request.args.actionSheets) {
            const sheets = request.args.actionSheets as Record<string, unknown>;
            verifiedFiles = Object.values(PortraitSheet).map(role => records.require(portraitOrigin(state, role), sheets[role]));
          } else {
            verifiedFiles = [records.require(portraitOrigin(state, PortraitAsset.Concept), request.args.sourcePath)];
          }
        }
      } catch (error) { return workflowError((error as Error).message, 'design_asset_mismatch'); }
      try {
        const result = await this.options.saveCompanionPortrait(resolved.ownerSessionId, request.args,
          () => this.options.workflowRegistry.resolve(sessionId)?.state === state, verifiedFiles);
        if (this.options.workflowRegistry.resolve(sessionId)?.state === state) this.options.workflowRegistry.finishWorkflow(sessionId);
        const message = result.applied ? 'Desktop companion saved and applied.' : 'Desktop companion saved. Preview it in Settings > Desktop Companion.';
        return { content: [{ type: 'text', text: request.args.actionSheets ? message + ' ' + animationReceipt : message }],
          details: { portraitId: result.id, applied: result.applied } };
      } catch (error) {
        return workflowError(error instanceof Error ? error.message : 'Cannot save the desktop companion portrait', 'portrait_save_failed');
      }
    }
    if (!sessionId || resolved?.state.workflowKind !== SkinWorkflowKind.SkinPack) {
      return workflowError(
        'Skin management is available only inside the AI Skin Designer workflow.',
        'workflow_not_allowed',
      );
    }

    const { state } = resolved;
    const action = typeof request.args.action === 'string' ? request.args.action : '';
    const requestedSkinId = readRequestedSkinId(request.args);

    if (action === SkinToolAction.CreateDraft && state.draftSkinId) {
      return workflowError('This workflow already has a skin draft.', 'draft_already_created');
    }
    if (
      action !== SkinToolAction.CreateDraft
      && action !== SkinToolAction.Deactivate
      && !state.draftSkinId
    ) {
      return workflowError('Create the skin draft before continuing.', 'draft_required');
    }
    if (
      action !== SkinToolAction.CreateDraft
      && requestedSkinId
      && state.draftSkinId
      && requestedSkinId !== state.draftSkinId
    ) {
      return workflowError('The skinId does not belong to this workflow.', 'skin_id_mismatch');
    }

    if (action === SkinToolAction.RegisterAsset && this.options.records && typeof request.args.sourcePath === 'string'
      && SKIN_ASSET_SLOTS.includes(request.args.slot as SkinAssetSlot)) {
      try {
        if (!this.resolveSourceReference(request.context.sessionKey, request.args.sourcePath)) {
          this.options.records.require({ designId: state.designId, workflow: SkinWorkflowKind.SkinPack,
            revision: state.draftSkinId!, role: request.args.slot as SkinAssetSlot }, request.args.sourcePath);
        }
      } catch (error) { return workflowError((error as Error).message, 'design_asset_mismatch'); }
    }
    const result = await this.skinToolHandler(request);
    if (this.options.workflowRegistry.resolve(sessionId)?.state !== state) return workflowError('The design session has ended.', 'workflow_finished');
    if (!result.isError && action === SkinToolAction.CreateDraft) {
      const skinId = typeof result.details?.skinId === 'string'
        ? result.details.skinId
        : undefined;
      if (skinId) this.options.workflowRegistry.recordDraft(sessionId, skinId);
    }
    if (
      !result.isError
      && (action === SkinToolAction.Apply || action === SkinToolAction.Deactivate)
    ) {
      this.options.workflowRegistry.finishWorkflow(sessionId);
    }
    return result;
  }

  async preflightLobsterImageGeneration(
    sessionId: string | null,
    selection: MediaSelectionState | undefined,
    asset?: unknown,
  ): Promise<SkinToolResult | null> {
    const resolved = this.options.workflowRegistry.resolve(sessionId);
    if (resolved?.state.workflowKind === SkinWorkflowKind.CompanionPortrait && asset === PortraitAsset.Concept) {
      const status = conceptStatus(resolved.ownerSessionId, resolved.state, this.options.records, this.options.lookupConceptTask);
      if (status.stage !== ConceptStage.New && status.stage !== ConceptStage.Revise && status.stage !== ConceptStage.Retry) return conceptResult(status);
    }
    if (resolved?.state.workflowKind === DesignWorkflow.Choose) {
      return workflowError('For an app skin start with create_draft. For a new floating character generate companionAsset=concept. Use the user request and conversation to choose.', 'design_choice_required');
    }
    if (asset !== undefined && resolved?.state.workflowKind === SkinWorkflowKind.SkinPack) {
      return workflowError('This design is an app skin. Generate the next skin asset in this draft.', 'workflow_not_allowed');
    }
    if (
      !sessionId
      || resolved?.state.workflowKind !== SkinWorkflowKind.SkinPack
      || selection?.mode !== MediaSelectionMode.Image
    ) {
      return null;
    }

    const { state } = resolved;
    if (!state.draftSkinId) {
      return workflowError(
        'Create the skin draft before generating its first asset.',
        'draft_required',
      );
    }
    const draft = await this.options.store.getSkin(state.draftSkinId);
    if (!draft) {
      return workflowError('The skin draft no longer exists.', 'skin_not_found');
    }
    if (SKIN_ASSET_SLOTS.every(slot => draft.assets[slot])) {
      return workflowError(
        'All required skin slots are already registered. Apply the skin to continue.',
        'skin_assets_complete',
      );
    }
    return null;
  }
}
