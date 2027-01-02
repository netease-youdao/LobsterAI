'use strict';

const fs = require('node:fs');
const path = require('node:path');

// DSH requests idle time while its initial RPCs are still outstanding.
// Tokenizing three sample grammars there delays even plain text sessions.
// Use DSH's normal first-use initialization in the preview. Remove once the
// upstream client loads grammars on demand or warms them outside the UI thread.
const schedule = 'if(typeof requestIdleCallback===`function`)requestIdleCallback(()=>{highlighter()});else setTimeout(()=>{highlighter()},0).unref?.();';
const warmups = 'for(const sample of BOOT_GRAMMAR_WARMUPS)instance.codeToTokens(sample.code,';
const guard = 'const lobsterLazyHighlight=typeof window!=="undefined"&&!!(window.lobsterWorkbenchPreview||window.lobsterTrajectorySessionId||window.lobsterContextSessionId);';
const edits = [
  [schedule, guard + 'if(!lobsterLazyHighlight){' + schedule + '}'],
  [warmups, 'if(!lobsterLazyHighlight)' + warmups],
];

module.exports = {
  description: 'initialize the workbench code highlighter on demand',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js');
    const original = fs.readFileSync(file, 'utf8');
    if (edits.every(([, patched]) => original.split(patched).length === 2)) return 'already applied';
    if (original.includes('lobsterLazyHighlight')) throw new Error('Unexpected partial DSH highlighter patch');
    let source = original;
    for (const [before, after] of edits) {
      if (source.split(before).length !== 2) throw new Error('Unexpected DSH highlighter initialization');
      source = source.replace(before, after);
    }
    fs.writeFileSync(file, source);
  },
};
