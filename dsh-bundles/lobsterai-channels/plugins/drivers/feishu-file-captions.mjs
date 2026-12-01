// Feishu mobile sends an upload and its caption as separate, explicitly linked events.
const CAPTION_WAIT_MS = 1_200;

function messageKey(chatId, senderId, messageId) {
  return JSON.stringify([chatId, senderId, messageId]);
}

export class FeishuFileCaptions {
  entries = new Map();

  entry(chatId, senderId, messageId) {
    const key = messageKey(chatId, senderId, messageId);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { file: Promise.withResolvers(), caption: Promise.withResolvers(), receivedFile: false };
      entry.timer = setTimeout(() => {
        this.entries.delete(key);
        entry.file.resolve(null);
        entry.caption.resolve(false);
      }, CAPTION_WAIT_MS);
      this.entries.set(key, entry);
    }
    return entry;
  }

  hasCaption(chatId, senderId, messageId, content) {
    const entry = this.entry(chatId, senderId, messageId);
    if (entry.receivedFile) return true;
    entry.receivedFile = true;
    entry.file.resolve({ msg_type: 'file', body: { content } });
    return entry.caption.promise;
  }

  async resolveParent(chatId, senderId, parentId, fetchParent) {
    const entry = this.entry(chatId, senderId, parentId);
    if (entry.receivedFile) return entry.file.promise;

    // Either transport can deliver the parent first. A missed lookup still allows
    // the file event to supply its own resource key within the same window.
    const remote = fetchParent().catch(() => null);
    return Promise.race([
      entry.file.promise.then(file => file ?? remote),
      remote.then(parent => parent ?? entry.file.promise),
    ]);
  }

  claimFile(chatId, senderId, parentId) {
    this.entries.get(messageKey(chatId, senderId, parentId))?.caption.resolve(true);
  }

  clear() {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer);
      entry.file.resolve(null);
      entry.caption.resolve(true);
    }
    this.entries.clear();
  }
}
