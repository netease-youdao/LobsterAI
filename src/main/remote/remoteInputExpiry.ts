import { randomUUID } from 'crypto';

import type { RemoteInputAsset } from '../../shared/remote/input';
import { payloadHash, sameOwner } from './canonical';
import type { AvailabilityContext } from './remoteAvailabilityPublisher';
import type { AvailabilityRequest } from './remoteAvailabilityStore';
import type { DesktopMessageAssetJob } from './remoteDesktopAssetUpload';
import type { RemoteFileSnapshot } from './remoteFileSnapshots';
import type { RemoteStore } from './remoteStore';

interface InputJob extends DesktopMessageAssetJob {
  environment?: string; localSessionId: string; snapshot?: RemoteFileSnapshot; availability: string;
  uploadedAsset?: RemoteInputAsset; expiryRetried?: boolean;
}
export interface InputExpiry { resolving?: string; handles: string[] }

export function inputExpiryKey(sessionId: string, deviceId: string, messageId: string): string {
  return 'liveInputExpiry:' + payloadHash([sessionId, deviceId, messageId]);
}

export function readyInputIds(request: AvailabilityRequest): string[] {
  const { objectKind, objectId, payload } = request.body;
  if (objectKind !== 'message' || payload?.role !== 'user' || payload.messageId !== objectId || !Array.isArray(payload.blocks)) return [];
  return payload.blocks.filter((b: Record<string, unknown>) => b?.type === 'attachment' && b.availability === 'ready'
    && typeof b.assetId === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(b.assetId)).map((b: { assetId: string }) => b.assetId);
}

// Only the issuing desktop may inspect unbound input handles. A 410 names the
// publication, so preserve independently verified siblings on multi-file inputs.
export async function prepareInputExpiry(store: RemoteStore, context: AvailabilityContext, request: AvailabilityRequest,
  read: (id: string) => Promise<Record<string, string>>, current: () => boolean): Promise<() => void> {
  const { objectId, sessionId } = request.body;
  const key = inputExpiryKey(sessionId, context.deviceId, objectId);
  const ids = readyInputIds(request);
  const failed = new Set(ids);
  const retries = new Map<string, InputJob>();
  const jobs = store.entries<InputJob>(`desktopAsset:${objectId}:`, '', 20);
  for (const { key: jobKey, value: job } of jobs) {
    const asset = job?.uploadedAsset;
    if (!asset || !failed.has(asset.assetId) || job.availability !== 'ready' || !sameOwner(job.owner, context.owner)
      || job.localSessionId !== request.localId || job.messageId !== objectId || job.deviceId !== context.deviceId
      || job.sessionId !== sessionId || job.environment !== context.environment || job.assetId !== asset.assetId) continue;
    if (!current()) break;
    if (ids.length > 1) {
      const state = await read(asset.assetId);
      if (state.assetId !== asset.assetId || state.version !== asset.version) throw new Error('REMOTE_INPUT_ASSET_IDENTITY_INVALID');
      if (state.status === 'ready' && Date.parse(state.expiresAt) > Date.parse(state.serverTime)) {
        failed.delete(asset.assetId);
        continue;
      }
    }
    // Upload completion normally removes the private cache. Never recapture a mutable original.
    if (!current() || job.expiryRetried || !job.snapshot?.sha256 || job.snapshot.sha256 !== asset.sha256
      || job.snapshot.sizeBytes !== asset.sizeBytes) continue;
    const { verifyRemoteFileSnapshot } = await import('./remoteFileSnapshots');
    const hash = await verifyRemoteFileSnapshot(job.snapshot, current).catch((): null => null);
    if (hash === asset.sha256) retries.set(jobKey, job);
  }
  return () => store.transaction(() => {
    const previous = store.get<InputExpiry>(key);
    if (!current() || previous?.resolving !== request.key) throw new Error('REMOTE_INPUT_EXPIRY_CONTEXT_CHANGED');
    const handles = new Set(previous.handles);
    for (const id of failed) handles.add(id);
    store.put(key, { resolving: request.key, handles: [...handles] });
    for (const [jobKey, job] of retries) {
      if (payloadHash(store.get(jobKey)) !== payloadHash(job)) continue;
      const next: Record<string, unknown> = { ...job, availability: 'desktop_only', expiryRetried: true, uploadRequestId: randomUUID() };
      for (const field of ['assetId', 'uploadedAsset', 'reason', 'retry', 'retryAt']) delete next[field];
      store.put(jobKey, next);
      store.markFilesDirty(request.localId);
    }
  });
}
