const secretFieldName = /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|(?:proxy[_-]?)?authorization|password|passwd|secret|client[_-]?secret|cookie|set[_-]?cookie)$/iu;
// Header values can contain multiple cookie pairs or an authorization scheme and credential.
// Quoted values stop at their closing quote so other fields in serialized JSON stay readable.
const credentialAssignment = /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|(?:proxy[_-]?)?authorization|password|passwd|secret|client[_-]?secret|cookie|set[_-]?cookie)\b["']?[ \t]*[:=][ \t]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|[^\r\n]*)/giu;
const hidden = '[redacted]';

export function redactReplyText(text: string): string {
  return text.replace(credentialAssignment, (_value, prefix: string) => prefix + hidden)
    .replace(/\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]');
}

/** Inspect immutable display bytes without changing the representation or its hash. */
export function hasUnmaskedReplyText(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  for (const match of value.matchAll(credentialAssignment)) {
    const assigned = match[0].slice(match[1].length);
    if (assigned && assigned !== hidden && assigned !== JSON.stringify(hidden) && assigned !== `'${hidden}'`) return true;
  }
  return /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/iu.test(value);
}

export function redactReplyValue(value: unknown): unknown {
  if (typeof value === 'string') return redactReplyText(value);
  if (Array.isArray(value)) return value.map(redactReplyValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, secretFieldName.test(key) ? hidden : redactReplyValue(item)]));
  }
  return value;
}
