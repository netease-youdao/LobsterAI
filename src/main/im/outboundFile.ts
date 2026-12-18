import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Node } from 'unist';

import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';

const FILE_PLATFORMS = new Set<RetainedImPlatform>([
  RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk, RetainedImPlatform.WeCom, RetainedImPlatform.QQ, RetainedImPlatform.Popo,
  RetainedImPlatform.Telegram, RetainedImPlatform.Discord, RetainedImPlatform.Weixin,
]);
const markdown = unified().use(remarkParse);
const IMAGE_FILENAME = /\.(?:png|jpe?g|gif|webp|bmp)$/i;
// Keep the base64 payload within the channel bridge's 32 MiB request budget.
const MAX_FILE_BYTES = 15 * 1024 * 1024;

const IM_REPLY_INSTRUCTIONS = [
  'When asked to send a file, image or screenshot here, include its saved Markdown file link or one MEDIA:./relative/path line per requested file in your final reply.',
  'For a screenshot or web image requested in chat, capture or download the actual image before returning it.',
  'For an image generation request, use the selected LobsterAI image tool. If it returns a task ID, use action="status", waitForResult=true. The saved Markdown file link can be returned unchanged: the host uploads that exact file to this chat.',
  'For a generation-only request, finish as soon as the saved link is available. An original image means the file as generated. Inspect, copy, convert, edit or remove a watermark only when explicitly requested.',
  'Use a real file inside the session workspace. If needed and permitted, copy the requested file there first.',
  'Choose one copy for each deliverable. Plain paths and inline code are just text on the phone.',
  'The host uploads the files and handles authentication. No webhook, token, recipient lookup or separate messaging tool is needed for this chat.',
].join(' ');

export function imDeliveryInstruction(platform: RetainedImPlatform): string | undefined {
  if (!canDeliverImFiles(platform)) return undefined;
  const channel = platform === RetainedImPlatform.Weixin ? 'WeChat (微信 ClawBot)' : platform;
  return `Your final reply goes directly to this connected ${channel} chat. ${IM_REPLY_INSTRUCTIONS}`;
}

export function canDeliverImFiles(platform: RetainedImPlatform): boolean {
  return FILE_PLATFORMS.has(platform);
}

export function hasImFileReference(text: string): boolean {
  return text.includes('](') || /MEDIA:/i.test(text);
}

export class ImFileDeliveryError extends Error {
  constructor(readonly fileName: string, cause: unknown) {
    super(`Failed to deliver IM file "${fileName}": ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

interface MarkdownNode extends Pick<Node, 'type' | 'position'> {
  url?: string;
  value?: string;
  children?: MarkdownNode[];
}

interface Reference {
  start: number;
  end: number;
  target: string;
  label: string;
  explicit: boolean;
  image?: boolean;
}

function findReferences(text: string): Reference[] {
  const refs: Reference[] = [];
  function visit(node: MarkdownNode) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || node.type === 'blockquote') return;
    // Feishu and DingTalk accept opaque image identifiers in message Markdown.
    if (node.type === 'image' && /^(?:img_|@)[a-zA-Z0-9_-]+$/.test(node.url ?? '')) return;
    if ((node.type === 'link' || node.type === 'image') && node.url) {
      const source = text.slice(start, end);
      const label = source.slice(source.indexOf('[') + 1, source.lastIndexOf(']'));
      refs.push({ start, end, target: node.url, label, explicit: false, image: node.type === 'image' });
      return;
    }
    if (node.type === 'paragraph') {
      let offset = start;
      for (const line of text.slice(start, end).split('\n')) {
        const marker = /^\s*MEDIA:\s*(.+?)\s*$/i.exec(line);
        if (marker) refs.push({ start: offset, end: offset + line.length,
          target: marker[1].replace(/^([`"'])(.*)\1$/, '$2'), label: '', explicit: true });
        offset += line.length + 1;
      }
    }
    node.children?.forEach(visit);
  }
  visit(markdown.parse(text));
  return refs.sort((a, b) => a.start - b.start);
}

