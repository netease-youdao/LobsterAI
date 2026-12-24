'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Remove when upstream both avoids a write for a valid browser-session
// record and publishes complete, recoverable credential locks.
const helper = 'credential-lock.mjs';
const atomic = 'dsh-atomic-write';
const credentials = 'dsh-credentials-local';
const authToken = 'dsh-host-authentication-token';
const remoteConnection = 'dsh-client-remote-connection';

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
      'lobsterHasManagedCredentials() {',
      '\treturn isLobsterCredentialFile(this.spec.filename);',
      '}',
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
  [authToken]: [
    ['async function initializeSecret(credentials) {', [
      'async function initializeSecret(credentials) {',
      '\tif (typeof credentials.lobsterReadCommittedRecord === "function") {',
      '\t\tconst existing = storedSecret(await credentials.lobsterReadCommittedRecord(AUTH_RECORD_KEY));',
      '\t\tif (existing !== void 0) return existing;',
      '\t}',
    ].join('\n')],
    ['accept(decode(await ctx.credentials.modifyRecord(key, () => Promise.resolve(void 0))));', [
      'accept(decode(typeof ctx.credentials.lobsterHasManagedCredentials === "function" && ctx.credentials.lobsterHasManagedCredentials()',
      '\t? await ctx.credentials.lobsterReadCommittedRecord(key)',
      '\t: await ctx.credentials.modifyRecord(key, () => Promise.resolve(void 0))));',
    ].join('\n\t\t\t')],
  ],
  [remoteConnection]: [
    ['async function initializeSecret(credentials) {', [
      'async function initializeSecret(credentials) {',
      '\tif (typeof credentials.lobsterReadCommittedRecord === "function") {',
      '\t\tlet existing;',
      '\t\ttry {',
      '\t\t\texisting = readSecret(await credentials.lobsterReadCommittedRecord(RECORD_KEY));',
      '\t\t} catch (error) {',
      '\t\t\tif (error instanceof HarnessError) throw error;',
      '\t\t\tthrow new RemoteAuthenticationError("Remote browser-session credentials could not be loaded; check the credential provider before enabling Remote login.", "REMOTE_AUTH_CREDENTIAL_FAILED", { cause: error });',
      '\t\t}',
      '\t\tif (existing !== void 0) return existing;',
      '\t}',
    ].join('\n')],
    ['accept(decode(await ctx.credentials.modifyRecord(key, () => Promise.resolve(void 0))));', [
      'accept(decode(typeof ctx.credentials.lobsterHasManagedCredentials === "function" && ctx.credentials.lobsterHasManagedCredentials()',
      '\t? await ctx.credentials.lobsterReadCommittedRecord(key)',
      '\t: await ctx.credentials.modifyRecord(key, () => Promise.resolve(void 0))));',
    ].join('\n\t\t\t\t')],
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
