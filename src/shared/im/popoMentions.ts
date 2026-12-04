import { RetainedImPlatform } from '../dshEngine/hostConstants';
import { ImPeerKind, parseImConversationId, PlatformRegistry } from '../platform';

// POPO accepts an account address or a numeric AppID. Display names and
// broadcast aliases cannot identify an individual recipient.
export function isPopoMentionUid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^(?:[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\d+)$/.test(value);
}

export function isPopoGroupDelivery(channel?: string, to?: string): boolean {
  if (!channel || !to || PlatformRegistry.platformOfChannel(channel) !== RetainedImPlatform.Popo) return false;
  const peer = parseImConversationId(to);
  return peer.peerKind === ImPeerKind.Group || /^\d+$/.test(to);
}
