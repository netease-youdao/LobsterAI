'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Ordinary piped jobs (including noninteractive pwsh) can run without a
// console. Restricted-token jobs and ConPTY have separate launch requirements.
const before = 'api.createProcessW(options.applicationName, commandLine, null, null, 1, 1028, environment, options.cwd, startupInfo, processInfo)';
const after = before.replace('1028', '1028 | 0x08000000'); // CREATE_NO_WINDOW

module.exports = {
  description: 'start ordinary Windows Job targets without allocating a console',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-win32-process/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes(after) && !source.includes(before)) return 'already applied';
    if (source.split(before).length !== 2 || source.includes(after)) {
      throw new Error('Expected one current-token CreateProcessW call in dsh-win32-process');
    }
    fs.writeFileSync(file, source.replace(before, after));
    return 'added CREATE_NO_WINDOW to the current-token Job target';
  },
};
