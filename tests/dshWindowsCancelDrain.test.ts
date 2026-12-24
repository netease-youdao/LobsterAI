import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeAll, expect, test } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(path.resolve('scripts/dsh-patches', dsh.version, '30-win32-cancel-drain.cjs'));
const runner = 'runner.js';
const host = 'index.js';
const binding = 'runner-launch-2f_K_dxk.js';
const original = {
  [runner]: `if (terminate) { this.internals.terminateJob(this.api, job, 1); }
    ({ type: "target-exit", exitCode })`,
  [host]: 'let result; result = parseWindowsRunnerResult(value); result',
  [binding]: 'let pipeDrainTimer; pipeDrainTimer = setTimeout(() => {\n\t\t\t\tsettle(outcome);\n\t\t\t}, spec.graceMs); pipeDrainTimer',
};
const patched: Record<string, string> = {};

beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-drain-'));
  const folder = path.join(root, 'node_modules/@deepseek-ai/dsh-subprocess-local/lib');
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (const [name, source] of Object.entries(original)) fs.writeFileSync(path.join(folder, name), source);
    patch.apply(root);
    for (const name of Object.keys(original)) patched[name] = fs.readFileSync(path.join(folder, name), 'utf8');
    patch.apply(root);
    for (const name of Object.keys(original)) expect(fs.readFileSync(path.join(folder, name), 'utf8')).toBe(patched[name]);
    fs.writeFileSync(path.join(folder, binding), original[binding].repeat(2));
    expect(() => patch.apply(root)).toThrow(/Unexpected Windows Job/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function exit(terminate = true, exitCode = 1, terminateJob = () => {}) {
  return runInNewContext(patched[runner], { internals: { terminateJob }, job: {}, terminate, exitCode });
}

function receive(value: unknown, terminationSent = true) {
  const owner = { terminationSent };
  const result = runInNewContext(patched[host], {
    owner, value,
    parseWindowsRunnerResult(message: { type: string; exitCode: number }) {
      if (message.type !== 'target-exit' || Object.keys(message).length !== 2) throw new Error('malformed');
      return message;
    },
  });
  expect(result.type).toBe('target-exit');
  return owner;
}

function drain(owner: object, overrides = {}) {
  return runInNewContext(patched[binding], {
    terminationStarted: true, launch: { owner }, spec: { graceMs: 3000 }, stdoutCollector: {}, stderrCollector: {},
    setTimeout: (_callback: unknown, ms: number) => ms, ...overrides,
  });
}

test('only a confirmed Job termination and matching direct exit shorten captured drain', () => {
  const owner = receive(exit());
  expect(drain(owner)).toBe(100);
  expect(drain(owner, { spec: { graceMs: 50 } })).toBe(50);
  expect(drain(owner, { terminationStarted: false })).toBe(3000);
  expect(drain(owner, { stderrCollector: undefined })).toBe(3000);
  expect(drain(owner, { stdoutCollector: undefined })).toBe(3000);
  expect(drain(receive(exit(false)))).toBe(3000);
  expect(drain(receive(exit(true, 0)))).toBe(3000);
  expect(drain(receive(exit(true, 7)))).toBe(3000);
});

test('a failed Job termination, unsolicited acknowledgement or malformed exit cannot authorize early drain', () => {
  expect(() => exit(true, 1, () => { throw new Error('failed'); })).toThrow('failed');
  expect(() => receive(exit(), false)).toThrow('malformed');
  expect(() => receive({ ...exit(), unexpected: true })).toThrow('malformed');
  expect(() => receive({ ...exit(), exitCode: 2 })).toThrow('malformed');
});
