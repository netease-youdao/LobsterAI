'use strict';

const fs = require('node:fs');
const path = require('node:path');

function replace(source, anchor, replacement) {
  if (source.includes(replacement)) return source;
  if (source.split(anchor).length !== 2) throw new Error('Unexpected Windows ACL patch site: ' + anchor);
  return source.replace(anchor, replacement);
}

module.exports = {
  description: 'create private Windows ACL sandbox temp directories with a protected user DACL',
  apply(root) {
    const scope = path.join(root, 'node_modules/@deepseek-ai');
    const acl = path.join(scope, 'dsh-sandbox-windows-acl/lib');
    const entry = path.join(acl, 'index.js');
    const runner = path.join(acl, 'runner.js');
    const provider = path.join(scope, 'dsh-sandbox-local/lib/index.js');
    const helper = 'windows-private-directory.mjs';
    const expose = 'export { createPrivateTemp } from "./' + helper + '";';
    const source = fs.readFileSync(entry, 'utf8');
    const standalone = replace(fs.readFileSync(runner, 'utf8'),
      'ownedTempDir = mkdtempSync(join(parsed.temp, "dsh-"));',
      'ownedTempDir = createPrivateTemp(parsed.temp);');
    const use = 'import { createPrivateTemp } from "./' + helper + '";';
    let managed = replace(fs.readFileSync(provider, 'utf8'),
      'import { AclWriteGrant,', 'import { createPrivateTemp, AclWriteGrant,');
    managed = replace(managed, 'tempDir = mkdtempSync(join(tmpdir(), "dsh-"));', 'tempDir = createPrivateTemp(tmpdir());');
    managed = replace(managed,
      'check that the current user can change permissions on the workspace and temp directories, or run with danger-full-access.',
      'choose a workspace where the current user can change permissions and set the integrity label (WRITE_DAC and WRITE_OWNER), and a writable temp root.');

    fs.copyFileSync(path.join(__dirname, helper), path.join(acl, helper));
    if (!source.includes(expose)) fs.writeFileSync(entry, expose + '\n' + source);
    fs.writeFileSync(runner, standalone.includes(use) ? standalone : use + '\n' + standalone);
    fs.writeFileSync(provider, managed);
  },
};
