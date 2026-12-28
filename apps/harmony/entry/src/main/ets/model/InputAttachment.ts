import type { ToolBlock } from './ToolCalls';

export interface InputMetadata {
  assetId: string;
  version: string;
  fileName: string;
  mimeType: string;
  sizeBytes: string;
  sha256: string;
  status: string;
}

function readyAttachment(block: ToolBlock): boolean {
  return block.type === 'attachment' && block.availability === 'ready' && !!block.assetId && !!block.version;
}

export function isDirectoryAttachment(mimeType?: string): boolean {
  return mimeType?.toLowerCase() === 'inode/directory';
}

export function inputFileEnabled(block: ToolBlock): boolean {
  return readyAttachment(block) && !block.mimeType?.startsWith('image/');
}

export function inputImageEnabled(block: ToolBlock): boolean {
  return block.type === 'attachment' && block.availability === 'ready' &&
    !!block.assetId?.trim() && !!block.mimeType?.startsWith('image/');
}

export function userAttachmentGroups<T>(files: T[], isImage: (file: T) => boolean): T[][] {
  const groups: T[][] = [];
  let images: T[] = [];
  for (const file of files) {
    if (isImage(file)) {
      if (!images.length) groups.push(images);
      images.push(file);
    } else {
      groups.push([file]);
      images = [];
    }
  }
  return groups;
}

export function inputImageColumns(count: number): number {
  return count === 2 || count === 4 ? 2 : 3;
}

export function inputAssetPath(asset: string, session: string, message: string, content: boolean): string {
  if (![asset,session,message].every(value => value.trim().length > 0)) { throw new Error('Invalid attachment identity'); }
  return '/api/remote/v1/input-assets/' + encodeURIComponent(asset) + (content ? '/content' : '') +
    '?sessionId=' + encodeURIComponent(session) + '&messageId=' + encodeURIComponent(message);
}

export function matchesInputFile(block: ToolBlock, m: InputMetadata): boolean {
  return readyAttachment(block) && m.status === 'ready' && block.assetId === m.assetId && block.version === m.version &&
    !!m.fileName && block.name === m.fileName && !!m.mimeType && block.mimeType === m.mimeType &&
    String(block.sizeBytes) === m.sizeBytes && (!block.sha256 || m.sha256 === block.sha256) && /^[1-9][0-9]*$/.test(m.sizeBytes) &&
    Number(m.sizeBytes) <= 128 * 1024 * 1024 && /^[0-9a-f]{64}$/.test(m.sha256);
}
