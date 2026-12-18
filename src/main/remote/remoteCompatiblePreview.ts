import path from 'node:path';

import type { RemoteOwner } from '../../shared/remote/constants';
import { negotiatedArtifactRule, type RemoteFilePolicy } from '../../shared/remote/files';
import { remoteFileDiagnostic } from './remoteFileDiagnostics';
import { REMOTE_FILE_CACHE_BYTES, type RemoteFileSnapshot } from './remoteFileSnapshots';
import { captureRasterPreview } from './remoteSvgPreviewOnly';

interface Context { cacheRoot: string; owner: RemoteOwner; assert(): void }

export async function captureCompatibleImagePreview(
  name: string, snapshot: RemoteFileSnapshot, policy: RemoteFilePolicy, context: Context,
): Promise<RemoteFileSnapshot | undefined> {
  const extension = path.extname(name).toLowerCase();
  if (extension !== '.bmp' && extension !== '.avif') return;
  if (!policy.artifactPreview?.compatiblePreview || negotiatedArtifactRule(policy, name)?.previewKind !== 'image') return;

  const png = negotiatedArtifactRule(policy, 'preview.png');
  if (png?.previewKind !== 'image') return;
  const sizeBytes = Number(snapshot.sizeBytes);
  const budget = Math.min(Number(png.maxFileBytes), Number(policy.limits.maxTaskArtifactBytes) - sizeBytes, REMOTE_FILE_CACHE_BYTES - sizeBytes);
  if (!Number.isSafeInteger(budget) || budget < 1) return;

  try {
    return await captureRasterPreview(name, snapshot, { ...context, maxOutputBytes: budget });
  } catch {
    context.assert();
    remoteFileDiagnostic('compatible_preview_unavailable', { reason: 'IMAGE_DECODE_FAILED' });
    return undefined;
  }
}
