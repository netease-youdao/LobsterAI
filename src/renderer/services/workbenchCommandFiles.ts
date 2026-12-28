import { AttachmentIntakeSource, AttachmentStageResultKind, extractStageIdFromPath } from '../../shared/attachments/constants';
import { isPastedTextAttachment } from '../../shared/cowork/pastedText';
import type { WorkbenchCommandFiles } from '../../shared/dshEngine/workbenchCommands';
import type { CoworkPromptAttachment, PreparedCoworkPromptPayload } from './coworkPromptPayload';

// A workspace file is normally a reference in the prompt. Commands require
// session receipts, so stage only those references and leave existing draft
// stages available for retry on failure.
export async function collectCommandFiles(
  attachments: readonly CoworkPromptAttachment[], payload: PreparedCoworkPromptPayload, temporary: string[],
): Promise<WorkbenchCommandFiles | undefined> {
  const stageIds = payload.stagedAttachments?.map(file => file.stageId) ?? [];
  const images = payload.imageAttachments ?? [];
  const files = attachments.filter(file => !isPastedTextAttachment(file));
  if (!files.length || files.length > 32) return;
  for (const file of files) {
    if (file.isDirectory || file.imageEdit) return;
    if (file.stageId || extractStageIdFromPath(file.path) || file.path.startsWith('inline:')
      || images.some(image => image.localPath === file.path)) continue;
    const result = await window.electron.attachments.stageFromPath({
      filePath: file.path, fileName: file.name, commandAttachment: true, source: AttachmentIntakeSource.Picker,
    });
    if (!result.success || result.resultKind !== AttachmentStageResultKind.Staged) return;
    temporary.push(result.staged.stageId);
    stageIds.push(result.staged.stageId);
  }
  if (stageIds.length + images.length !== files.length) return;
  return {
    stageIds,
    images: images.map(({ name, mimeType, base64Data }) => ({ name: name ?? '', mimeType, base64Data })),
  };
}
