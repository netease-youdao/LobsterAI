'use strict';

const fs = require('node:fs');
const path = require('node:path');

const original = [
  'function buildComboScript(resources, sourceMapUrl) {',
  '\tlet source = "";',
  '\tfor (const resource of resources) source += `${prepareSource(resource).source};\\n`;',
  '\treturn comboScript(source, sourceMapUrl);',
  '}',
].join('\n');

// Keep DSH's source URL and source map logic for every trailer. Avoid turning
// the entire set of plugin scripts into one UTF-16 string and back into bytes.
function buildComboScript(resources, sourceMapUrl) {
  const parts = [];
  for (const resource of resources) {
    let tail = resource;
    const bytes = resource.bundle;
    if (Buffer.isBuffer(bytes)) {
      const marker = bytes.indexOf('//# source');
      // Either directive may consume a preceding CRLF. Preserve one more
      // byte for prepareSource to decide whether the script ends in LF.
      const split = (marker < 0 ? bytes.length : marker) - 3;
      if (split > 0 && lobsterValidUtf8(bytes.subarray(0, split))) {
        parts.push(bytes.subarray(0, split));
        tail = { ...resource, bundle: bytes.subarray(split) };
      }
    }
    parts.push(Buffer.from(prepareSource(tail).source + ';\n'));
  }
  parts.push(comboScript('', sourceMapUrl));
  return Buffer.concat(parts);
}

module.exports = {
  description: 'assemble DSH plugin batches from UTF-8 bytes, preserving the original trailer handling',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-modules/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const header = "import { isUtf8 as lobsterValidUtf8 } from 'node:buffer';\n";
    if (source.startsWith(header) && source.includes(buildComboScript.toString())) return 'already applied';
    if (source.split(original).length !== 2) throw new Error('Unexpected client script assembler');
    fs.writeFileSync(file, header + source.replace(original, () => buildComboScript.toString()));
  },
};
