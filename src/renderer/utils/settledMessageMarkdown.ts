import type { Root } from 'hast';

import { groupMarkdownBlocksIntoChunks, scanMarkdownDocumentMetadata, splitMarkdownIntoBlocks } from './markdownBlocks';

export interface SettledMarkdownBlock {
  content: string;
  referenceDefinitions: string;
  tree?: Root;
  hasSpeech?: boolean;
}

function createDocument(content: string) {
  const metadata = scanMarkdownDocumentMetadata(content);
  const chunks = metadata.hasFootnotes ? null : groupMarkdownBlocksIntoChunks(splitMarkdownIntoBlocks(content));
  const blocks: SettledMarkdownBlock[] = chunks && chunks.length > 1
    ? chunks.map(chunk => ({ content: chunk.content, referenceDefinitions: metadata.referenceDefinitions }))
    : [{ content, referenceDefinitions: '' }];
  return { content, metadata, chunks, blocks };
}

const documents = new Map<string, ReturnType<typeof createDocument>>();
const MAX_DOCUMENTS = 64;
export const MAX_CACHED_MESSAGE_CHARS = 32 * 1024;
const MAX_TOTAL_CHARS = 256 * 1024;
let totalChars = 0;

/** Cache immutable syntax for finished answers. React nodes, callbacks and live stream tails stay with their mount. */
export function getSettledMessageMarkdown(messageId: string, content: string) {
  const previous = documents.get(messageId);
  if (previous) {
    documents.delete(messageId);
    if (previous.content === content) {
      documents.set(messageId, previous);
      return previous;
    }
    totalChars -= previous.content.length;
  }
  if (!content || content.length > MAX_CACHED_MESSAGE_CHARS) return undefined;

  const document = createDocument(content);
  documents.set(messageId, document);
  totalChars += content.length;
  while (documents.size > MAX_DOCUMENTS || totalChars > MAX_TOTAL_CHARS) {
    const oldest = documents.entries().next().value;
    if (!oldest) break;
    documents.delete(oldest[0]);
    totalChars -= oldest[1].content.length;
  }
  return document;
}

export function getCachedMessageSpeechAvailability(messageId: string, content: string): boolean | undefined {
  const document = documents.get(messageId);
  if (!document || document.content !== content) return undefined;
  if (document.blocks.some(block => block.hasSpeech === true)) return true;
  return document.blocks.every(block => block.hasSpeech === false) ? false : undefined;
}

export function clearSettledMessageMarkdown(): void {
  documents.clear();
  totalChars = 0;
}
