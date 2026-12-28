import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

const require = createRequire(import.meta.url);
const dist = path.dirname(require.resolve('@docx-editor.dev/core/editor'));
const family = 'docx-embedded-1abc';
const descriptors = { style: 'normal', weight: '400' };
const source = () => ({
  request: { family: 'LobsterAI Word n24' }, faceIndex: 0, bytes: new Uint8Array([1, 2]),
  id: 'bundled:/regular.otf', hash: 'sha256:' + '1'.repeat(64),
});
type Source = ReturnType<typeof source>;
interface FaceHost {
  fontSet: Pick<Set<object>, 'add' | 'delete'>;
  createFontFace: (name: string, bytes: Uint8Array, style: typeof descriptors) => object;
}
const { shareWordFontFaces } = require(path.join(dist, 'lobster-word-font-faces.cjs'));

function setup() {
  const fontSet = new Set<object>();
  const createFontFace = vi.fn(() => ({}));
  const native = { fontSet, createFontFace };
  // Reproduce the core boundary. Each document gets a host, creates its
  // faces, adds only successful loads and deletes only faces it installed.
  const install = shareWordFontFaces((_sources: Source[], host: FaceHost) => host, () => native) as
    (sources: Source[], host?: FaceHost) => FaceHost;
  const request = (input = source(), style = descriptors, name = family) => {
    const host = install([input]);
    const face = host.createFontFace(name, input.bytes, style);
    return { face, add: () => host.fontSet.add(face), dispose: () => host.fontSet.delete(face) };
  };
  return { native, install, request, fontSet, createFontFace };
}

describe('Word browser font ownership', () => {
  test('both entry points wrap the same 2.22.0 installation site', () => {
    for (const file of ['chunk-VD2MWTR6.js', 'chunk-6TBRG6SA.cjs']) {
      const text = fs.readFileSync(path.join(dist, file), 'utf8');
      expect(text.split('Sk = shareWordFontFaces(Sk, nF);').length).toBe(2);
      expect(text.includes('function Sk(e,t=nF(),n=[])')).toBe(true);
      expect(text.includes('await Sk(ra,void 0,wt.substitutions??[])')).toBe(true);
    }
  });

  test('reuses matching browser fonts, releasing each one with its last document', () => {
    const { request, fontSet, createFontFace } = setup();
    const first = request();
    first.add();
    const second = request();
    second.add();
    expect(second.face).toBe(first.face);
    expect(createFontFace).toHaveBeenCalledTimes(1);
    first.dispose();
    expect(fontSet.has(second.face)).toBe(true);
    second.dispose();
    expect(fontSet.size).toBe(0);
    expect(request().face).not.toBe(second.face);
  });

  test('does not pool across font sets, weights, aliases, source identities or revisions', () => {
    const { request } = setup();
    const first = request();
    first.add();
    for (const other of [
      setup().request(), request(source(), { ...descriptors, weight: '700' }),
      request(source(), descriptors, 'another-family'), request({ ...source(), id: 'installed:other' }),
      request({ ...source(), hash: 'sha256:' + '2'.repeat(64) }),
    ]) expect(other.face).not.toBe(first.face);
  });

  test('does not substitute for an explicit host or pool embedded, ambiguous or unverified sources', () => {
    const { request, install, native } = setup();
    expect(install([source()], native)).toBe(native);
    expect(install([])).toBe(native);
    for (const input of [
      { ...source(), id: 'document:embedded' }, { ...source(), request: { family: 'Embedded' } },
      { ...source(), hash: 'unverified' }, { ...source(), faceIndex: 1 },
    ]) {
      const first = request(input);
      first.add();
      expect(request(input).face).not.toBe(first.face);
      first.dispose();
    }
    const admitted = source();
    const first = request(admitted);
    first.add();
    const ambiguous = install([admitted, { ...admitted, id: 'installed:another' }]);
    expect(ambiguous.createFontFace(family, admitted.bytes, descriptors)).not.toBe(first.face);
  });

  test('unsuccessful and overlapping loads cannot evict an active font', () => {
    const { request, fontSet } = setup();
    const failed = request();
    const late = request();
    const active = request();
    expect(active.face).not.toBe(failed.face);
    active.add();
    late.add();
    expect(fontSet.size).toBe(2);
    late.dispose();
    expect(fontSet.has(active.face)).toBe(true);
    expect(request().face).toBe(active.face);
    active.dispose();
    expect(fontSet.size).toBe(0);
  });

  test('re-registers a borrowed face if its last owner closes before the load completes', () => {
    const { request, fontSet } = setup();
    const first = request();
    first.add();
    const pending = request();
    first.dispose();
    expect(fontSet.size).toBe(0);
    pending.add();
    expect(fontSet.has(pending.face)).toBe(true);
    pending.dispose();
    expect(fontSet.size).toBe(0);
  });
});
