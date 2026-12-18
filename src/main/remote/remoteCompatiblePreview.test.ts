import { beforeEach, expect, it, vi } from 'vitest';

import type { RemoteFilePolicy } from '../../shared/remote/files';
import { captureCompatibleImagePreview } from './remoteCompatiblePreview';
import { captureRasterPreview } from './remoteSvgPreviewOnly';

vi.mock('./remoteSvgPreviewOnly', () => ({ captureRasterPreview: vi.fn() }));

const policy: RemoteFilePolicy = {
  policyVersion: '3', features: { inputUpload: false, desktopInputSync: false, artifactPublish: true, artifactDownload: true },
  types: [], artifactPreview: { version: '1', compatiblePreview: true, types: [
    { previewKind: 'image', extensions: ['bmp', 'avif', 'png'], maxFileBytes: '4096' },
    { previewKind: 'video', extensions: ['mov', 'mp4', 'webm'], maxFileBytes: '4096' },
  ] },
  limits: { partBytes: '4096', maxInputCount: 1, maxInputBytes: '1', maxImageBytes: '4096', maxTaskArtifactCount: 2, maxTaskArtifactBytes: '3072' },
};
const context = { cacheRoot: 'cache', owner: { userId: 'user', scopeKey: 'scope' }, assert: () => {} };
const snapshot = { path: 'original', sizeBytes: '1024', identity: 'source' };

beforeEach(() => { vi.mocked(captureRasterPreview).mockReset(); });

it.each(['drawing.BMP', 'drawing.avif'])('budgets a PNG companion for %s', async name => {
  const png = { path: 'preview.png', sizeBytes: '512', identity: 'png' };
  vi.mocked(captureRasterPreview).mockResolvedValue(png);
  await expect(captureCompatibleImagePreview(name, snapshot, policy, context)).resolves.toBe(png);
  expect(captureRasterPreview).toHaveBeenCalledWith(name, snapshot, { ...context, maxOutputBytes: 2048 });
});

it.each(['movie.mp4', 'movie.MOV', 'movie.webm', '.env.bmp'])('skips image decoding for %s', async name => {
  await expect(captureCompatibleImagePreview(name, snapshot, policy, context)).resolves.toBeUndefined();
  expect(captureRasterPreview).not.toHaveBeenCalled();
});
