export function extractPostContent(parsedContent) {
  const textParts = [];
  const resources = new Map();
  // Feishu post content may be { title, content: [[...]] } or locale-keyed { zh_cn: { title, content } }
  let postObj = parsedContent;
  if (postObj && !Array.isArray(postObj.content) && !Array.isArray(postObj.content_v2)) {
    const firstLocale = Object.values(postObj).find(
      (v) => v && typeof v === 'object' && (Array.isArray(v.content) || Array.isArray(v.content_v2) || Array.isArray(v.files)),
    );
    if (firstLocale) postObj = firstLocale;
  }
  if (typeof postObj?.title === 'string' && postObj.title.trim()) {
    textParts.push(postObj.title.trim());
  }
  const paragraphs = postObj?.content_v2?.length ? postObj.content_v2 : postObj?.content ?? [];
  for (const row of Array.isArray(paragraphs) ? paragraphs : []) {
    if (!Array.isArray(row)) continue;
    const lineParts = [];
    for (const elem of row) {
      if (!elem || typeof elem !== 'object') continue;
      if (elem.tag === 'a' && typeof elem.href === 'string' && elem.href.trim()) {
        const href = elem.href.trim();
        lineParts.push(elem.text && elem.text !== href ? `${elem.text} (${href})` : href);
      } else if (['text', 'a', 'md'].includes(elem.tag) && typeof elem.text === 'string') {
        lineParts.push(elem.text);
      } else if (elem.tag === 'img' && typeof elem.image_key === 'string' && elem.image_key.trim()) {
        const key = elem.image_key.trim();
        resources.set(key, { key, type: 'image' });
      } else if ((elem.tag === 'file' || elem.tag === 'media') && typeof elem.file_key === 'string' && elem.file_key.trim()) {
        const key = elem.file_key.trim();
        resources.set(key, { key, type: 'file', name: typeof elem.file_name === 'string' ? elem.file_name.trim() : undefined });
      }
    }
    const line = lineParts.join('').trim();
    if (line) textParts.push(line);
  }
  // Desktop clients put captioned documents beside the rich-text paragraphs.
  const fileLists = postObj === parsedContent ? [postObj?.files] : [postObj?.files, parsedContent?.files];
  for (const files of fileLists) {
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      const key = typeof file?.file_key === 'string' ? file.file_key.trim() : '';
      if (!key || file.is_folder === true) continue;
      const existing = resources.get(key);
      if (!existing || (existing.type === 'file' && !existing.name)) {
        resources.set(key, { key, type: 'file', name: typeof file.file_name === 'string' ? file.file_name.trim() : undefined });
      }
    }
  }
  return { text: textParts.join('\n').trim(), resources: [...resources.values()] };
}

export function messageContent(message) {
  try {
    return JSON.parse(message?.body?.content || '{}') ?? {};
  } catch {
    return {};
  }
}

export function describeMessage(type, content) {
  if (type === 'post') return extractPostContent(content);
  if (type === 'text') return { text: typeof content.text === 'string' ? content.text : '', resources: [] };
  const image = type === 'image';
  const key = image ? content.image_key : content.file_key;
  const resources = key && ['file', 'image', 'audio', 'media'].includes(type)
    ? [{ key, type: image ? 'image' : 'file', name: content.file_name || (image ? 'image' : type) }]
    : [];
  return { text: '', resources };
}

const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const MAX_TEXT_PER_MESSAGE = 4096;
const MAX_RESULT_TEXT = 24000;

function timestamp(value) {
  const time = Number(value);
  return Number.isSafeInteger(time) && time > 0 ? time : 0;
}

