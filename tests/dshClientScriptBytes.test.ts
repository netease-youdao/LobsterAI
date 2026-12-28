import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/32-client-script-bytes.cjs`);
const upstream = [
  'function buildComboScript(resources, sourceMapUrl) {',
  '\tlet source = "";',
  '\tfor (const resource of resources) source += `${prepareSource(resource).source};\\n`;',
  '\treturn comboScript(source, sourceMapUrl);',
  '}',
].join('\n');

test('client batch keeps every byte at UTF-8, CRLF and debug trailer boundaries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-client-script-'));
  const file = path.join(root, 'node_modules/@deepseek-ai/dsh-client-modules/lib/index.js');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'unexpected assembler');
    expect(() => patch.apply(root)).toThrow(/Unexpected/);
    fs.writeFileSync(file, upstream);
    patch.apply(root);
    expect(patch.apply(root)).toBe('already applied');
    const patched = fs.readFileSync(file, 'utf8');
    const prepareSource = ({ bundle }: { bundle: Buffer }) => {
      const text = bundle.toString('utf8')
        .replace(/(?:\r?\n)?\/\/# sourceURL=[^\r\n]+(?:\r?\n)?$/, '')
        .replace(/(?:\r?\n)?\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/, '');
      return { source: text.endsWith('\n') ? text : text + '\n' };
    };
    const comboScript = (text: string, map?: string) => Buffer.from(map ? text + '//# sourceMappingURL=' + map + '\n' : text);
    const resources = [
      Buffer.of(0xf0, 0x9f, 0xfe, 0xff, 0x0a, 0x31, 0x32),
      ...['', '中文', '表情🐚', 'console.log("a");\n', 'one\r\n', '//# sourceURL=inner\nmore'].flatMap(code =>
        ['', '//# sourceURL=end', '\r\n//# sourceMappingURL=map\r\n//# sourceURL=end\r\n'].map(s => Buffer.from(code + s))),
    ].map(bundle => ({ bundle }));
    const build = (script: string, map?: string) => runInNewContext(
      script + '\nbuildComboScript(resources, map)', { resources, map, Buffer, lobsterValidUtf8: isUtf8, prepareSource, comboScript },
    );
    for (const map of [undefined, 'client.map']) {
      expect(build(patched.slice(patched.indexOf('function buildComboScript')), map)).toEqual(build(upstream, map));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
