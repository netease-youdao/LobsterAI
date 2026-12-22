'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The OpenAI SDK throws APIError(undefined, error, ...) for SSE errors.
// pi-ai's formatProviderError drops code/type without an HTTP status. Let the
// caller inspect just those two fields before the SDK error goes out of scope.
const edits = [
  ['        toolChoice: options?.toolChoice,', '        onLobsterStreamError: options?.onLobsterStreamError,'],
  [
    '            output.errorMessage = formatProviderError(normalizeProviderError(error));',
    '            if (error?.status == null && error?.error && !options?.signal?.aborted) options?.onLobsterStreamError?.(error.error.code, error.error.type);',
  ],
];

module.exports = {
  description: 'retain statusless OpenAI stream error codes for the per-attempt retry guard',
  apply(root) {
    const file = path.join(root, 'node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js');
    const source = fs.readFileSync(file, 'utf8');
    let result = source;
    for (const [anchor, line] of edits) {
      if (source.split(anchor).length !== 2) throw new Error('Pinned pi-ai OpenAI stream changed: ' + anchor);
      const replacement = anchor + '\n' + line;
      if (!source.includes(replacement)) result = result.replace(anchor, replacement);
    }
    if (source !== result) fs.writeFileSync(file, result);
  },
};
