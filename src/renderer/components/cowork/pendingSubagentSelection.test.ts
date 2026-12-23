import { afterEach, describe, expect, test, vi } from 'vitest';

import { SubagentSessionStatus, type SubagentSessionSummary } from '../../types/cowork';
import {
  clearPendingSubagentSelection,
  consumePendingSubagentSelection,
  requestSubagentSelection,
  subagentSelectionForSession,
} from './pendingSubagentSelection';

const run: SubagentSessionSummary = {
  id: 'nested-run',
  parentSessionId: 'root',
  agentId: 'editor',
  task: null,
  label: null,
  sessionKey: null,
  status: SubagentSessionStatus.Done,
  createdAt: 1,
  endedAt: 2,
};

afterEach(() => {
  clearPendingSubagentSelection();
  vi.unstubAllGlobals();
});

describe('delegated source navigation', () => {
  test('replaying the same session setup keeps the selection after the request is consumed', () => {
    vi.stubGlobal('window', new EventTarget());
    requestSubagentSelection(run);
    expect(consumePendingSubagentSelection('different')).toBeNull();
    const selected = consumePendingSubagentSelection(run.parentSessionId);
    expect(selected).toBe(run);
    expect(consumePendingSubagentSelection(run.parentSessionId)).toBeNull();
    expect(subagentSelectionForSession(selected, run.parentSessionId)).toBe(run);
    expect(subagentSelectionForSession(selected, 'different')).toBeNull();
    expect(subagentSelectionForSession(selected, null)).toBeNull();
  });

  test('only the latest request survives, and returning to the list cancels it', () => {
    vi.stubGlobal('window', new EventTarget());
    requestSubagentSelection(run);
    requestSubagentSelection({ ...run, id: 'next' });
    expect(consumePendingSubagentSelection(run.parentSessionId)?.id).toBe('next');
    requestSubagentSelection(run);
    clearPendingSubagentSelection();
    expect(consumePendingSubagentSelection(run.parentSessionId)).toBeNull();
  });
});
