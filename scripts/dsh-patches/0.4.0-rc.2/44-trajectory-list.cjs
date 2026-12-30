'use strict';

const fs = require('node:fs');
const path = require('node:path');

// A session guest never switches bindings. Include the authorized subagent
// tree only for dsh-context's Context/Fleet views, including after reconnect.
const before = 'await this.remote.session.list({})';
const after = 'await this.remote.session.list(typeof window==="undefined"?{}:window.lobsterTrajectorySessionId'
  + '?{lobsterSessionId:window.lobsterTrajectorySessionId}:window.lobsterContextSessionId'
  + '?{lobsterSessionId:window.lobsterContextSessionId,lobsterIncludeSubagents:true}:{})';

module.exports = {
  description: 'scope trajectory and context list requests to their selected task',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.split(after).length === 2) return 'already applied';
    if (source.split(before).length !== 2) throw new Error('Unexpected DSH session list client');
    fs.writeFileSync(file, source.replace(before, after));
  },
};
