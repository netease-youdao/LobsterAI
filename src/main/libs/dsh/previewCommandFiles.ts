import { COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES } from '../../../shared/cowork/imageAttachments';
import type { WorkbenchCommandFiles } from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkAttachmentStageService } from '../attachments/coworkAttachmentStageService';
import type { DshCommandSubmitAttachment, DshTypertClient } from './dshTypertClient';

const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
type ImageType = typeof supported[number];

export type CommandStages = Pick<CoworkAttachmentStageService, 'resolveForDshCommand' | 'discardMany'>;

export async function prepareCommandFiles(
  files: WorkbenchCommandFiles,
  id: string,
  client: DshTypertClient,
  stages?: CommandStages,
) {
  if (!Array.isArray(files?.stageIds) || !Array.isArray(files.images)
      || files.stageIds.length + files.images.length > 32
      || new Set(files.stageIds).size !== files.stageIds.length
      || !files.stageIds.every(key => typeof key === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(key))) return;
  const attachments: DshCommandSubmitAttachment[] = [];
  for (const image of files.images) {
    if (!image || typeof image.name !== 'string' || image.name.length > 512
      || !supported.includes(image.mimeType as ImageType) || typeof image.base64Data !== 'string'
      || image.base64Data.length > 4 * Math.ceil(COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES / 3)
      || !/^[a-zA-Z0-9+/]+={0,2}$/.test(image.base64Data)) return;
    attachments.push({ type: 'image', mediaType: image.mimeType as ImageType, data: image.base64Data, name: image.name });
  }
  if (!files.stageIds.length) return { attachments, consumedStageIds: [] };
  if (!stages) return;
  const resolved = await stages.resolveForDshCommand(files.stageIds, {
    dshSessionId: id, uploader: client, signal: AbortSignal.timeout(30_000),
  });
  return { attachments: [...attachments, ...resolved.attachments], consumedStageIds: resolved.consumedStageIds };
}
