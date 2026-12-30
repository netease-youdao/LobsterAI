'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Keep the durable image intact. Resolve references only within this particular
// adapter input, including when a summary or fork supplies a slice of history.
function projectRepeatedImageReads(messages) {
  const visible = new Map();
  let emitted = 0;
  let projected;
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user' && message.role !== 'tool') continue;
    let content;
    for (const [position, block] of message.content.entries()) {
      if (block.type !== 'image' || block.offloaded === true) continue;
      const id = block.attachment.attachmentId;
      if (message.role === 'tool' && block.lobsteraiReadImage === true && visible.has(id)) {
        content ??= message.content.slice();
        content[position] = { type: 'text', text: `[File read succeeded. Use image ${visible.get(id)} above for this result. Its pixels match exactly.]` };
      } else {
        visible.set(id, ++emitted);
      }
    }
    if (content) {
      projected ??= messages.slice();
      projected[index] = { ...message, content };
    }
  }
  return projected ?? messages;
}

// The adapter budgets emitted occurrences. Omit dependent references together
// with their source so retrying cannot resurrect the very pixels just evicted.
// An independent, surviving occurrence (including a legacy read) starts a new source.
function collectImageOffloadTargets(session, sourceEventSeqs, count) {
  const omitted = new Set();
  const targets = [];
  for (const seq of sourceEventSeqs) {
    if (count === 0 && omitted.size === 0) break;
    const event = session.eventAt(seq);
    if (event.type !== 'user/message' && event.type !== 'tool/result') continue;
    const message = session.deriveEventMessage(event);
    const imageIndexes = [];
    let imageIndex = 0;
    for (const block of message.content) {
      if (block.type !== 'image') continue;
      const index = imageIndex++;
      if (block.offloaded === true) continue;
      const id = block.attachment.attachmentId;
      const followsOmitted = message.role === 'tool' && block.lobsteraiReadImage === true && omitted.has(id);
      if (count > 0 || followsOmitted) {
        imageIndexes.push(index);
        omitted.add(id);
        if (!followsOmitted) count--;
      } else {
        omitted.delete(id);
      }
    }
    if (imageIndexes.length) targets.push({ seq, imageIndexes });
  }
  return targets;
}

function replaceOnce(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error('Expected one pinned DSH image-read anchor: ' + before.slice(0, 90));
  return source.replace(before, () => after);
}

module.exports = {
  description: 'reuse visible pixels for new read_image results while preserving durable and legacy history',
  projectRepeatedImageReads,
  collectImageOffloadTargets,
  apply(root) {
    const lib = (pkg) => path.join(root, 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js');
    const tool = lib('dsh-tool-fs');
    const marker = 'attachment: imageRefFromValue(value.image)';
    const toolSource = replaceOnce(fs.readFileSync(tool, 'utf8'), marker, marker + ',\n\t\tlobsteraiReadImage: true');

    const llm = lib('dsh-llm');
    const dispatch = 'const projectedTools = projectToolUpdates(projectedMessages,';
    let llmSource = replaceOnce(fs.readFileSync(llm, 'utf8'), 'function projectOffloadedImages(',
      projectRepeatedImageReads.toString() + '\nfunction projectOffloadedImages(');
    llmSource = replaceOnce(llmSource, dispatch, 'projectedMessages = projectRepeatedImageReads(projectedMessages);\n\t\t\t\t' + dispatch);

    // Provenance is local bookkeeping, never part of the model input. Keep the
    // existing conservative structural estimate across client upgrades.
    const meter = lib('dsh-token-meter');
    const meterSource = replaceOnce(fs.readFileSync(meter, 'utf8'),
      'const { offloaded: _offloaded, ...reference } = block;',
      'const { offloaded: _offloaded, lobsteraiReadImage: _readImage, ...reference } = block;');

    const offload = lib('dsh-compaction-image-offload');
    const original = fs.readFileSync(offload, 'utf8');
    const start = 'function offloadOldestImages(session, sourceEventSeqs, count) {';
    const end = '\n\tif (targets.length === 0) return false;';
    const replacement = collectImageOffloadTargets.toString() + '\n' + start + '\n\tconst targets = collectImageOffloadTargets(session, sourceEventSeqs, count);';
    let offloadSource = original;
    if (!original.includes(replacement)) {
      const begin = original.indexOf(start);
      const finish = original.indexOf(end, begin);
      if (begin < 0 || finish <= begin || !original.slice(begin, finish).includes('imageIndexes.push(imageIndex);')) {
        throw new Error('Pinned DSH oldest-image selection changed');
      }
      offloadSource = replaceOnce(original, original.slice(begin, finish), replacement);
    }

    fs.writeFileSync(tool, toolSource);
    fs.writeFileSync(llm, llmSource);
    fs.writeFileSync(meter, meterSource);
    fs.writeFileSync(offload, offloadSource);
    return 'verified durable read-image provenance, request projection and image-budget eviction';
  },
};
