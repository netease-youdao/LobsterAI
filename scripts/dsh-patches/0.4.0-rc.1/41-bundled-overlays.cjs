'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const marker = 'function lobsterBundledOverlay(file, content) {';
const original = 'return parsePatchList(binName, file, content, "overlay");';

module.exports = {
  description: 'parse the two shipped Cordis overlays at build time with the pinned DSH loader',
  apply(root) {
    const packages = path.resolve(root, 'node_modules/@deepseek-ai');
    const entry = path.join(packages, 'dsh-app-boot/lib/index.js');
    const source = fs.readFileSync(entry, 'utf8');
    if (source.includes(marker)) return 'already applied';
    if (source.split(original).length !== 2) {
      throw new Error('Unexpected DSH overlay loader');
    }

    // Keep DSH's !!js nodes as data. Reject a lossy JSON representation or a
    // filesystem plugin name which the loader anchored on this build machine.
    const { loadOverlayPatches } = require(entry);
    const lines = [marker, '\tconst packages = resolve(import.meta.dirname, "../..");'];
    for (const name of ['dsh-base', 'dsh-web-app']) {
      const file = path.join(packages, name, 'cordis.patch.yml');
      const content = fs.readFileSync(file, 'utf8');
      const rows = loadOverlayPatches('dsh', file);
      const json = JSON.stringify(rows);
      assert.deepEqual(JSON.parse(json), rows);
      assert(!json.includes('file:') && rows.length);
      lines.push(
        '\tif (file === join(packages, "' + name + '", "cordis.patch.yml")',
        '\t\t&& content === ' + JSON.stringify(content) + ') return JSON.parse(' + JSON.stringify(json) + ');',
      );
    }
    // Still open the file every time. Changed, missing, profile and third-party
    // files follow normal validation. Every match returns a new mutable tree.
    lines.push('}', '');
    const start = 'function loadOverlayPatches(binName, file) {';
    assert.equal(source.split(start).length, 2);
    const patched = source.replace(start, () => lines.join('\n') + start)
      .replace(original, 'return lobsterBundledOverlay(file, content) ?? parsePatchList(binName, file, content, "overlay");');
    fs.writeFileSync(entry, patched);
    return 'dsh-base and dsh-web-app';
  },
};
