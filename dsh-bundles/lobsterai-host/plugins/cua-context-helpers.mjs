// DSH 0.4.0-rc.1 combines its operation catalog, platform-specific guidance
// and mandatory rules in a single runtime skill. Only defer method entries.
// Leave free-standing guidance and the entire rules section verbatim.
const sections = {
  discovery: 'Setup and discovery:',
  accessibility: '## Accessibility tree',
  screenshots: '## Screenshots',
  mouse: '## Simulated mouse',
  keyboard: '## Simulated keyboard',
};
export const topics = Object.keys(sections);
const apiHeading = '# CUA API reference and platform rules';
const platformHeading = '## Platform rules';
const rulesHeading = '# Acting on the user’s computer';
const referenceHint = 'inspect(await cua.reference(';

// Retain inline warnings about implicit launches, foreground/input effects
// and unsafe retries even before the agent asks for a method signature.
const inlineNotes = new Set([
  'cua.getApp', 'app.getWindow', 'app.launch', 'app.activate', 'typeText', 'paste',
  'mouseMove', 'toggleMouse',
]);

export function splitCuaGuide(text) {
  if (typeof text !== 'string' || !text.includes(apiHeading) || text.includes(referenceHint)) return;
  const start = text.indexOf(sections.discovery);
  const end = text.indexOf(platformHeading);
  if (start <= text.indexOf(apiHeading) || end <= start || text.indexOf(rulesHeading) <= end) return;
  const catalog = text.slice(start, end);
  const references = {};
  let index = '';
  let offset = 0;
  for (const [i, topic] of topics.entries()) {
    const heading = sections[topic];
    const boundary = i + 1 === topics.length ? catalog.length : catalog.indexOf(sections[topics[i + 1]], offset);
    if (!catalog.startsWith(heading, offset) || boundary <= offset) return;
    references[topic] = catalog.slice(offset, boundary).trimEnd();
    const methods = [];
    const notes = [];
    for (const line of references[topic].split('\n').slice(1)) {
      const method = /^- ([\w.]+)\(/.exec(line);
      if (!method) {
        if (line.trim()) notes.push(line);
        continue;
      }
      methods.push(method[1]);
      if (inlineNotes.has(method[1])) {
        const separator = line.indexOf(' — ');
        notes.push(separator < 0 ? line : '- ' + method[1] + line.slice(separator));
      }
    }
    if (!methods.length) return;
    index += topic + ': ' + methods.join(', ') + '\n';
    if (notes.length) index += notes.join('\n') + '\n';
    offset = boundary;
  }
  const hint = 'Read signatures and usage notes for the relevant topic inside cua_run_code before using unfamiliar methods. '
    + 'For example: inspect(await cua.reference("mouse")). Only inspect the observations you need.\n';
  return { references, brief: text.slice(0, start) + hint + index + '\n' + text.slice(end) };
}

function isOfficialGuide(content) {
  return content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string'
    && content[0].text.startsWith('<skill_content name="computer-use">')
    && content[0].text.includes('Resources for this skill are managed by provider "dsh-cua".');
}

// Only compact direct, repeated reads. Keep the output of an arbitrary
// program intact, even when two writes happen to print the same payload.
function observationCode(call) {
  try {
    const { code } = JSON.parse(call.arguments);
    return typeof code === 'string'
      && /^\s*inspect\(\s*await\s+[\w$]+\.(?:getWindows|getAccessibilityTree|getScreenshot|getState|listApps)\(\s*\)\s*\)\s*;?\s*$/.test(code)
      ? code : undefined;
  } catch {
    return undefined;
  }
}

// Only project model input. The desktop, durable history and approval records
// retain the original output. Preserve every invocation/result pair.
export function projectCuaContext(messages) {
  if (!Array.isArray(messages)) return messages;
  const calls = new Map();
  let copy;
  let guide;
  let last;
  for (const [i, message] of messages.entries()) {
    if (!Array.isArray(message?.content)) continue;
    if (message.role === 'assistant') {
      for (const part of message.content) {
        if (part?.type === 'tool-call' && part.id) calls.set(part.id, part);
      }
      continue;
    }
    if (message.role === 'user') {
      last = undefined;
      continue;
    }
    if (message.role !== 'tool') continue;
    const call = calls.get(message.toolCallId);
    const previous = last;
    last = undefined;
    if (message.isError || message.source?.kind !== 'tool' || message.source.callId !== message.toolCallId) continue;
    const { content } = message;
    let replacement;
    if (call?.name === 'skill' && isOfficialGuide(content)) {
      const text = content[0].text;
      const split = splitCuaGuide(text);
      if (!split) continue;
      replacement = guide === text ? 'The same Computer Use instructions are already present above.' : split.brief;
      guide = text;
    } else if (call?.name === 'cua_run_code' && content.length && content.every(part =>
      (part?.type === 'text' && typeof part.text === 'string') || (part?.type === 'image' && part.attachment))) {
      const code = observationCode(call);
      if (!code) continue;
      if (!content.some(part => part.type === 'image' || part.text.length > 1024)) continue;
      // Compare complete immutable attachment references, never just window
      // names, coordinates or OCR. Any intervening action breaks the chain.
      last = { code, value: JSON.stringify(content) };
      if (previous?.code === code && previous.value === last.value) {
        replacement = 'Repeated computer observation identical to the preceding result.';
      }
    }
    if (replacement === undefined) continue;
    copy ??= messages.slice();
    copy[i] = { ...message, content: [{ type: 'text', text: replacement }] };
  }
  return copy ?? messages;
}
