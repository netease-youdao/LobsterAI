import path from 'node:path';

import { LibraryArtifactType } from '../../shared/library/constants';
import type { RemoteOwner } from '../../shared/remote/constants';
import { negotiatedArtifactRule, type RemoteFilePolicy } from '../../shared/remote/files';
import { captureDocumentPreviewOnly } from './remoteDocumentPreviewOnly';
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

export async function captureCompatibleWordPreview(
  name: string, snapshot: RemoteFileSnapshot, policy: RemoteFilePolicy, context: Context,
): Promise<RemoteFileSnapshot | undefined> {
  if (path.extname(name).toLowerCase() !== '.docx' || !policy.artifactPreview?.compatiblePreview
    || negotiatedArtifactRule(policy, name)?.previewKind !== LibraryArtifactType.Document) return;
  const pdf = negotiatedArtifactRule(policy, 'preview.pdf');
  if (pdf?.previewKind !== LibraryArtifactType.Document) return;
  const size = Number(snapshot.sizeBytes);
  const maxOutputBytes = Math.min(Number(pdf.maxFileBytes), Number(policy.limits.maxTaskArtifactBytes) - size, REMOTE_FILE_CACHE_BYTES - size);
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) return;
  try {
    return await captureDocumentPreviewOnly(name, snapshot, { ...context, complexOnly: true, maxOutputBytes });
  } catch {
    context.assert();
    remoteFileDiagnostic('compatible_preview_unavailable', { reason: 'DOCUMENT_RENDER_FAILED' });
    return undefined;
  }
}
