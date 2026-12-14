'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Both ask_user_question implementations construct the waterfall from the actual tool
// execution. Its call ID cannot be supplied or overridden by model-generated arguments.
module.exports = {
  description: 'bind user-question waterfalls to their DSH tool invocation',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-tool-ask-user/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const anchor = /^(\s*)signal: exec\.signal(?=\s*\n)/gm;
    if ((source.match(/callId: exec\.callId, signal: exec\.signal/g) ?? []).length === 2) return 'question call IDs already present';
    if ((source.match(anchor) ?? []).length !== 2) throw new Error('Expected both pinned ask_user_question implementations');
    fs.writeFileSync(file, source.replace(anchor, '$1callId: exec.callId, signal: exec.signal'));
    return 'bound both question implementations to their tool call';
  },
};