export async function getFeishuHistory(driver, request, signal) {
  const { chatId, currentMessageId, parentMessageId, threadId, direction, limit, attachment } = request;
  const fromQuote = direction === 'from_quote';
  if (!chatId || !currentMessageId || !['recent', 'from_quote'].includes(direction)
    || !Number.isInteger(limit) || limit < 1 || limit > PAGE_SIZE) throw new Error('Invalid Feishu history request');
  if (fromQuote && !parentMessageId) throw new Error('The current Feishu message has no quote');
  let until = timestamp(request.createTime);
  let thread = threadId;
  // A topic reply event can carry only a root message ID. Recover the real
  // thread container from the current message without widening to the group.
  if (!until || (thread && !thread.startsWith('omt_'))) {
    const current = await driver.fetchMessageById(currentMessageId, signal);
    if (current?.chat_id !== chatId) throw new Error('Current Feishu message is unavailable in this chat');
    until ||= timestamp(current.create_time);
    if (thread) {
      thread = current.thread_id;
      if (!thread) throw new Error('Feishu topic history is unavailable');
    }
  }
  if (!until) throw new Error('The current Feishu message has no timestamp');
  const parent = fromQuote ? await driver.fetchMessageById(parentMessageId, signal) : null;
  if (fromQuote && (parent?.chat_id !== chatId || parent.deleted || !timestamp(parent.create_time)
    || (thread && parent.thread_id !== thread && parent.message_id !== request.rootMessageId))) {
    throw new Error('The quoted Feishu message is unavailable in this conversation');
  }
  const query = new URLSearchParams({
    container_id_type: thread ? 'thread' : 'chat', container_id: thread || chatId,
    sort_type: fromQuote ? 'ByCreateTimeAsc' : 'ByCreateTimeDesc', page_size: String(PAGE_SIZE),
  });
  if (!thread) {
    query.set('end_time', String(Math.floor(until / 1000) + 1));
    if (parent) query.set('start_time', String(Math.max(0, Math.floor(Number(parent.create_time) / 1000) - 1)));
  }
  // Feishu's time bounds are seconds. Match the actual message ID at the
  // boundary so other messages in the same second are neither lost nor duplicated.
  const rows = parent ? [parent] : [];
  const seen = new Set([currentMessageId]);
  if (parent) seen.add(parentMessageId);
  let passedAnchor = !parent || Boolean(thread && parent.message_id === request.rootMessageId);
  let passedCurrent = false;
  let complete = false;
  for (let page = 0; rows.length < limit && page < MAX_PAGES && !complete; page++) {
    const data = await driver.getMessageData('?' + query, signal);
    if (!Array.isArray(data?.items)) throw new Error('Feishu returned an invalid history page');
    for (const item of data.items) {
      if (item.chat_id && item.chat_id !== chatId) continue;
      const time = timestamp(item.create_time);
      if (!time) continue;
      if (item.message_id === currentMessageId) {
        passedCurrent = true;
        if (fromQuote) { complete = true; break; }
        continue;
      }
      if (fromQuote && !passedAnchor) {
        // Thread listings can omit their root, which was fetched separately.
        passedAnchor = item.message_id === parentMessageId || time > Number(parent.create_time);
        if (!passedAnchor) continue;
      }
      if (time > until || (!fromQuote && time === until && !passedCurrent)) continue;
      if (item.deleted || !item.message_id || seen.has(item.message_id)) continue;
      seen.add(item.message_id);
      rows.push(item);
      if (rows.length === limit) break;
    }
    if (!data.has_more) complete = true;
    else if (!data.page_token) throw new Error('Feishu omitted the next history page token');
    else query.set('page_token', data.page_token);
  }
  if (!fromQuote) rows.reverse();
  let remaining = MAX_RESULT_TEXT;
  let downloaded;
  const messages = [];
  for (const row of rows) {
    const { text, resources } = describeMessage(row.msg_type, messageContent(row));
    const excerpt = text.slice(0, Math.min(remaining, MAX_TEXT_PER_MESSAGE));
    remaining -= excerpt.length;
    messages.push({
      id: row.message_id, time: row.create_time, type: row.msg_type, text: excerpt,
      ...(excerpt.length < text.length ? { textTruncated: true } : {}),
      ...(resources.length ? { attachments: resources.map(({ name, type }) => ({ name, type })) } : {}),
    });
    if (attachment?.messageId === row.message_id) {
      const resource = resources[attachment.index];
      if (!resource) throw new Error('Attachment index is outside this message');
      const { buffer } = await driver.downloadMessageResource(row.message_id, resource.key, resource.type, signal);
      downloaded = { name: resource.name || resource.type, dataBase64: buffer.toString('base64') };
    }
  }
  if (attachment && !downloaded) throw new Error('Attachment message is outside the selected history');
  return { messages, scanLimitReached: !complete && rows.length < limit, ...(downloaded ? { downloaded } : {}) };
}
