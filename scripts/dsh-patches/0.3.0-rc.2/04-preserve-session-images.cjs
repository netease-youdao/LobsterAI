'use strict';

const fs = require('node:fs');
const path = require('node:path');

// DSH already projects durable images per request. Rejecting a prompt based on
// today's model prevents a later vision model from seeing those same images.
const controller = 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js';
const llm = 'node_modules/@deepseek-ai/dsh-llm/lib/index.js';
const check = [
  'if (hasImage) {',
  '\tconst current = agent.model.current();',
  '\tif (current !== void 0) {',
  '\t\tconst model = await this.ctx.llm.resolveModelInfo(current.provider, current.model);',
  '\t\tif (model.inputModalities !== void 0 && !model.inputModalities.includes("image")) throw new RemoteError("session/attachment-invalid", `Model "${current.model}" does not support image input.`, { reason: "MODEL_DOES_NOT_SUPPORT_IMAGES" });',
  '\t}',
  '}',
].join('\n\t\t\t\t\t');

const controllerEdits = [
  [check, '// LobsterAI keeps admitted images in session history across model switches.'],
];

// Keep the managed file available to tools on text-only routes, using the
// current execution world's path mapping just as DSH does for ordinary files.
const llmEdits = [
  ['function replaceImagesForTextModel(blocks) {', 'function replaceImagesForTextModel(blocks, describeImage) {'],
  ['text: textOnlyImageText(block.attachment)', 'text: describeImage(block.attachment)'],
  ['function projectImagesForTextModel(messages) {', 'function projectImagesForTextModel(messages, describeImage = textOnlyImageText) {'],
  ['replaceImagesForTextModel(message.content)', 'replaceImagesForTextModel(message.content, describeImage)'],
  ['fileReadPath(ref) {', 'fileReadPath(ref, image = false) {'],
  ['hostPath = this.ctx.get("attachments")?.fileHostPath(ref);',
    'const store = this.ctx.get("attachments");\n\t\t\t\thostPath = image ? store?.imageHostPath(ref) : store?.fileHostPath(ref);'],
  ['projectedMessages = projectImagesForTextModel(projectedMessages);',
    ['projectedMessages = projectImagesForTextModel(projectedMessages, (ref) => {',
      '\tconst readonlyPath = this.fileReadPath(ref, true);',
      '\treturn textOnlyImageText(ref) + (readonlyPath ? normalizedAccessText(ref, { readonlyPath }) : "");',
      '});'].join('\n\t\t\t\t')],
];

module.exports = {
  description: 'retain admitted images across model switches and project managed paths on text-only routes',
  apply(runtimeRoot) {
    for (const [relative, edits] of [[controller, controllerEdits], [llm, llmEdits]]) {
      const file = path.join(runtimeRoot, relative);
      const original = fs.readFileSync(file, 'utf8');
      if (original.includes(edits[0][1])) {
        if (!edits.every(([, replacement]) => original.includes(replacement))) {
          throw new Error(`Incomplete session image patch in ${relative}`);
        }
        continue;
      }
      let source = original;
      for (const [anchor, replacement] of edits) {
        if (source.split(anchor).length !== 2) throw new Error(`Expected one session image anchor in ${relative}: ${anchor}`);
        source = source.replace(anchor, () => replacement);
      }
      fs.writeFileSync(file, source);
    }
    return 'verified session image admission and projection';
  },
};
