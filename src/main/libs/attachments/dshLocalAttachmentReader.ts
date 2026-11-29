import fs from 'node:fs/promises';
import path from 'node:path';

import type { DshFileAttachmentRef } from '../../../shared/attachments/types';

const FILE_ATTACHMENT_ID_PATTERN = /^sha256:([a-f0-9]{64})$/;

/**
 * Resolves the absolute content-addressed file path inside DSH's
 * `LocalAttachmentStore` (`<dshHome>/attachments/v1/files/<prefix>/<sha256>/<name>`).
 * Returns `null` if the reference digest or leaf name is malformed or attempts traversal.
 */
export function resolveDshLocalFileAttachmentPath(
  dshHomeDir: string,
  ref: DshFileAttachmentRef,
): string | null {
  const match = FILE_ATTACHMENT_ID_PATTERN.exec(ref.attachmentId);
  if (!match) return null;
  const sha256 = match[1];
  const leaf = ref.name?.trim() ?? '';
  if (!leaf || leaf === '.' || leaf === '..' || leaf.includes('/') || leaf.includes('\\')) {
    return null;
  }
  const root = path.resolve(dshHomeDir, 'attachments', 'v1', 'files', sha256.slice(0, 2), sha256);
  const fullPath = path.resolve(root, leaf);
  if (path.dirname(fullPath) !== root) return null;
  return fullPath;
}

export async function readDshLocalFileAttachment(
  dshHomeDir: string,
  ref: DshFileAttachmentRef,
): Promise<Buffer | null> {
  const fullPath = resolveDshLocalFileAttachmentPath(dshHomeDir, ref);
  if (!fullPath) return null;
  try {
    return await fs.readFile(fullPath);
  } catch {
    return null;
  }
}
