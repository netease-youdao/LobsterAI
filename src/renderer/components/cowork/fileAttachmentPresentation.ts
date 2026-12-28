import { ShellOpenFailureReason } from '../../../shared/shell/constants';
import { i18nService } from '../../services/i18n';
import type { UserMessageFileAttachment } from '../../utils/userMessageFileAttachments';
import { getFileTypeInfo } from '../icons/fileTypes/index';

const FILE_TYPE_I18N_KEYS: Record<string, string> = {
  HTML: 'artifactFileKindWebPage',
  Markdown: 'artifactTypeMarkdown',
  Word: 'fileAttachmentTypeWord',
  Excel: 'fileAttachmentTypeSpreadsheet',
  PPT: 'fileAttachmentTypePresentation',
  PDF: 'fileAttachmentTypePdf',
  Archive: 'fileAttachmentTypeArchive',
  Code: 'fileAttachmentTypeCode',
  Text: 'fileAttachmentTypeText',
  SRT: 'fileAttachmentTypeSubtitle',
  VTT: 'fileAttachmentTypeSubtitle',
  Audio: 'fileAttachmentTypeAudio',
  Video: 'fileAttachmentTypeVideo',
  Image: 'fileAttachmentTypeImage',
  File: 'fileAttachmentTypeFile',
};

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

export function fileAttachmentPresentation(attachment: UserMessageFileAttachment) {
  const info = getFileTypeInfo(attachment.name);
  return {
    label: i18nService.t(attachment.isDirectory
      ? 'folderAttachmentType'
      : FILE_TYPE_I18N_KEYS[info.label] ?? 'fileAttachmentTypeFile'),
    color: attachment.isDirectory ? '#F59E0B' : info.color,
  };
}

export const DSH_MANAGED_ATTACHMENT_PATH_PREFIX = 'dsh:';

export async function revealFileAttachment(attachment: UserMessageFileAttachment) {
  if (attachment.path.startsWith(DSH_MANAGED_ATTACHMENT_PATH_PREFIX)) return;
  try {
    const result = await window.electron.shell.showItemInFolder(attachment.path);
    if (!result?.success) {
      showToast(i18nService.t(
        result?.reason === ShellOpenFailureReason.NotFound
          ? 'coworkFileAttachmentMissing'
          : 'coworkFileAttachmentRevealFailed',
      ));
    }
  } catch (error) {
    console.warn('[UserMessageFileAttachments] failed to reveal attachment path:', error);
    showToast(i18nService.t('coworkFileAttachmentRevealFailed'));
  }
}
