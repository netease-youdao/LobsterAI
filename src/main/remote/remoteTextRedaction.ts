const secretFieldName = /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|(?:proxy[_-]?)?authorization|password|passwd|secret|client[_-]?secret|cookie|set[_-]?cookie)$/iu;
// Header values can contain multiple cookie pairs or an authorization scheme and credential.
// Quoted values stop at their closing quote so other fields in serialized JSON stay readable.
const credentialAssignment = /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|(?:proxy[_-]?)?authorization|password|passwd|secret|client[_-]?secret|cookie|set[_-]?cookie)\b["']?[ \t]*[:=][ \t]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|[^\r\n]*)/giu;
const bearerToken = /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/giu;
const bearerTokenTest = /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/iu;
const hidden = '[redacted]';
const MAX_INSPECTION_DEPTH = 48;

export function redactReplyText(text: string): string {
  return text.replace(credentialAssignment, (value, prefix: string) => {
    const assigned = value.slice(prefix.length);
    if (assigned.startsWith('"')) return `${prefix}"${hidden}"`;
    if (assigned.startsWith("'")) return `${prefix}'${hidden}'`;
    return prefix + hidden;
  }).replace(bearerToken, `Bearer ${hidden}`);
}

function hasUnmaskedPlainText(value: string): boolean {
  for (const match of value.matchAll(credentialAssignment)) {
    const assigned = match[0].slice(match[1].length);
    if (assigned && assigned !== hidden && assigned !== JSON.stringify(hidden) && assigned !== `'${hidden}'`) return true;
  }
  return bearerTokenTest.test(value);
}

function hasUnmaskedStructured(value: unknown, depth: number): boolean {
  if (depth > MAX_INSPECTION_DEPTH) return true;
  if (typeof value === 'string') return hasUnmaskedReplyTextAtDepth(value, depth + 1);
  if (Array.isArray(value)) return value.some(item => hasUnmaskedStructured(item, depth + 1));
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (hasUnmaskedPlainText(key)) return true;
      if (secretFieldName.test(key)) {
        if (item !== hidden) return true;
      } else if (hasUnmaskedStructured(item, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

function hasUnmaskedReplyTextAtDepth(value: unknown, depth: number): boolean {
  if (typeof value !== 'string') return false;
  if (depth <= MAX_INSPECTION_DEPTH) {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}'))
      || (trimmed.startsWith('[') && trimmed.endsWith(']'))
      || (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
      try {
        return hasUnmaskedStructured(JSON.parse(trimmed), depth + 1);
      } catch {
        // Non-JSON text falls back to plain-text credential inspection.
      }
    }
  }
  return hasUnmaskedPlainText(value);
}

/** Inspect immutable display bytes without changing the representation or its hash. */
export function hasUnmaskedReplyText(value: unknown): boolean {
  return hasUnmaskedReplyTextAtDepth(value, 0);
}

function earliestUnsafeOffset(value: string): number {
  let earliest = -1;
  for (const match of value.matchAll(credentialAssignment)) {
    const assigned = match[0].slice(match[1].length);
    if (assigned && assigned !== hidden && assigned !== JSON.stringify(hidden) && assigned !== `'${hidden}'`) {
      if (match.index !== undefined && (earliest === -1 || match.index < earliest)) earliest = match.index;
      break;
    }
  }
  const bearer = bearerTokenTest.exec(value);
  if (bearer && (earliest === -1 || bearer.index < earliest)) earliest = bearer.index;
  return earliest;
}

/** Drop any trailing fragment cut mid-redaction so truncated previews remain publication-safe. */
export function trimTrailingUnsafeReplyText(value: string): string {
  let current = value.replace(/[\uD800-\uDBFF]$/u, '');
  while (current && hasUnmaskedReplyText(current)) {
    const offset = earliestUnsafeOffset(current);
    if (offset < 0 || offset >= current.length) return '';
    current = current.slice(0, offset).replace(/[\uD800-\uDBFF]$/u, '');
  }
  return current;
}

export function truncateRedactedChars(text: string, maxChars: number): string {
  const redacted = redactReplyText(text);
  if (redacted.length <= maxChars) return redacted.replace(/[\uD800-\uDBFF]$/u, '');
  return trimTrailingUnsafeReplyText(redacted.slice(0, maxChars));
}

export function truncateRedactedBytes(text: string, maxBytes: number): string {
  const redacted = redactReplyText(text);
  const bytes = Buffer.from(redacted);
  if (bytes.length <= maxBytes) return redacted;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return trimTrailingUnsafeReplyText(bytes.subarray(0, end).toString('utf8'));
}

export function redactReplyValue(value: unknown): unknown {
  if (typeof value === 'string') return redactReplyText(value);
  if (Array.isArray(value)) return value.map(redactReplyValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redactReplyText(key),
      secretFieldName.test(key) ? hidden : redactReplyValue(item),
    ]));
  }
  return value;
}
