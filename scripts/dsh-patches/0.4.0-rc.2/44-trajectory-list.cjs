'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The trajectory guest never switches bindings. Send the existing single-row
// request (patch 34) on every refresh, including after a remote reconnect.
// The controller still authorizes the row and all subsequent event reads.
const before = 'await this.remote.session.list({})';
const after = 'await this.remote.session.list(typeof window!=="undefined"&&window.lobsterTrajectorySessionId'
  + '?{lobsterSessionId:window.lobsterTrajectorySessionId}:{})';

module.exports = {
  description: 'request only the selected session in the native trajectory guest',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.split(after).length === 2) return 'already applied';
    if (source.split(before).length !== 2) throw new Error('Unexpected DSH session list client');
    fs.writeFileSync(file, source.replace(before, after));
  },
};
