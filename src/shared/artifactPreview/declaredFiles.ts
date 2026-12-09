const MAX_DELIVERED_FILES = 20;
const IMAGE_DELIVERY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.svg']);
type DeliveryPathResolver = (target: string, markdown: boolean, cwd?: string) => string | null;

/** Conservatively omit code examples; an unclosed fence or code span cannot declare a delivery. */
function withoutCode(content: string): string {
  let fence: string | undefined;
  const prose = content.split(/\r?\n/u).map(line => {
    const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/u, '');
    if (fence) {
      const closing = unquoted.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/u)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      return '';
    }
    const opening = unquoted.match(/^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/u)?.[1];
    if (opening) { fence = opening; return ''; }
    return /^(?: {4}|\t)/u.test(unquoted) ? '' : line;
  }).join('\n');
  let result = '', cursor = 0;
  while (cursor < prose.length) {
    const start = prose.indexOf('`', cursor);
    if (start < 0) return result + prose.slice(cursor);
    result += prose.slice(cursor, start);
    let end = start + 1;
    while (prose[end] === '`') end++;
    const delimiter = prose.slice(start, end);
    let closing = prose.indexOf(delimiter, end);
    while (closing >= 0 && (prose[closing - 1] === '`' || prose[closing + delimiter.length] === '`')) {
      closing = prose.indexOf(delimiter, closing + delimiter.length);
    }
    if (closing < 0) return result;
    result += ' ';
    cursor = closing + delimiter.length;
  }
  return result;
}

/** Relative links gain authority only from visible, unquoted final-reply text. */
function relativeDeliveryText(content: string): string {
  const hiddenTags: string[] = [];
  let comment = false, quoted = false;
  return withoutCode(content).split(/\r?\n/u).map(line => {
    if (/^[ \t]*>/u.test(line)) { quoted = true; return ''; }
    if (!line.trim()) quoted = false;
    if (quoted) return '';
    const visible = !comment && !hiddenTags.length;
    let hasHiddenMarkup = false;
    for (const token of line.matchAll(/<!--|--!?>|<\/?(think|thinking|pre|code|blockquote)\b[^>]*>/giu)) {
      if (comment) { if (token[0] === '-->' || token[0] === '--!>') comment = false; continue; }
      hasHiddenMarkup = true;
      if (token[0] === '<!--') { comment = true; continue; }
      if (token[0] === '-->' || token[0] === '--!>') continue;
      const name = token[1].toLowerCase();
      if (!token[0].startsWith('</')) hiddenTags.push(name);
      else if (hiddenTags[hiddenTags.length - 1] === name) hiddenTags.pop();
    }
    return visible && !comment && !hiddenTags.length && !hasHiddenMarkup ? line : '';
  }).join('\n');
}

export const RemoteFileDeliveryKind = { Link: 'link', Media: 'media' } as const;
export interface RemoteFileDelivery { filePath: string; kind: typeof RemoteFileDeliveryKind[keyof typeof RemoteFileDeliveryKind] }

