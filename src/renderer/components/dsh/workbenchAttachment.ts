import { userAttachmentBlock } from '../../../shared/cowork/userAttachmentLines';
import type { CoworkMessage } from '../../types/cowork';
import { fileAttachmentPresentation } from '../cowork/fileAttachmentPresentation';

function localFiles(message: CoworkMessage) {
  if (message.type !== 'user' || message.metadata?.remoteCommandId || message.metadata?.isForkedRemoteUserMessage) return;
  return userAttachmentBlock(message.content)?.attachments;
}

// Descriptions share the desktop labels and colors without sending local
// paths or user prompts to the preview along with the footer metadata.
export function workbenchFileLabels(messages: readonly CoworkMessage[]) {
  const files = [];
  for (const message of messages) {
    const attachments = localFiles(message);
    if (!attachments) continue;
    for (const attachment of attachments) {
      const { name, isDirectory } = attachment;
      files.push({ name, isDirectory, ...fileAttachmentPresentation(attachment) });
    }
  }
  return files;
}

// A page-supplied hint is not a file grant. Resolve it again only among
// attachments of user messages in the active, locally owned conversation.
export function findSubmittedFile(messages: readonly CoworkMessage[], hint: string) {
  for (const message of messages) {
    const found = localFiles(message)?.find(file => file.path === hint);
    if (found) return found;
  }
  return null;
}
