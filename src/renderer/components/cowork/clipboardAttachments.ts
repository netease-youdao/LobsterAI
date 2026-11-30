import {
  createCopiedMessageImageFile,
  extractCopiedMessageImages,
} from '../../services/messageClipboard';

export const getClipboardAttachmentFiles = (
  clipboardData: (Pick<DataTransfer, 'files'> & Partial<Pick<DataTransfer, 'items'>>) | null,
): File[] => {
  if (!clipboardData) return [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    const fromItems: File[] = [];
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
    if (fromItems.length > 0) return fromItems;
  }
  return Array.from(clipboardData.files ?? []);
};

/** Images carried by a message copied with its copy button; empty for any other clipboard content. */
export const getCopiedMessageImageFiles = (
  clipboardData: Pick<DataTransfer, 'getData'> | null,
): File[] => {
  const html = clipboardData?.getData('text/html') ?? '';
  return extractCopiedMessageImages(html).map(createCopiedMessageImageFile);
};
