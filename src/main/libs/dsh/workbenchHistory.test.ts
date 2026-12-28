import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CoworkSessionSource, CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import type { CoworkStore } from '../../coworkStore';
import { historyRecoveryToken } from '../cowork/historyRecovery';
import { legacyContinuationToken } from '../cowork/legacySessionContinuation';
import { readWorkbenchHistory } from './workbenchHistory';

vi.mock('../cowork/historyRecovery', () => ({ historyRecoveryToken: vi.fn() }));
vi.mock('../cowork/legacySessionContinuation', () => ({ legacyContinuationToken: vi.fn() }));

function fixture() {
  const session = { id: 'selected', messages: [{}], status: CoworkSessionStatusValue.Completed,
    claudeSessionId: 'dsh:host', source: CoworkSessionSource.Desktop };
  const sync = { hasLocalHistory: vi.fn(() => true) };
  const store = { remote: { run: vi.fn((): { status: string } | null => null), assertHistoryReader: vi.fn(() => false) }, getSession: vi.fn(() => session) };
  const read = () => readWorkbenchHistory(store as unknown as CoworkStore, session.id, sync, null, 'generation');
  return { session, read, store, sync };
}

describe('local desktop workbench history', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  test('requires current read access and a matching synchronized binding', () => {
    const f = fixture();
    expect(f.read()).toBe(f.session);
    expect(f.sync.hasLocalHistory).toHaveBeenCalledWith('selected', 'dsh:host');
    f.sync.hasLocalHistory.mockReturnValue(false);
    expect(f.read()).toBeUndefined();
    f.store.remote.assertHistoryReader.mockReturnValue(true);
    f.store.getSession.mockClear();
    expect(f.read()).toBeUndefined();
    expect(f.store.getSession).not.toHaveBeenCalled();
    f.store.remote.assertHistoryReader.mockImplementation(() => { throw new Error('owner changed'); });
    expect(f.read).toThrow('owner changed');
    expect(f.store.getSession).not.toHaveBeenCalled();
  });

  test('accepts an untagged local desktop session only with an explicit desktop binding', () => {
    const f = fixture();
    Object.assign(f.session, { source: null });
    expect(f.read()).toBe(f.session);
    f.sync.hasLocalHistory.mockReturnValue(false);
    expect(f.read()).toBeUndefined();
  });

  test.each([
    { messages: [] }, { status: CoworkSessionStatusValue.Running },
    { source: CoworkSessionSource.DshExternal }, { source: CoworkSessionSource.Im },
    { imPlatform: 'wechat' }, { scheduledTaskId: 'scheduled' },
  ])('keeps active, empty or non-desktop tasks on the regular path %o', patch => {
    const f = fixture();
    Object.assign(f.session, patch);
    expect(f.read()).toBeUndefined();
    expect(f.sync.hasLocalHistory).not.toHaveBeenCalled();
  });

  test('never defers reconciliation for recovered or legacy sessions', () => {
    const f = fixture();
    f.store.remote.run.mockReturnValueOnce({ status: 'reconciling' });
    expect(f.read()).toBeUndefined();
    vi.mocked(historyRecoveryToken).mockReturnValueOnce('recovery');
    expect(f.read()).toBeUndefined();
    vi.mocked(legacyContinuationToken).mockReturnValueOnce('legacy');
    expect(f.read()).toBeUndefined();
  });
});
