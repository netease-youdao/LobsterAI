import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const legacyProvider = 'legacy-openclaw';

function textBlock(text) {
  return { type: 'text', text };
}

// OpenClaw persisted inline pi-ai images. DSH owns immutable attachment
// references instead. Never send the base64 payload as prompt text.
export async function convertLegacyMessage(message, attachments) {
  const content = [];
  const parts = typeof message.content === 'string' ? [textBlock(message.content)] : message.content;
  for (const part of parts ?? []) {
    if (part.type === 'text' && typeof part.text === 'string') content.push(textBlock(part.text));
    else if (part.type === 'thinking') {
      if (part.thinking) content.push({ type: 'reasoning', text: part.thinking });
    } else if (part.type === 'toolCall' && part.id && part.name) {
      content.push({ type: 'tool-call', id: part.id, name: part.name,
        arguments: typeof part.arguments === 'string' ? part.arguments : JSON.stringify(part.arguments ?? {}) });
    } else if (part.type === 'image' && typeof part.data === 'string' && part.mimeType) {
      const attachment = await attachments.saveImage({ data: Buffer.from(part.data, 'base64'), mediaType: part.mimeType });
      content.push({ type: 'image', attachment });
    } else {
      throw new Error('Unsupported OpenClaw context block: ' + part.type);
    }
  }
  const id = randomUUID();
  if (message.role === 'toolResult' && message.toolCallId) {
    return { id, role: 'tool', content, toolCallId: message.toolCallId, isError: Boolean(message.isError),
      source: { kind: 'tool', callId: message.toolCallId } };
  }
  if (message.role === 'assistant') {
    return { id, role: 'assistant', content, source: { kind: 'model', provider: legacyProvider,
      model: message.model || legacyProvider } };
  }
  if (message.role === 'user') return { id, role: 'user', content, source: { kind: 'user' } };
  throw new Error('Unsupported OpenClaw context role: ' + message.role);
}

export function sameLegacyMessage(left, right) {
  return right != null && left.role === right.role && left.toolCallId === right.toolCallId
    && Boolean(left.isError) === Boolean(right.isError) && isDeepStrictEqual(left.content, right.content);
}

// Most of the retained tail already exists as native user, assistant and
// tool nodes. A display transcript can also omit a message or merge several.
// Store those original roles and block boundaries in checkpoint provenance.
// The content stays readable to native compaction and older clients.
export function packLegacyCheckpoint(summary, messages) {
  const content = [textBlock(summary || 'Previous OpenClaw context was reset.')];
  const replay = [];
  for (const message of messages) {
    const { content: parts, ...header } = message;
    content.push(textBlock('[Historical ' + message.role + (message.toolCallId ? ' ' + message.toolCallId : '') + ']'));
    replay.push({ header, start: content.length, types: parts.map(part => part.type) });
    for (const part of parts) {
      if (part.type === 'tool-call') content.push(textBlock(JSON.stringify(part)));
      else if (part.type === 'reasoning') content.push(textBlock(part.text));
      else content.push(part);
    }
  }
  return { content, provenance: messages.length || !summary ? { openClawReplay: { hasSummary: Boolean(summary), replay } } : {} };
}

function unpackMessage({ header, start, types }, blocks) {
  if (!Array.isArray(types) || !Number.isSafeInteger(start) || start < 1 || start + types.length > blocks.length) return;
  const content = [];
  for (const [i, type] of types.entries()) {
    const block = blocks[start + i];
    if (type === 'tool-call' && header.role === 'assistant' && block.type === 'text') {
      const call = JSON.parse(block.text);
      if (call.type !== 'tool-call' || !call.id || !call.name || typeof call.arguments !== 'string') return;
      content.push(call);
    } else if (type === 'reasoning' && header.role === 'assistant' && block.type === 'text') {
      content.push({ type, text: block.text });
    } else if ((type === 'text' || type === 'image') && block.type === type) {
      content.push(block);
    } else return;
  }
  if (header.role === 'user' && header.source?.kind === 'user'
    || header.role === 'assistant' && header.source?.kind === 'model' && header.source.provider === legacyProvider
    || header.role === 'tool' && header.source?.kind === 'tool' && header.toolCallId === header.source.callId) {
    return { ...header, content };
  }
}

/** Expand only host-authored checkpoints. Ordinary requests keep their identity. */
export function expandLegacyCheckpoints(messages) {
  if (!messages?.some(message => message.source?.kind === 'compact-checkpoint' && message.source.openClawReplay)) return messages;
  return messages.flatMap(message => {
    const { openClawReplay, ...source } = message.source ?? {};
    if (!openClawReplay || source.kind !== 'compact-checkpoint') return [message];
    const checkpoint = { ...message, source };
    try {
      const original = openClawReplay.hasSummary ? [{ ...checkpoint, content: [message.content[0]] }] : [];
      for (const entry of openClawReplay.replay) {
        const restored = unpackMessage(entry, message.content);
        if (!restored) return [checkpoint];
        original.push(restored);
      }
      return original;
    } catch {
      // Damaged or unknown provenance still carries the readable historical transcript.
      return [checkpoint];
    }
  });
}
