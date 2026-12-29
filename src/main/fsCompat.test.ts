import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { cpRecursiveSync } from './fsCompat';

let tempRoot: string;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-fscompat-'));
});

afterEach(() => {
  if (tempRoot) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

const tryCreateSymlink = (target: string, linkPath: string): boolean => {
  try {
    fs.symlinkSync(target, linkPath);
    return true;
  } catch {
    // Windows environments without symlink privileges cannot exercise this test.
    return false;
  }
};

test('cpRecursiveSync dereferences valid symlinks and skips dangling symlinks', () => {
  const source = path.join(tempRoot, 'source');
  const destination = path.join(tempRoot, 'destination');
  fs.mkdirSync(path.join(source, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(source, 'plain.txt'), 'kept');
  fs.writeFileSync(path.join(source, 'nested', 'inner.txt'), 'nested');

  let linkCreated = tryCreateSymlink(
    path.join(source, 'missing-target'),
    path.join(source, 'dangling-link')
  );
  linkCreated = linkCreated && tryCreateSymlink(
    path.join(source, 'missing-target'),
    path.join(source, 'nested', 'dangling-nested-link')
  );
  if (!linkCreated) return;

  expect(() => cpRecursiveSync(source, destination, { force: true, dereference: true })).not.toThrow();
  expect(fs.readFileSync(path.join(destination, 'plain.txt'), 'utf8')).toBe('kept');
  expect(fs.readFileSync(path.join(destination, 'nested', 'inner.txt'), 'utf8')).toBe('nested');
  expect(fs.existsSync(path.join(destination, 'dangling-link'))).toBe(false);
  expect(fs.existsSync(path.join(destination, 'nested', 'dangling-nested-link'))).toBe(false);
});

test('cpRecursiveSync still throws ENOENT when the source root does not exist', () => {
  const source = path.join(tempRoot, 'does-not-exist');
  const destination = path.join(tempRoot, 'destination');

  expect(() => cpRecursiveSync(source, destination, { dereference: true })).toThrow();
  expect(fs.existsSync(destination)).toBe(false);
});

test('cpRecursiveSync copies valid symlinks by dereferencing when requested', () => {
  const source = path.join(tempRoot, 'source');
  const destination = path.join(tempRoot, 'destination');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'target.txt'), 'via-link');

  if (!tryCreateSymlink(path.join(source, 'target.txt'), path.join(source, 'valid-link'))) return;

  cpRecursiveSync(source, destination, { force: true, dereference: true });
  expect(fs.readFileSync(path.join(destination, 'valid-link'), 'utf8')).toBe('via-link');
});

test('cpRecursiveSync preserves symlinks as links when not dereferencing', () => {
  const source = path.join(tempRoot, 'source');
  const destination = path.join(tempRoot, 'destination');
  fs.mkdirSync(source, { recursive: true });

  if (!tryCreateSymlink(path.join(source, 'missing-target'), path.join(source, 'dangling-link'))) return;

  expect(() => cpRecursiveSync(source, destination, { force: true, dereference: false })).not.toThrow();
  expect(fs.lstatSync(path.join(destination, 'dangling-link')).isSymbolicLink()).toBe(true);
});
