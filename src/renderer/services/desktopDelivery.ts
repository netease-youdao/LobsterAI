import {
  DesktopDeliveryAction, type DesktopDeliveryItem, type DesktopDeliveryRequest, type DesktopDeliveryResult, DesktopDeliveryState,
} from '@shared/remote/desktopDelivery';
import { RemoteFileReason } from '@shared/remote/files';

const unavailable = { state: DesktopDeliveryState.Unavailable } as const;
export async function desktopDelivery(input: DesktopDeliveryRequest): Promise<DesktopDeliveryResult> {
  try { return await window.electron.remote.desktopDelivery?.(input) ?? unavailable; }
  catch { return unavailable; }
}

export async function sendDesktopFiles(sessionId: string, expectedAccountEpoch: string, items: DesktopDeliveryItem[],
  selected: ReadonlySet<string>, current: () => boolean, send = desktopDelivery) {
  let count = 0;
  const updated: DesktopDeliveryItem[] = [];
  for (const item of items) {
    if (!current() || !item.ticket || !selected.has(item.id)) { updated.push(item); continue; }
    const { state } = await send({ action: DesktopDeliveryAction.Send, ticket: item.ticket, sessionId, expectedAccountEpoch });
    if (state === DesktopDeliveryState.Queued || state === DesktopDeliveryState.Published) count++;
    updated.push({ ...item, ticket: undefined, state });
  }
  return { count, items: updated };
}

export function desktopFileStatus(item: DesktopDeliveryItem): string {
  if (item.reason === RemoteFileReason.Size) return 'desktopDeliverySize';
  if (item.reason === RemoteFileReason.Type) return 'desktopDeliveryType';
  switch (item.state) {
    case DesktopDeliveryState.Available: return 'desktopDeliveryCurrent';
    case DesktopDeliveryState.Changed: return item.ticket ? 'desktopDeliveryReplaced' : 'desktopDeliveryRefresh';
    case DesktopDeliveryState.Published: return 'desktopDeliveryPublished';
    case DesktopDeliveryState.Queued: return 'desktopDeliveryQueued';
    case DesktopDeliveryState.Retrying: return 'cloudSyncFileStatusAutoRetryLater';
    case DesktopDeliveryState.Failed: return 'desktopDeliveryFailed';
    case DesktopDeliveryState.Missing: return 'desktopDeliveryMissing';
    case DesktopDeliveryState.Busy: return 'desktopDeliveryRetry';
    case DesktopDeliveryState.Restricted: return 'desktopDeliveryRestricted';
    default: return 'desktopDeliveryUnavailable';
  }
}
