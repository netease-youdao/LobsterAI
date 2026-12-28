'use strict';

const fs = require('node:fs');
const path = require('node:path');

// rc.5 follows submissions from its own composer. A LobsterAI submission can
// arrive as an already completed turn with no intermediate user-only render.
// Reuse the native "back to bottom" action once, only on the active transcript.
// Remove when the chat slot exposes a public follow action.
const anchor = 'const{listRef}=scroll;const focusTranscript=';
const patched = [
  'const{listRef}=scroll;',
  '(0,react.useLayoutEffect)(()=>{',
  'if(typeof window==="undefined"||!window.lobsterWorkbenchPreview)return;',
  'const lobsterSubmitted="dshHost:workbench:previewSubmitted";',
  'const follow=event=>{if(event.detail===sessionId&&listRef.current?.getClientRects().length)scroll.returnToBottom()};',
  'window.addEventListener(lobsterSubmitted,follow);',
  'return()=>window.removeEventListener(lobsterSubmitted,follow)',
  '},[sessionId,listRef,scroll.returnToBottom]);',
  'const focusTranscript=',
].join('');

module.exports = {
  description: 'follow a successful LobsterAI submission in the visible native transcript',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.split(patched).length === 2) return 'already applied';
    if (source.split(anchor).length !== 2 || source.includes('lobsterSubmitted')
      || !source.includes('onClick:scroll.returnToBottom')) throw new Error('Unexpected DSH native chat action');
    fs.writeFileSync(file, source.replace(anchor, patched));
  },
};
