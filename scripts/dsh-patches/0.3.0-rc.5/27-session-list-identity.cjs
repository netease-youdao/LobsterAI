'use strict';

const fs = require('node:fs');
const path = require('node:path');

// A restored project may have a different drive letter. Only listing may
// omit a misplaced log. Direct reads still have to prove its identity.
module.exports = {
  description: 'isolate misplaced session logs during workspace indexing',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const mismatch = 'if (path !== expectedPath && !await this.sameFile(path, expectedPath, signal)) throw new Error(';
    const skip = 'if (error instanceof SessionFormatUnsupportedError || error instanceof SessionPersistenceCorruptionError) return;';
    const declaration = 'var JsonlSessionPersistence = class extends SessionPersistence {';
    for (const anchor of [declaration, mismatch, skip]) {
      if (source.split(anchor).length !== 2) throw new Error('Unexpected session persistence source: ' + anchor);
    }
    source = source.replace(declaration, `class SessionPathMismatchError extends Error {}
${declaration}
	reportedPathMismatch = false;`)
      .replace(mismatch, mismatch.replace('new Error(', 'new SessionPathMismatchError('))
      .replace(skip, `if (error instanceof SessionPathMismatchError) {
				signal?.throwIfAborted();
				if (!this.reportedPathMismatch) {
					this.reportedPathMismatch = true;
					console.warn("[DshSessionIndex] Skipping misplaced session logs. Stored paths disagree with header identity.");
				}
				return;
			}
			${skip}`);
    fs.writeFileSync(file, source);
  },
};
