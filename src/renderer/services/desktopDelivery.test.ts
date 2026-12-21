import { DesktopDeliveryAction, type DesktopDeliveryRequest,DesktopDeliveryState } from '@shared/remote/desktopDelivery';
import { RemoteFileReason } from '@shared/remote/files';
import { expect, it, vi } from 'vitest';

import { desktopFileStatus, sendDesktopFiles } from './desktopDelivery';

const item = { id: 'a', ticket: 'ticket', state: DesktopDeliveryState.Available, name: 'report.pdf', size: 145, location: '/file' };
it('submits only chosen ticket IDs, serially, and stops on account changes', async () => {
  let current = true;
  const send = vi.fn(async (_input: DesktopDeliveryRequest) => {
    current = false;
    return { state: DesktopDeliveryState.Queued };
  });
  const result = await sendDesktopFiles('session', 'epoch',
    [{ ...item, id: 'x' }, { ...item, id: 'stale', ticket: undefined }, item, { ...item, id: 'b', ticket: 'other' }],
    new Set(['stale', 'a', 'b']), () => current, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ action: DesktopDeliveryAction.Send, expectedAccountEpoch: 'epoch', sessionId: 'session', ticket: 'ticket' });
  expect(result.count).toBe(1);
  expect(result.items[2]).toMatchObject({ state: DesktopDeliveryState.Queued, ticket: undefined });
});
it('counts only accepted selections and requires refresh after a stale selection', async () => {
  const send = vi.fn().mockResolvedValueOnce({ state: DesktopDeliveryState.Changed })
    .mockResolvedValueOnce({ state: DesktopDeliveryState.Published });
  const result = await sendDesktopFiles('s', 'a', [item, { ...item, id: 'b', ticket: 'next' }],
    new Set(['a', 'b']), () => true, send);
  expect(result.count).toBe(1);
  expect(desktopFileStatus(result.items[0])).toBe('desktopDeliveryRefresh');
  expect(desktopFileStatus(result.items[1])).toBe('desktopDeliveryPublished');
  expect(desktopFileStatus({ ...item, reason: RemoteFileReason.Size })).toBe('desktopDeliverySize');
  expect(desktopFileStatus({ ...item, state: DesktopDeliveryState.Retrying })).toBe('cloudSyncFileStatusAutoRetryLater');
  expect(desktopFileStatus({ ...item, state: DesktopDeliveryState.Failed })).toBe('desktopDeliveryFailed');
});
