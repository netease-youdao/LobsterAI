import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { RemoteOwner } from '../../shared/remote/constants';
import { captureRemoteFileSnapshot, remoteFileCacheDirectory, type RemoteFileSnapshot } from './remoteFileSnapshots';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

export async function captureWorkbookPreviewOnly(snapshot: RemoteFileSnapshot,
  context: { cacheRoot: string; owner: RemoteOwner; assert(): void }, legacy = false): Promise<RemoteFileSnapshot | undefined> {
  context.assert();
  if (!snapshot.sha256 || Number(snapshot.sizeBytes) > 32 * 1024 * 1024
    || path.dirname(snapshot.path) !== remoteFileCacheDirectory(context.cacheRoot, context.owner)) return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-workbook-preview-'));
  const target = path.join(directory, 'preview.xlsx');
  try {
    const worker = new Worker(remoteWorkerPath(RemoteWorkerFile.WorkbookPreview), {
      workerData: { source: snapshot.path, target, sha256: snapshot.sha256, legacy },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let guard: ReturnType<typeof setInterval> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
    const converted = await new Promise<boolean>(resolve => {
      guard = setInterval(() => { try { context.assert(); } catch { resolve(false); } }, 100);
      timeout = setTimeout(() => resolve(false), 30_000);
      worker.once('message', value => resolve(value === true));
      worker.once('error', () => resolve(false));
      worker.once('exit', () => resolve(false));
    }).finally(async () => { clearInterval(guard); clearTimeout(timeout); await worker.terminate(); });
    context.assert();
    if (converted) return await captureRemoteFileSnapshot(target, context.cacheRoot, context.owner, 32 * 1024 * 1024, context.assert);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
