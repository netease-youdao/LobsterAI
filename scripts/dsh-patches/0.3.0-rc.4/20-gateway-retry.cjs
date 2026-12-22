'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The retry projection keys its counter by provider AND policy. Select the
// failure-specific limits after deriving that key, so alternating failures
// share one retry chain. DSH still owns scheduling, journaling and aborts.
const anchor = 'const policyKey = retryPolicyKey(policy);';
const selection = 'if (policy.mode === "normal" && failure.code === "SERVER") policy = ctx.bail("lobsterai/gateway-retry-policy", policy, failure) ?? policy;';
const replacement = anchor + '\n\t\t' + selection;

module.exports = {
  description: 'allow a gateway-specific backoff within the existing DSH step retry budget',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-llm-retry/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes(replacement)) return;
    const index = source.indexOf(anchor);
    if (index < 0 || source.lastIndexOf(anchor) !== index || source.indexOf('previousRetry >= policy.maxRetries') < index) {
      throw new Error('Pinned DSH retry policy lookup changed');
    }
    fs.writeFileSync(file, source.replace(anchor, replacement));
  },
};
