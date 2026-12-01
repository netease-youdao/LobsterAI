import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { Node } from 'unist';

import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';

const FILE_PLATFORMS = new Set<RetainedImPlatform>([
  RetainedImPlatform.WeCom, RetainedImPlatform.QQ, RetainedImPlatform.Popo,
  RetainedImPlatform.Telegram, RetainedImPlatform.Discord,
]);
const markdown = unified().use(remarkParse);
// Keep the base64 payload within the channel bridge's 32 MiB request budget.
const MAX_FILE_BYTES = 15 * 1024 * 1024;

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
  children?: MarkdownNode[];
}

interface Reference {
  start: number;
  end: number;
  target: string;
  label: string;
  explicit: boolean;
}

function findReferences(text: string): Reference[] {
  const refs: Reference[] = [];
  function visit(node: MarkdownNode) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if ((node.type === 'link' || node.type === 'image') && node.url) {
      const source = text.slice(start, end);
      const label = source.slice(source.indexOf('[') + 1, source.lastIndexOf(']'));
      refs.push({ start, end, target: node.url, label, explicit: false });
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

/** Convert explicit deliverables in the assistant's final reply. Code examples and web links stay text. */
export async function deliverImReplyFiles(
  text: string, workspace: string,
  send: (file: { name: string; dataBase64: string }) => Promise<Record<string, unknown>>,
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
      if (!local) continue;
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
      if (ref.explicit) throw new ImFileDeliveryError(name, error);
    }
  }
  return { text: (result + text.slice(cursor)).trim(), receipt };
}
