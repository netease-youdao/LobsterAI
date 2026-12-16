import { describe, expect, test, vi } from 'vitest';

import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { RemoteRead, type RemoteReadEvent } from '../../shared/remote/constants';
import { displayedRun, listenForSessionReads, recordSessionCompletion } from './remoteSessionReads';

describe('remote completion indicators', () => {
  test('only a loaded reply from the latest completed turn is displayed', () => {
    const reply = { id: 'reply', type: 'assistant' as const, timestamp: 2, content: 'OK', metadata: { remoteRunId: 'r' } };
    const session = { status: CoworkSessionStatusValue.Completed, messages: [reply], totalMessages: 1, messagesOffset: 0 };
    expect(displayedRun(session)).toBe('r');
    expect(displayedRun({ ...session, totalMessages: 3 })).toBeNull();
    expect(displayedRun({ ...session, status: CoworkSessionStatusValue.Running })).toBeNull();
    expect(displayedRun({ ...session, messages: [reply, { ...reply, type: 'user' }] })).toBeNull();
    expect(displayedRun({ ...session, messages: [{ ...reply, metadata: { ...reply.metadata, isThinking: true } }] })).toBeNull();
    expect(displayedRun({ ...session, messages: [{ ...reply, metadata: { ...reply.metadata, isStreaming: true } }] })).toBeNull();
    expect(displayedRun({ ...session, messages: [{ ...reply, metadata: undefined }] })).toBeNull();
  });

  test('queries bounded pages only after authorization and ignores earlier connection events', () => {
    const readRequest = vi.fn();
    const clear = vi.fn();
    const unsubscribe = vi.fn();
    let emit!: (event: RemoteReadEvent) => void;
    const remote = { readRequest, onReadEvent: (listener: typeof emit) => { emit = listener; return unsubscribe; } };
    const ids = Array.from({ length: 109 }, (_, index) => String(index));
    const stop = listenForSessionReads(remote, () => ids, clear);
    emit({ kind: RemoteRead.Ready, token: null });
    expect(readRequest).toHaveBeenCalledTimes(1);
    emit({ kind: RemoteRead.Ready, token: 'now' });
    expect(readRequest).toHaveBeenCalledTimes(3);
    expect(readRequest).toHaveBeenLastCalledWith({ kind: RemoteRead.Query, token: 'now', sessionIds: ids.slice(100) });
    emit({ kind: RemoteRead.Applied, sessionId: '5', runId: 'run', token: 'old' });
    expect(clear).not.toHaveBeenCalled();
    emit({ kind: RemoteRead.Applied, sessionId: '5', runId: 'run', token: 'now' });
    expect(clear).toHaveBeenCalledWith('5');
    recordSessionCompletion('6', 'latest');
    emit({ kind: RemoteRead.Applied, sessionId: '6', runId: 'older', token: 'now' });
    expect(clear).toHaveBeenCalledTimes(1);
    emit({ kind: RemoteRead.Applied, sessionId: 'early', runId: 'early-run', token: 'now' });
    emit({ kind: RemoteRead.Applied, sessionId: 'early', runId: 'prior-run', token: 'now' });
    emit({ kind: RemoteRead.Ready, token: 'now' });
    expect(recordSessionCompletion('early', 'early-run')).toBe(true);
    expect(recordSessionCompletion('early', 'other-run')).toBe(false);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