/** Accept explicit standalone or sentence-final MEDIA directives outside examples, code and thinking. */
function mediaDeliveries(content: string, resolve: DeliveryPathResolver): string[] {
  const files: string[] = [];
  let fence: string | undefined, code: string | undefined;
  const hiddenTags: string[] = [];
  let comment = false, quotedParagraph = false, blockquoteDepth = 0;
  for (const line of content.split(/\r?\n/u)) {
    if (!line.trim()) quotedParagraph = false;
    else if (/^ {0,3}(?:>|[-+*][ \t]|\d+[.)][ \t])/u.test(line)) quotedParagraph = true;
    const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/u, '');
    if (fence) {
      const closing = unquoted.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/u)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      continue;
    }
    const opening = unquoted.match(/^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/u)?.[1];
    if (opening) { fence = opening; continue; }
    if (/^(?: {4}|\t)/u.test(unquoted)) continue;
    const visible = !code && !hiddenTags.length && !comment;
    let hasHiddenMarkup = false, hasBlockquote = blockquoteDepth > 0;
    for (const token of line.matchAll(/<!--|--!?>|`+|<\/?(think|thinking|pre|code|blockquote)\b[^>]*>/giu)) {
      if (comment) { if (token[0] === '-->' || token[0] === '--!>') comment = false; continue; }
      if (token[0] === '<!--' && !code) { comment = true; hasHiddenMarkup = true; continue; }
      if (token[0] === '-->' || token[0] === '--!>') continue;
      if (token[0][0] === '`') {
        if (hiddenTags.length) continue;
        if (code === token[0]) code = undefined;
        else if (!code) code = token[0];
      } else if (!code) {
        const name = token[1].toLowerCase();
        if (name === 'blockquote') {
          hasBlockquote = true;
          blockquoteDepth = token[0].startsWith('</') ? Math.max(0, blockquoteDepth - 1) : blockquoteDepth + 1;
          continue;
        }
        hasHiddenMarkup = true;
        if (!token[0].startsWith('</')) hiddenTags.push(name);
        else if (hiddenTags[hiddenTags.length - 1] === name) hiddenTags.pop();
      }
    }
    if (!visible || code || hiddenTags.length || comment || hasHiddenMarkup) continue;
    if ((line.match(/MEDIA:/giu) || []).length !== 1) continue;
    let target = /^ {0,3}MEDIA:[ \t]*(.+?)[ \t]*$/iu.exec(line)?.[1];
    if (!target) {
      const inline = /^ {0,3}(.+[.!。！])[ \t]*MEDIA:[ \t]*(.+?)[ \t]*$/iu.exec(line);
      if (!inline || quotedParagraph || hasBlockquote || /^ {0,3}(?:\t|#{1,6}[ \t])/u.test(line)
        || !/[\p{L}\p{N}]/u.test(inline[1]) || /`|示例|例如|举例|\b(?:example|sample)\b/iu.test(inline[1])) continue;
      target = inline[2];
    }
    const quote = target[0], closing = quote === '<' ? '>' : quote;
    if (['`', '"', "'", '<'].includes(quote)) {
      if (target.length < 3 || !target.endsWith(closing)) continue;
      target = target.slice(1, -1);
    }
    if (target.includes('`')) continue;
    const filePath = resolve(target, false);
    if (filePath && !files.includes(filePath)) files.push(filePath);
    if (files.length >= MAX_DELIVERED_FILES) break;
  }
  return files;
}

/** Explicit file/image links retain their changed-file policy; MEDIA additionally declares delivery of existing bytes. */
export function declaredArtifactFiles(content: string, cwd: string | undefined, resolve: DeliveryPathResolver, visibleOnly = false): RemoteFileDelivery[] {
  const declarations = new Map<string, RemoteFileDelivery>();
  for (const filePath of mediaDeliveries(content, resolve)) declarations.set(filePath, { filePath, kind: RemoteFileDeliveryKind.Media });
  const markdownLink = /(?<![!\\])(!?)\[[^\]\r\n]*\]\(\s*(?:<([^>\r\n]+)>|(file:\/\/[^\r\n)"<>]+?)|([^\s)]+))(?:\s+["'][^"'\r\n]*["'])?\s*\)/giu;
  const visibleRelativeLinks = new Set(cwd
    ? [...relativeDeliveryText(content).matchAll(markdownLink)].map(match => match[0]) : []);
  for (const match of (visibleOnly ? relativeDeliveryText(content) : withoutCode(content)).matchAll(markdownLink)) {
    if (declarations.size >= MAX_DELIVERED_FILES) break;
    const target = match[2] || match[3] || match[4];
    const filePath = resolve(target, true, visibleRelativeLinks.has(match[0]) ? cwd : undefined);
    if (!filePath || match[1] && !IMAGE_DELIVERY_EXTENSIONS.has(filePath.match(/\.[^./\\]+$/u)?.[0].toLowerCase() || '')) continue;
    if (!declarations.has(filePath)) declarations.set(filePath, { filePath, kind: RemoteFileDeliveryKind.Link });
  }
  return [...declarations.values()];
}

const writeTools = new Set(['write', 'edit', 'multiedit', 'write_file', 'edit_file', 'create_file']);
const shellTools = new Set(['exec', 'bash', 'pwsh']);

export function hasSuccessfulFileProducer(messages: readonly { type: string; metadata?: Record<string, unknown> }[]): boolean {
  return messages.some(result => {
    if (!result.metadata) return false;
    const resultId = result.metadata.toolUseId;
    if (result.type !== 'tool_result' || result.metadata.isFinal !== true || result.metadata.isError === true
      || result.metadata.isStreaming === true || typeof resultId !== 'string') return false;
    const call = messages.find(message => message.type === 'tool_use' && message.metadata?.toolUseId === resultId);
    const toolName = String(call?.metadata?.toolName || '').toLowerCase();
    if (writeTools.has(toolName)) return true;
    if (toolName === 'str_replace_editor') {
      const input = call?.metadata?.toolInput as { command?: string } | undefined;
      return ['create', 'str_replace', 'insert'].includes(input?.command ?? '');
    }
    const details = result.metadata.toolResultDetails as { exitCode?: unknown; status?: unknown } | undefined;
    return shellTools.has(toolName) && details?.exitCode === 0 && details.status !== 'running';
  });
}