function localTarget(target: string, workspace: string): string | undefined {
  if (/^localfile:\/\/\//i.test(target)) target = target.replace(/^localfile:/i, 'file:');
  if (/^file:/i.test(target)) {
    const url = new URL(target);
    if (url.hostname) return undefined;
    target = fileURLToPath(url);
  } else {
    if (/^[a-z][\w+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return undefined;
    try { target = decodeURIComponent(target); } catch { /* A literal percent is valid in a local filename. */ }
  }
  if (!target || target.startsWith('#') || /^[\\/]{2}/.test(target) || target.includes('\0')) return undefined;
  return path.resolve(workspace, target);
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

async function readDeliveryFile(canonical: string, name: string): Promise<string> {
  // Do not block a turn opening a named pipe. Read at most the size that was approved.
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Expected a regular file');
    if (stat.size > MAX_FILE_BYTES) throw new ImFileDeliveryError(name, new Error('File exceeds the 15 MiB limit'));
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new ImFileDeliveryError(name, new Error('File changed during delivery'));
      offset += bytesRead;
    }
    return bytes.toString('base64');
  } finally {
    await handle.close();
  }
}

/** Recover a single image explicitly offered in the final answer to a request for delivery here. */
export function recoverImImageReply(request: string, reply: string, workspace: string): string {
  const instruction = request.trim();
  if (!/图|照片|screenshot|image|photo|picture/iu.test(instruction)) return reply;
  if (/不要|别发|勿发|无需|不用|只.{0,5}(?:路径|链接)|do not|don't|only (?:the )?(?:path|link)/iu.test(instruction)) return reply;
  const sendHere = /(?:发(?:送)?|传|贴)(?:给我|我|过?来|到这里|到本群)|(?:截|搜|找|发|传).{0,24}(?:图|照).{0,6}给我|需要原图/u;
  const capture = /^(?:请)?(?:帮我|给我)?(?:截(?:一张|个)?(?:桌面|屏幕)?图|拍个截图)[。！!？?]?$/u;
  const sendImage = /^(?:请)?(?:帮我|给我)?(?:发|发送|传)(?:一张|张).{0,24}(?:图|图片|照片)[吧。！!？?]?$/u;
  const sendEnglish = /\b(?:send|share|post)\s+(?:me\b|here\b|.*\b(?:here|to me)\b)/iu;
  if (!sendHere.test(instruction) && !capture.test(instruction) && !sendImage.test(instruction) && !sendEnglish.test(instruction)) return reply;

  const references = findReferences(reply);
  if (references.some(ref => ref.explicit || (!/^https?:/i.test(ref.target) && IMAGE_FILENAME.test(ref.target)))) return reply;
  const candidates = new Map<string, { start: number; end: number }[]>();
  function visit(node: MarkdownNode) {
    if (['blockquote', 'code', 'link', 'image'].includes(node.type)) return;
    const value = node.type === 'text' ? node.value?.replace(/^(?:图片|截图|文件)?(?:路径)?[：:]\s*/u, '').trim() : node.value?.trim();
    if ((node.type === 'inlineCode' || node.type === 'text') && value && IMAGE_FILENAME.test(value)
      && (path.isAbsolute(value) || /^\.\.?[\\/]/.test(value) || (node.type === 'inlineCode' && !/[\\/:]/.test(value)))) {
      const local = localTarget(value, workspace);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (local && inside(workspace, local) && start !== undefined && end !== undefined) {
        const textOffset = reply.slice(start, end).indexOf(value);
        const occurrences = candidates.get(local) ?? [];
        occurrences.push({ start: node.type === 'text' ? start + Math.max(0, textOffset) : start, end });
        candidates.set(local, occurrences);
      }
    }
    node.children?.forEach(visit);
  }
  visit(markdown.parse(reply));
  if (candidates.size !== 1) return reply;
  const [target, occurrences] = [...candidates][0];
  let text = reply;
  for (const { start, end } of occurrences.reverse()) {
    text = text.slice(0, start) + path.basename(target) + text.slice(end);
  }
  return text + '\n\nMEDIA:' + pathToFileURL(target).href;
}

/** Recover a workspace deliverable when the assistant offered its path instead of an attachment. */
export async function recoverImFileReply(
  request: string, reply: string, workspace: string,
  history: ReadonlyArray<{ type: string; content: string; metadata?: Record<string, unknown> }> = [],
): Promise<string> {
  if (hasImFileReference(reply)) return reply;
  const instruction = request.trim();
  let named = /^(?:请|麻烦)?(?:把|将)(?:桌面上?的)?(.+?\.[a-z0-9]{1,12})(?:文件|图片|文档)?(?:发送|发|传)给我[吧。！!？?]?$/iu.exec(instruction)?.[1];
  if (!named) {
    const selection = /^(?:就是|就选|选)?(?:你|上面|刚才)?(?:的)?表格?(?:里|中)(?:的)?第([一二三四五六七八九]|[1-9]\d*)个文件[。！!]?$/u.exec(instruction);
    if (selection) {
      const previous = history.filter(m => m.type === 'user' || (m.type === 'assistant' && !m.metadata?.isThinking));
      const offer = previous.at(-1);
      const ask = previous.at(-2);
      // Inferring delivery from a table selection requires an affirmative request.
      // A question or a negated instruction can end with the same “发给我” suffix.
      const priorRequest = ask?.type === 'user' ? ask.content.trim() : '';
      const requestedDelivery = /^(?:请|麻烦)?(?:把|将)[^，,。！？!?；;\n]+(?:发送|发|传)给我[吧。！!]?$/u.test(priorRequest)
        && !/[不别勿莫]|能否|是否/u.test(priorRequest);
      if (offer?.type === 'assistant' && requestedDelivery) {
        const ordinal = Number(selection[1]) || '一二三四五六七八九'.indexOf(selection[1]) + 1;
        const tables = offer.content.match(/^\|[^\n]+\|[ \t]*\r?\n\|[ :|-]+\|[ \t]*\r?\n(?:\|[^\n]+\|[ \t]*(?:\r?\n|$))+/gm);
        if (tables?.length === 1) {
          const row = tables[0].trim().split('\n')[ordinal + 1];
          named = row?.match(/^\|\s*`([^`|*/\\?]+\.[a-z0-9]{1,12})`\s*\|/iu)?.[1];
        }
      }
    }
  }
  const imageRequested = /^(?:请|麻烦)?(?:把|将)?(?:这张|那张)(?:图片?|照片|截图)(?:发送|发|传)给我[吧。！!？?]?$/u.test(instruction);
  const sendImageResult = /^(?:请|麻烦)?(?:帮我|给我)?(?:截(?:一张|张)?(?:桌面|屏幕)?图|截屏|(?:搜索|搜|找)(?:一张|张)[^，,。！？!?；;\n]{0,60}(?:图片|照片|图))[，,\s]*(?:并|然后|再)?(?:把|将)?(?:原图|图片|截图|它)?(?:发送|发|传)(?:给我|过来)[吧。！!]?$/u.test(instruction)
    && !/[不别勿莫]/u.test(instruction);
  if (!named && !imageRequested && !sendImageResult) return reply;
  const document: MarkdownNode = markdown.parse(reply);
  if (named || sendImageResult) {
    const candidates = new Set<string>();
    function visit(node: MarkdownNode) {
      if (node.type === 'blockquote' || node.type === 'code') return;
      if (node.type === 'inlineCode' && node.value && path.isAbsolute(node.value)
        && (named ? path.basename(node.value) === named : /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(node.value))
        && inside(workspace, node.value)) {
        candidates.add(path.resolve(node.value));
      }
      node.children?.forEach(visit);
    }
    visit(document);
    if (candidates.size === 1) return 'MEDIA:' + pathToFileURL([...candidates][0]).href;
    return reply;
  }
  const listPaths: string[] = [];
  for (const list of document.children ?? []) {
    if (list.type !== 'list') continue;
    for (const item of list.children ?? []) {
      const offered = item.children?.[0]?.children?.[0];
      if (offered?.type === 'inlineCode' && offered.value && /\.(?:jpe?g|png|webp|gif)$/i.test(offered.value)) {
        listPaths.push(offered.value);
      }
    }
  }
  if (!listPaths.length) return reply;
  try {
    const root = await realpath(workspace);
    let original: string | undefined;
    let target = '';
    for (const candidate of new Set(listPaths)) {
      if (!path.isAbsolute(candidate) || !inside(workspace, candidate)) return reply;
      const canonical = await realpath(candidate);
      if (!inside(root, canonical)) return reply;
      const bytes = await readDeliveryFile(canonical, path.basename(candidate));
      if (original !== undefined && bytes !== original) return reply;
      original = bytes;
      if (!target) target = candidate;
    }
    return 'MEDIA:' + pathToFileURL(target).href;
  } catch {
    return reply;
  }
}

/** Convert explicit deliverables in the assistant's final reply. Code examples and web links stay text. */
export async function deliverImReplyFiles(
  text: string, workspace: string,
  send: (file: { name: string; dataBase64: string }) => Promise<Record<string, unknown>>,
  linkedImagesOnly = false,
): Promise<{ text: string; receipt?: Record<string, unknown> }> {
  if (!hasImFileReference(text)) return { text };
  const refs = findReferences(text);
  const delivered = new Set<string>();
  let receipt: Record<string, unknown> | undefined;
  let result = '';
  let cursor = 0;
  let canonicalRoot: string | undefined;
  for (const ref of refs) {
    if (ref.start < cursor) continue;
    let name = path.basename(ref.target);
    try {
      const local = localTarget(ref.target, workspace);
      if (!local) {
        if (ref.explicit) throw new Error('Expected a local workspace file');
        continue;
      }
      // On image-enabled channels ordinary document links keep their original meaning.
      if (linkedImagesOnly && !ref.explicit && !ref.image && !IMAGE_FILENAME.test(local)) continue;
      name = path.basename(local);
      if (!inside(workspace, local)) throw new Error('File is outside the session workspace');
      canonicalRoot ??= await realpath(workspace);
      const canonical = await realpath(local);
      if (!inside(canonicalRoot, canonical)) throw new Error('File resolves outside the session workspace');
      if (!delivered.has(canonical)) {
        const dataBase64 = await readDeliveryFile(canonical, name);
        try {
          receipt = await send({ name, dataBase64 });
        } catch (error) {
          throw new ImFileDeliveryError(name, error);
        }
        delivered.add(canonical);
      }
      result += text.slice(cursor, ref.start) + ref.label;
      cursor = ref.end;
    } catch (error) {
      if (error instanceof ImFileDeliveryError) throw error;
      // Ordinary Markdown may link to a directory, documentation or a missing file.
      if (ref.explicit || ref.image) throw new ImFileDeliveryError(name, error);
    }
  }
  if (!delivered.size) return { text };
  return { text: (result + text.slice(cursor)).trim(), receipt };
}
