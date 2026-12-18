import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

type Outcome = { value?: { path: string; before: string; after: string } | { approved: boolean }; isError: boolean; error?: { info: { code: string } } };
type Call = { name: string; arguments: Record<string, unknown> };
type Progress = {
  record(exec: Call, outcome: Outcome, decision: { kind: string }): void;
  takePlanReminder(): string | undefined;
  advance(): string | undefined;
};
let Progress: new (turn: number) => Progress;
let failure: string;
let state: string;
beforeAll(async () => {
  const url = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/edit-progress-policy.mjs'));
  ({ EditProgress: Progress, REPEATED_FAILURE: failure, REPEATED_STATE: state } = await import(url.href));
});

const edit = (old: string, next: string, file = 'a') => ({
  name: 'edit', arguments: { file_path: file, old_string: old, new_string: next },
});
const ok = (before: string, after: string, file = 'a') => ({ isError: false, value: { path: file, before, after } });
const missing = { isError: true, error: { info: { code: 'FS_EDIT_NOT_FOUND' } } };
const accept = { kind: 'accept' };
function step(policy: Progress, call: Call, result: Outcome) {
  policy.record(call, result, accept);
  return policy.advance();
}

describe('edit progress between model steps', () => {
  it('only reminds the approving turn to execute and to verify successful writes', () => {
    const policy = new Progress(1);
    const review = { name: 'exit_plan_mode', arguments: {} };
    const write = { name: 'write', arguments: {} };
    step(policy, review, { isError: false, value: { approved: false } });
    step(policy, write, ok('', 'text'));
    expect(policy.takePlanReminder()).toBeUndefined();
    step(policy, review, { isError: true, value: { approved: true } });
    expect(policy.takePlanReminder()).toBeUndefined();
    step(policy, review, { isError: true, error: { info: { code: 'PLAN_REVISION_REQUESTED' } } });
    expect(policy.takePlanReminder()).toContain('Wait for approval');
    expect(policy.takePlanReminder()).toBeUndefined();
    step(policy, review, { isError: false, value: { approved: true } });
    expect(policy.takePlanReminder()).toContain('Approve and execute');
    expect(policy.takePlanReminder()).toBeUndefined();
    step(policy, write, missing);
    expect(policy.takePlanReminder()).toBeUndefined();
    step(policy, write, ok('', 'text'));
    expect(policy.takePlanReminder()).toContain('use read');
    expect(policy.takePlanReminder()).toBeUndefined();
    const next = new Progress(2);
    step(next, write, ok('', 'new'));
    expect(next.takePlanReminder()).toBeUndefined();
  });

  it('offers recovery before pausing the fifth identical failed modification', () => {
    const policy = new Progress(1);
    expect(Array.from({ length: 5 }, () => step(policy, edit('a', 'b'), missing)))
      .toEqual([undefined, undefined, 'warn', undefined, failure]);
  });

  it('clears stale evidence on rereads, changed arguments, a different error or successful repair', () => {
    const policy = new Progress(1);
    for (const recovery of [
      () => step(policy, { name: 'read', arguments: {} }, { isError: false }),
      () => step(policy, edit('another', 'b'), missing),
      () => step(policy, edit('a', 'b'), { isError: true, error: { info: { code: 'FS_STALE_VERSION' } } }),
      () => step(policy, edit('a', 'b'), ok('a', 'b')),
    ]) {
      for (let i = 0; i < 4; i++) expect(step(policy, edit('a', 'b'), missing)).not.toBe(failure);
      recovery();
    }
  });

  it('warns and then stops a verified 18-step recurrence, including every full file state', () => {
    const policy = new Progress(1);
    const actions = Array.from({ length: 72 }, (_, i) => {
      const before = String(i % 18);
      const after = String((i + 1) % 18);
      return step(policy, edit(before, after), ok(before, after));
    });
    expect(actions[53]).toBe('warn');
    expect(actions.slice(0, 71)).not.toContain(state);
    expect(actions[71]).toBe(state);
  });

  it('requires twelve verified transitions before stopping a short two-state cycle', () => {
    const policy = new Progress(1);
    const actions = Array.from({ length: 12 }, (_, i) => {
      const before = i % 2 ? 'draft B' : 'draft A';
      const after = i % 2 ? 'draft A' : 'draft B';
      return step(policy, edit(before, after), ok(before, after));
    });
    expect(actions.slice(0, 11)).not.toContain(state);
    expect(actions[11]).toBe(state);
  });

  it('keeps applying a requested change when another writer restores its input between edits', () => {
    const policy = new Progress(1);
    const actions = Array.from({ length: 100 }, () =>
      step(policy, edit('generated heading', 'approved heading'), ok('generated heading', 'approved heading')));
    expect(actions.filter(Boolean)).toEqual(['warn']);
  });

  it('lets different files, genuine incremental changes and repeated patch shapes finish', () => {
    for (const separateFiles of [false, true]) {
      const policy = new Progress(1);
      const actions = Array.from({ length: 330 }, (_, i) => {
        const file = separateFiles ? 'file-' + i : 'a';
        return step(policy, edit('END', 'more END', file), separateFiles
          ? ok('END', 'more END', file) : ok(i + ' END', (i + 1) + ' END', file));
      });
      expect(actions.filter(Boolean)).toEqual(['warn']);
    }
  });

  it('allows intentional short reversals and never stops on an incomplete fingerprint', () => {
    const policy = new Progress(1);
    for (let i = 0; i < 35; i++) step(policy, edit('x', 'y'), ok('s' + i, 's' + (i + 1)));
    for (let i = 0; i < 8; i++) {
      expect(step(policy, edit('x', 'y'), ok(String(i % 2), String((i + 1) % 2)))).not.toBe(state);
    }
    const large = 'a'.repeat(4 * 1024 * 1024 + 1);
    for (let i = 0; i < 20; i++) {
      expect(step(policy, edit('a', 'b'), ok(large, large + i))).not.toBe(state);
    }
  });

  it('ignores a mixed or parallel batch, tool-policy denials and independent user turns', () => {
    const policy = new Progress(1);
    for (let i = 0; i < 20; i++) {
      policy.record(edit('a', 'b'), missing, accept);
      policy.record(edit('a', 'b'), missing, accept);
      expect(policy.advance()).toBeUndefined();
      policy.record(edit('a', 'b'), missing, { kind: 'block' });
      expect(policy.advance()).toBeUndefined();
      expect(step(new Progress(i + 2), edit('a', 'b'), missing)).toBeUndefined();
    }
  });

  it('distinguishes a verified no-change receipt from a failed literal match', () => {
    const policy = new Progress(1);
    expect(Array.from({ length: 5 }, () => step(policy, edit('a\r\nb', 'a\nb'), ok('a\nb', 'a\nb'))))
      .toEqual([undefined, undefined, 'warn', undefined, state]);
  });
});
