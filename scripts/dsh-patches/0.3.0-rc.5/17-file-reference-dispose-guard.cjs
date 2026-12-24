'use strict';

const fs = require('node:fs');
const path = require('node:path');

// In Cordis 4.x, `fiber.dispose()` can return `undefined` (sync void) when a
// prompt fiber is already disposed, causing `agent/disposed` to emit:
// `TypeError: Cannot read properties of undefined (reading 'catch')`.
const before = 'const task = fiber.dispose().catch((error) => {';
const after = 'const task = Promise.resolve(fiber.dispose()).catch((error) => {';

module.exports = {
  description: 'guard non-promise fiber.dispose() return in dsh-file-reference-local',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-file-reference-local/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes(after) && !source.includes(before)) return 'already applied';
    if (source.split(before).length !== 2 || source.includes(after)) {
      throw new Error('Expected one fiber.dispose().catch(...) call in dsh-file-reference-local');
    }
    fs.writeFileSync(file, source.replace(before, after));
    return 'wrapped fiber.dispose() with Promise.resolve() in dsh-file-reference-local';
  },
};
