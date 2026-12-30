import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/41-bundled-overlays.cjs`);

// Count invocations of the parser without needing an installed runtime.
function runtime() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-overlays-')));
  const packages = path.join(root, 'node_modules/@deepseek-ai');
  const entry = path.join(packages, 'dsh-app-boot/lib/index.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(path.join(packages, 'dsh-app-boot/package.json'), '{"type":"module"}');
  fs.writeFileSync(entry, `
    import { join, resolve } from 'node:path';
    import { readFileSync } from 'node:fs';
    let calls = 0;
    function parsePatchList(binName, file, content) {
      calls++;
      return JSON.parse(content);
    }
    function loadOverlayPatches(binName, file) {
      const content = readFileSync(file, 'utf8');
      return parsePatchList(binName, file, content, "overlay");
    }
    export { loadOverlayPatches };
    export const readCount = () => calls;
  `);
  const files = ['dsh-base', 'dsh-web-app'].map((name) => {
    const file = path.join(packages, name, 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([{ id: name, disabled: { __jsExpr: '$&' } }]));
    return file;
  });
  return { root, entry, files };
}

test('only identical shipped overlays use detached build-time trees and every use reads the file', () => {
  const { root, entry, files } = runtime();
  try {
    patch.apply(root);
    expect(patch.apply(root)).toBe('already applied');
    const compiled = path.join(path.dirname(entry), 'compiled.mjs');
    fs.copyFileSync(entry, compiled);
    const { loadOverlayPatches: read, readCount: calls } = require(compiled);
    for (const file of files) {
      const contents = fs.readFileSync(file, 'utf8');
      const loaded = read('dsh', file);
      expect(loaded).toEqual(JSON.parse(contents));
      loaded[0].disabled.__jsExpr = 'changed';
      expect(read('dsh', file)).toEqual(JSON.parse(contents));
    }
    expect(calls()).toBe(0);
    const user = path.join(root, 'profile/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml');
    fs.mkdirSync(path.dirname(user), { recursive: true });
    fs.copyFileSync(files[0], user);
    expect(read('dsh', user)).toEqual(read('dsh', files[0]));
    expect(calls()).toBe(1);
    const changed = fs.readFileSync(files[0], 'utf8').replace('dsh-base', 'dsh-test');
    fs.writeFileSync(files[0], changed);
    expect(read('dsh', files[0])).toEqual(JSON.parse(changed));
    expect(calls()).toBe(2);
    fs.writeFileSync(files[0], '{');
    expect(() => read('dsh', files[0])).toThrow(SyntaxError);
    fs.unlinkSync(files[0]);
    expect(() => read('dsh', files[0])).toThrow(/ENOENT/);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('a build cannot embed a filesystem plugin resolved on the build host', () => {
  const { root, entry, files } = runtime();
  try {
    const original = fs.readFileSync(entry, 'utf8');
    fs.writeFileSync(files[1], '[{"insert":[{"name":"file:///build/plugin.js"}]}]');
    expect(() => patch.apply(root)).toThrow();
    expect(fs.readFileSync(entry, 'utf8')).toBe(original);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});
