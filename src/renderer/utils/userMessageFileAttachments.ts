/**
 * Display-side extraction of file/folder attachment lines from user messages.
 *
 * When a prompt is submitted with non-image attachments, prepareCoworkPromptPayload
 * appends machine-generated lines like "输入文件: /abs/path" to the prompt text.
 * This module parses those lines back out at render time so the UI can show
 * clickable attachment cards instead of raw path text.
 * Copying a message also uses this format to keep paths together at the end.
 */

import { extractPastedTextBlocks } from '../../shared/cowork/pastedText';
import type { CoworkMessageMetadata } from '../types/cowork';
import { parseUserMessageForDisplay } from './userMessageDisplay';

// Labels ever produced by the payload builder (i18n `inputFileLabel` /
// `inputFolderLabel`, plus the pre-i18n hardcoded value). Longest-first so
// "输入文件夹" wins over its prefix "输入文件".
const FOLDER_LABELS = ['输入文件夹', 'Input Folder'] as const;
const FILE_LABELS = ['输入文件', 'Input Files'] as const;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const LABEL_ALTERNATION = [...FOLDER_LABELS, ...FILE_LABELS].map(escapeRegExp).join('|');

// Absolute paths only: POSIX (/...), Windows drive (C:\... or C:/...), UNC (\\...).
// Paths may contain spaces, so the path part runs to end of line.
const ATTACHMENT_LINE_RE = new RegExp(
  `^[ \\t]*(${LABEL_ALTERNATION}): ((?:\\/|[A-Za-z]:[\\\\/]|\\\\\\\\)[^\\n]*?)[ \\t]*$`,
);

export interface UserMessageFileAttachment {
  path: string;
  name: string;
  isDirectory: boolean;
}

export interface ExtractedUserMessageFileAttachments {
  text: string;
  attachments: UserMessageFileAttachment[];
}

function deriveAttachmentName(rawPath: string): string {
  const trimmed = rawPath.replace(/[\\/]+$/, '');
  const lastSeparator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const name = lastSeparator >= 0 ? trimmed.slice(lastSeparator + 1) : trimmed;
  return name || rawPath;
}

function normalizePathKey(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^(?:[A-Za-z]:\/|\/\/)/.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}

function parseTrailingAttachmentLines(content: string) {
  const parsedLines: Array<{ label: string; path: string }> = [];
  const lines = content.split('\n');
  let attachmentStart = lines.length;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = ATTACHMENT_LINE_RE.exec(lines[index]);
    if (!match) break;
    parsedLines.push({ label: match[1], path: match[2].trim() });
    attachmentStart = index;
  }
  return { lines, attachmentStart, parsedLines };
}

/** Keep filename-only fallbacks before the path block, so all valid paths still parse on resend. */
export function appendCopiedMessageFiles(
  content: string,
  files: { path?: string; name: string }[],
  fileLabel: string,
): string {
  if (!files.length) return content;
  const { lines, attachmentStart, parsedLines } = parseTrailingAttachmentLines(content);
  const seen = new Set(parsedLines.map(item => normalizePathKey(item.path)));
  const names: string[] = [];
  const paths: string[] = [];
  for (const { path, name } of files) {
    if (!path) {
      if (name) names.push(`${fileLabel}: ${name}`);
      continue;
    }
    const key = normalizePathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    paths.push(`${fileLabel}: ${path}`);
  }
  if (parsedLines.length) {
    lines.splice(attachmentStart, 0, ...names);
    return [...lines, ...paths].join('\n');
  }
  return [content, names.join('\n'), paths.join('\n')].filter(Boolean).join('\n\n');
}

/**
 * Splits the machine-generated trailing attachment block out of a user
 * message. Attachment-looking text in the body is intentionally preserved.
 */
export function extractUserMessageFileAttachments(
  content: string,
): ExtractedUserMessageFileAttachments {
  const { lines, attachmentStart, parsedLines } = parseTrailingAttachmentLines(content);
  if (parsedLines.length === 0) {
    return { text: content, attachments: [] };
  }

  const attachments: UserMessageFileAttachment[] = [];
  const seenPathKeys = new Set<string>();
  for (const { label, path } of parsedLines.reverse()) {
    if (!path) continue;
    const key = normalizePathKey(path);
    if (seenPathKeys.has(key)) continue;
    seenPathKeys.add(key);
    attachments.push({
      path,
      name: deriveAttachmentName(path),
      isDirectory: (FOLDER_LABELS as readonly string[]).includes(label),
    });
  }

  return {
    text: lines.slice(0, attachmentStart).join('\n').trim(),
    attachments,
  };
}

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
