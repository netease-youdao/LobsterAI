'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Remove when upstream both avoids a write for a valid browser-session
// record and publishes complete, recoverable credential locks.
const helper = 'credential-lock.mjs';
const atomic = 'dsh-atomic-write';
const credentials = 'dsh-credentials-local';
const connection = 'dsh-client-connection';

const edits = {
  [atomic]: [
    ['import { createHash, randomBytes } from "node:crypto";', [
      'import { createHash, randomBytes } from "node:crypto";',
      'import { isLobsterCredentialFile, recoverCredentialLock, publishCredentialLock, canProbeCredentialOwner } from "./credential-lock.mjs";',
      'export { isLobsterCredentialFile, recoverCredentialLock };',
    ].join('\n')],
    ['let retriedUnconfirmedPermissionError = false;', [
      'let retriedUnconfirmedPermissionError = false;',
      'const managed = isLobsterCredentialFile(filename);',
      'let nextRecovery = 0;',
    ].join('\n\t')],
    ['await writeFile(lockPath, `${process.pid}\\n`, {', [
      'if (managed) await publishCredentialLock(lockPath);',
      'else await writeFile(lockPath, `${process.pid}\\n`, {',
    ].join('\n\t\t\t')],
    ['} else if (await takeOverExitedLock(lockPath)) continue;', [
      '} else if (!managed || canProbeCredentialOwner(lockPath)) {',
      '\tif (await takeOverExitedLock(lockPath)) continue;',
      '} else if (Date.now() >= nextRecovery) {',
      '\tnextRecovery = Date.now() + 1000;',
      '\tif (await recoverCredentialLock(filename, options?.signal)) continue;',
      '}',
    ].join('\n\t\t\t')],
  ],
  [credentials]: [
    ['import { withFileLock, writeFileAtomic }', 'import { withFileLock, writeFileAtomic, isLobsterCredentialFile, recoverCredentialLock }'],
    ['await this.loadInitial();', 'await recoverCredentialLock(this.spec.filename);\n\t\tawait this.loadInitial();'],
    ['async modifyRecord(key, mutate) {', [
      'async lobsterReadCommittedRecord(key) {',
      '\tif (!isLobsterCredentialFile(this.spec.filename)) return;',
      '\treturn this.enqueue(async () => {',
      '\t\tif (this.isClosed()) throw new Error("credentials-local is disposed");',
      '\t\tawait this.reconcileFromDisk();',
      '\t\tif (this.isClosed()) throw new Error("credentials-local is disposed");',
      '\t\treturn this.records.get(key);',
      '\t});',
      '}',
      'async modifyRecord(key, mutate) {',
    ].join('\n\t')],
  ],
  [connection]: [
    ['async function initializeSecret(credentials) {', [
      'async function initializeSecret(credentials) {',
      '\tif (typeof credentials.lobsterReadCommittedRecord === "function") {',
      '\t\tconst existing = storedSecret(await credentials.lobsterReadCommittedRecord(AUTH_RECORD_KEY));',
      '\t\tif (existing !== undefined) return existing;',
      '\t}',
    ].join('\n')],
  ],
};

module.exports = {
  description: 'reuse committed browser credentials and recover interrupted credential locks',
  apply(root) {
    const lib = pkg => path.join(root, 'node_modules', '@deepseek-ai', pkg, 'lib');
    const updates = [];
    for (const [pkg, changes] of Object.entries(edits)) {
      const file = path.join(lib(pkg), 'index.js');
      let source = fs.readFileSync(file, 'utf8');
      for (const [before, after] of changes) {
        if (!source.includes(after)) {
          if (source.split(before).length !== 2) throw new Error('Unexpected ' + pkg + ' credential anchor: ' + before);
          source = source.replace(before, () => after);
        }
        if (source.split(after).length !== 2) throw new Error('Duplicate credential patch in ' + pkg);
      }
      updates.push([file, source]);
    }
    fs.copyFileSync(path.join(__dirname, helper), path.join(lib(atomic), helper));
    for (const [file, source] of updates) fs.writeFileSync(file, source);
  },
};
