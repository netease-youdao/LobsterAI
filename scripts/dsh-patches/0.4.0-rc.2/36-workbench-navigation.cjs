'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The product shell owns selection in this view. DSH tries to restore its
// own workspace on every list notification until it has created a blank
// session. That request is deliberately blocked in a read-only warm view.
// Keep the archive watcher and all explicit navigation, including new tasks.
const initial = 'watchNavigation(){let initial=`waiting`;const reconcile=()=>{';
const scoped = 'watchNavigation(){const lobsterOwnsSelection=typeof window!=="undefined"&&!!(window.lobsterWorkbenchPreview||window.lobsterTrajectorySessionId||window.lobsterContextSessionId);'
  + 'let initial=lobsterOwnsSelection?`done`:`waiting`;const reconcile=()=>{';

module.exports = {
  description: 'leave initial selection to the LobsterAI workbench in the embedded preview',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.split(scoped).length === 2) return 'already applied';
    if (source.split(initial).length !== 2 || source.includes('lobsterOwnsSelection')
      || !source.includes('if(this.clearArchivedCurrent())return;if(initial!==`waiting`')) {
      throw new Error('Unexpected DSH workspace navigation');
    }
    fs.writeFileSync(file, source.replace(initial, scoped));
  },
};
