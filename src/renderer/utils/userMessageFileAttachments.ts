import { extractPastedTextBlocks } from '../../shared/cowork/pastedText';
import {
  type ExtractedUserMessageFileAttachments, extractUserMessageFileAttachments, type UserMessageFileAttachment,
} from '../../shared/cowork/userAttachmentLines';
import type { CoworkMessageMetadata } from '../types/cowork';
import { parseUserMessageForDisplay } from './userMessageDisplay';

export {
  appendCopiedMessageFiles, type ExtractedUserMessageFileAttachments, extractUserMessageFileAttachments, type UserMessageFileAttachment,
} from '../../shared/cowork/userAttachmentLines';

// InputPreparationService appends one JSON-quoted file reference per paragraph.
// Parse only its trailing block and local cache paths, including in saved chats.
const REMOTE_REFERENCE = /^\[File: ("(?:[^"\\]|\\.)*")\](?: ("(?:[^"\\]|\\.)*"))?$/u;
const REMOTE_CACHE_FILE = /^(?:\/|[a-z]:\/).*\/remote-inputs\/[a-f0-9]{64}\/[a-f0-9-]{36}\/[a-f0-9-]{36}(?:\.[a-z0-9.]*)?$/iu;

export function extractRemoteMessageFileAttachments(content: string): ExtractedUserMessageFileAttachments {
  const attachments: UserMessageFileAttachment[] = [];
  if (!content.includes('[File: "')) return { text: content, attachments };

  const paragraphs = content.split(/\r?\n\r?\n/u);
  const imageFallbacks: string[] = [];
  let start = paragraphs.length;
  while (start > 0) {
    const paragraph = paragraphs[start - 1];
    const reference = REMOTE_REFERENCE.exec(paragraph);
    if (!reference) break;
    try {
      const name: string = JSON.parse(reference[1]);
      if (reference[2]) {
        const path: string = JSON.parse(reference[2]);
        if (!REMOTE_CACHE_FILE.test(path.replace(/\\/gu, '/'))) break;
        attachments.push({ name, path, isDirectory: false });
      } else {
        // An oversized image without a thumbnail still needs its visible filename.
        imageFallbacks.push(paragraph);
      }
    } catch {
      break;
    }
    start--;
  }
  if (!attachments.length) return { text: content, attachments };
  return {
    text: [...paragraphs.slice(0, start), ...imageFallbacks.reverse()].join('\n\n'),
    attachments: attachments.reverse(),
  };
}

export function getUserMessageDisplayParts(content: string, metadata?: CoworkMessageMetadata) {
  const isRemote = Boolean(metadata?.remoteCommandId) || metadata?.isForkedRemoteUserMessage === true;
  const remote = isRemote ? extractRemoteMessageFileAttachments(content) : { text: content, attachments: [] };
  const { text, blocks } = extractPastedTextBlocks(remote.text);
  const localMediaAttachments = Array.isArray(metadata?.localMediaAttachments)
    ? metadata.localMediaAttachments
    : [];
  // A remote file's caption is user-authored, even if its last line quotes a desktop file label.
  if (remote.attachments.length) {
    return {
      text: parseUserMessageForDisplay(text, { localMediaAttachments }),
      attachments: remote.attachments,
      pastedTexts: blocks,
    };
  }
  // Extract trailing file lines before appending local image markdown so
  // messages carrying both images and files render both cleanly.
  const normalizedText = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
  const extracted = extractUserMessageFileAttachments(normalizedText);
  const body = extracted.attachments.length ? extracted.text : text;
  const displayText = parseUserMessageForDisplay(body, { localMediaAttachments });
  return { text: displayText, attachments: extracted.attachments, pastedTexts: blocks };
}
