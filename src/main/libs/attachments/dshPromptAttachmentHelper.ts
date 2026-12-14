import {
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type {
  CoworkStagedAttachmentInput,
} from '../../../shared/attachments/types';
import type { CoworkImageAttachmentPreview } from '../../../shared/cowork/imageAttachments';
import {
  type DshPromptPart,
  DshRemoteError,
} from '../dsh/dshTypertClient';
import type {
  CoworkAttachmentStageService,
  DshAttachmentUploader,
  ResolvedPromptStagedAttachments,
} from './coworkAttachmentStageService';

const DshAttachmentInvalidReason = {
  FileNotStaged: 'FILE_NOT_STAGED',
  ModelDoesNotSupportImages: 'MODEL_DOES_NOT_SUPPORT_IMAGES',
} as const;

export function isDshAttachmentInvalidReason(
  error: unknown,
  reason: typeof DshAttachmentInvalidReason[keyof typeof DshAttachmentInvalidReason],
): boolean {
  return (
    error instanceof DshRemoteError
    && error.code === 'session/attachment-invalid'
    && error.details?.reason === reason
  );
}

/**
 * Builds lightweight immediate thumbnail previews for optimistic user message
 * persistence before DSH `fileUploads` finishes minting durable `ImageAttachmentRef`s.
 */
export function buildInitialStagedImagePreviews(
  stagedAttachments: readonly CoworkStagedAttachmentInput[] | undefined,
): CoworkImageAttachmentPreview[] | undefined {
  if (!stagedAttachments?.length) return undefined;
  const previews: CoworkImageAttachmentPreview[] = [];
  for (const item of stagedAttachments) {
    if (item.kind !== StagedAttachmentKind.Image || !item.previewDataUrl) continue;
    const match = /^data:([^;]+);base64,(.*)$/s.exec(item.previewDataUrl.trim());
    if (!match || !match[2]) continue;
    previews.push({
      name: item.name,
      mimeType: match[1],
      base64Data: match[2],
      originalMimeType: item.mimeType || match[1],
      originalSizeBytes: item.byteSize ?? 0,
      ...(item.sourceLocalPath ? { localPath: item.sourceLocalPath } : {}),
      isPreview: true,
    });
  }
  return previews.length > 0 ? previews : undefined;
}

export interface SubmitWithStagedAttachmentsParams<TAdmission> {
  stageService?: CoworkAttachmentStageService;
  stagedAttachments?: readonly CoworkStagedAttachmentInput[];
  dshSessionId: string;
  modelSupportsImage: boolean;
  isSubagent?: boolean;
  uploader: DshAttachmentUploader;
  baseParts: DshPromptPart[];
  signal?: AbortSignal;
  onResolved?: (resolved: ResolvedPromptStagedAttachments) => void;
  submit: (parts: DshPromptPart[]) => Promise<TAdmission>;
}

/**
 * Resolves staged attachments to DSH `fileUploads` receipts and submits the prompt,
 * transparently recovering once from:
 * - `FILE_NOT_STAGED` (e.g. DSH host restarted after eager pre-upload), and
 * - `MODEL_DOES_NOT_SUPPORT_IMAGES` (re-uploading images verbatim as `FileAttachmentRef`).
 */
export async function submitDshPromptWithStagedAttachments<TAdmission>(
  params: SubmitWithStagedAttachmentsParams<TAdmission>,
): Promise<{ admission: TAdmission; resolved: ResolvedPromptStagedAttachments | null }> {
  const stageIds = (params.stagedAttachments ?? [])
    .map(item => item.stageId)
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

  if (!params.stageService || stageIds.length === 0) {
    const admission = await params.submit(params.baseParts);
    return { admission, resolved: null };
  }

  // A staged image can be explicitly attached as a file for local use. Keep that choice across retries.
  const fileOnlyStageIds = new Set(params.stagedAttachments?.filter(item => item.kind === StagedAttachmentKind.File).map(item => item.stageId));
  // Ordinary sessions keep an image receipt in history. DSH projects it for
  // the current model on each request. Subagents only accept inline inputs.
  let useImageInput = !params.isSubagent || params.modelSupportsImage;
  let forceReupload = false;
  let retriedNotStaged = false;

  while (true) {
    const resolved = await params.stageService.resolveForDshPrompt(stageIds, {
      dshSessionId: params.dshSessionId,
      useImageInput,
      fileOnlyStageIds,
      isSubagent: params.isSubagent,
      forceReupload,
      uploader: params.uploader,
      signal: params.signal,
    });
    params.onResolved?.(resolved);
    const combinedParts = [...params.baseParts, ...resolved.parts];
    try {
      const admission = await params.submit(combinedParts);
      return { admission, resolved };
    } catch (error) {
      if (!retriedNotStaged && isDshAttachmentInvalidReason(error, DshAttachmentInvalidReason.FileNotStaged)) {
        retriedNotStaged = true;
        forceReupload = true;
        params.stageService.invalidateReceipts(params.dshSessionId);
        continue;
      }
      if (
        useImageInput
        && isDshAttachmentInvalidReason(error, DshAttachmentInvalidReason.ModelDoesNotSupportImages)
      ) {
        useImageInput = false;
        forceReupload = true;
        params.stageService.invalidateReceipts(params.dshSessionId);
        continue;
      }
      throw error;
    }
  }
}
