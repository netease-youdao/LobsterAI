import type { AvailabilityRequest } from './remoteAvailabilityStore';
import { hasUnmaskedReplyText } from './remoteTextRedaction';

/** Only the user-visible fields whose projection changed are candidates. IDs and hashes are opaque. */
function unsafeSessionPreviews(records: unknown): boolean {
  return Array.isArray(records) && records.some(record =>
    hasUnmaskedReplyText(record?.payload?.session?.preview) || hasUnmaskedReplyText(record?.payload?.session?.title));
}

export function unsafePublication(request: AvailabilityRequest): boolean {
  const { body } = request;
  if (request.lane === 'control') return unsafeSessionPreviews(body.facts) || unsafeSessionPreviews(body.records);
  const payload = body.payload;
  if (!payload) return false;
  return [payload.preview, payload.name, payload.summary].some(hasUnmaskedReplyText)
    || Array.isArray(payload.blocks) && payload.blocks.some((block: Record<string, unknown>) =>
      hasUnmaskedReplyText(block?.text) || hasUnmaskedReplyText(block?.toolName)
      || Object.values(block?.display || {}).some(hasUnmaskedReplyText));
}
