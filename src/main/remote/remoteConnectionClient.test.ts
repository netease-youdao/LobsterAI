import { expect, test, vi } from 'vitest';

import { RemoteConnectionReleaseState, RemoteDeviceConnectionState } from '../../shared/remote/connections';
import { RemoteSyncErrorCode, RemoteSyncErrorMessage } from '../../shared/remote/constants';
import { RemoteConnectionClient } from './remoteConnectionClient';
import { RemoteSyncStateError } from './remoteRetention';

test('starts a new receipt deduplication context after account or mode reset', async () => {
  const retry = vi.fn();
  const client = new RemoteConnectionClient({
    guard: () => () => undefined,
    ensure: async () => true,
    deviceId: () => 'device',
    observe: vi.fn(),
    retry,
    request: async () => ({ requestId: 'same-id', deviceId: 'device', connectionVersion: '1',
      connectionState: RemoteDeviceConnectionState.Removed, releaseState: RemoteConnectionReleaseState.Released, nextAction: '' }),
  });
  await client.operation('same-id');
  await client.operation('same-id');
  expect(retry).toHaveBeenCalledTimes(1);
  client.reset();
  await client.operation('same-id');
  expect(retry).toHaveBeenCalledTimes(2);
});

test('pauses connection queries after a damaged archive until the client is reset', async () => {
  const ensure = vi.fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new RemoteSyncStateError(RemoteSyncErrorMessage.ArchiveDamaged, RemoteSyncErrorCode.ArchiveDamaged));
  const request = vi.fn(async () => ({ observedAt: new Date().toISOString(), presenceAvailable: true,
    quota: { maxOnlineDesktops: 5, onlineSlotsUsed: 0, scope: 'account_scope' }, currentDevice: null, connections: [] }));
  const client = new RemoteConnectionClient({
    guard: () => () => undefined,
    ensure,
    deviceId: () => 'device',
    observe: vi.fn(),
    retry: vi.fn(),
    request,
  });

  await expect(client.query()).rejects.toMatchObject({ code: RemoteSyncErrorCode.ArchiveDamaged });
  await expect(client.query()).rejects.toMatchObject({ code: RemoteSyncErrorCode.ArchiveDamaged });
  expect(ensure).toHaveBeenCalledTimes(1);

  client.reset();
  ensure.mockResolvedValue(true);
  await expect(client.query()).resolves.toMatchObject({ supported: true, connections: [] });
  expect(ensure).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(1);
});
