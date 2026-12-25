import { describe, expect, test, vi } from 'vitest';

import { CoworkCollaborationMode } from '../../shared/cowork/planMode';
import {
  type CoworkPendingSteer,
  CoworkSteerDelivery,
  CoworkSteerRejectReason,
  type CoworkSteerRequest,
  type CoworkSteerResponse,
  CoworkSteerStatus,
  CoworkStopPhase,
} from '../../shared/cowork/steer';
import { MediaPreferenceMode, MediaSelectionMode } from '../../shared/media/defaultPolicy';
import type { AppDispatch, RootState } from '../store';
import coworkReducer, { addMessage, addPendingSteer, setCurrentSession, updateSessionStatus } from '../store/slices/coworkSlice';
import {
  type CoworkContinueOptions,
  type CoworkSession,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../types/cowork';
import type { prepareCoworkPromptPayload } from './coworkPromptPayload';
import { CoworkQueuedFollowUpCoordinator } from './coworkQueuedFollowUpCoordinator';

const makeSteer = (id: string, sessionId = 'session-a'): CoworkPendingSteer => ({
  id,
  sessionId,
  ownerAccountKey: 'personal:6',
  accountGeneration: 1,
  text: `message-${id}`,
  status: CoworkSteerStatus.Pending,
  createdAt: 1,
  updatedAt: 1,
});

const makeSession = (
  id: string,
  status: CoworkSessionStatus = CoworkSessionStatusValue.Completed,
): CoworkSession => ({
  id,
  title: id,
  claudeSessionId: null,
  scheduledTaskId: null,
  status,
  pinned: false,
  cwd: '/tmp',
  systemPrompt: '',
  modelOverride: '',
  executionMode: 'local',
  activeSkillIds: [],
  agentId: 'main',
  messages: [],
  messagesOffset: 0,
  totalMessages: 0,
  createdAt: 1,
  updatedAt: 1,
});

const createHarness = (
  continueResult = true,
  preparePromptPayload?: typeof prepareCoworkPromptPayload,
) => {
  let coworkState = coworkReducer(undefined, { type: 'test/init' });
  let authState = {
    isLoggedIn: true,
    isLoading: false,
    user: null,
    quota: null,
    profileSummary: null,
    ownerAccountKey: 'personal:6' as string | null,
    accountGeneration: 1,
  };
  const continueSession = vi.fn(async (_options: CoworkContinueOptions) => continueResult);
  const submitSteer = vi.fn(async (input: CoworkSteerRequest): Promise<CoworkSteerResponse> => ({
    clientSteerId: input.clientSteerId, success: true, status: CoworkSteerStatus.Accepted, awaitingStep: true,
  }));
  const dispatch = vi.fn((action: Parameters<AppDispatch>[0]) => {
    coworkState = coworkReducer(coworkState, action);
    return action;
  }) as unknown as AppDispatch;
  const getState = () => ({ cowork: coworkState, auth: authState }) as RootState;
  const stopSession = vi.fn(async (_sessionId: string, _id: number) => true);
  const coordinator = new CoworkQueuedFollowUpCoordinator({
    stopSession,
    getState,
    dispatch,
    continueSession,
    submitSteer,
    log: vi.fn(),
    preparePromptPayload,
  });

  return {
    coordinator,
    stopSession,
    dispatch,
    continueSession,
    submitSteer,
    getCoworkState: () => coworkState,
    setAuthScope: (ownerAccountKey: string | null, accountGeneration: number) => {
      authState = {
        ...authState,
        isLoggedIn: ownerAccountKey !== null,
        ownerAccountKey,
        accountGeneration,
      };
    },
    consume: (id: string) => dispatch(addMessage({
      sessionId: 'session-a', message: { id: 'user-' + id, type: 'user', content: 'new', timestamp: 2,
        metadata: { steer: true, clientSteerId: id } },
    })),
    enqueue: (steer: CoworkPendingSteer) => dispatch(addPendingSteer(steer)),
    openSession: (
      sessionId: string,
      status?: CoworkSessionStatus,
    ) => dispatch(setCurrentSession(makeSession(sessionId, status))),
  };
};

describe('CoworkQueuedFollowUpCoordinator', () => {
  const interruptHarness = () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.dispatch(addMessage({ sessionId: 'session-a', message: { type: 'user', id: 'turn', timestamp: 1, content: 'run' } }));
    h.enqueue(makeSteer('first'));
    h.enqueue({ ...makeSteer('chosen'), activeSkillIds: ['sheet'] });
    const idle = () => {
      h.dispatch(updateSessionStatus({ sessionId: 'session-a', status: CoworkSessionStatusValue.Idle }));
      h.coordinator.handleSessionIdle('session-a');
    };
    return { ...h, idle, click: () => h.coordinator.submitSelected('session-a', 'chosen', 'turn') };
  };

  test.each([true, false])('waits for both stop signals, idle arrives first = %s', async idleFirst => {
    const h = interruptHarness();
    h.dispatch(addMessage({
      sessionId: 'session-a',
      message: { type: 'assistant', id: 'response', timestamp: 2, content: 'running', metadata: { remoteRunId: 'run-a' } },
    }));
    if (idleFirst) h.stopSession.mockImplementation(async () => { h.idle(); return true; });
    const sent = h.click();
    expect(await h.click()).toBe(false);
    if (!idleFirst) {
      await vi.waitFor(() => expect(h.stopSession).toHaveBeenCalledTimes(1));
      expect(h.getCoworkState().stopRequests['session-a'].runId).toBe('run-a');
      expect(h.continueSession).not.toHaveBeenCalled();
      h.idle();
    }
    expect(await sent).toBe(true);
    expect(h.submitSteer).not.toHaveBeenCalled();
    expect(h.continueSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      prompt: 'message-chosen', activeSkillIds: ['sheet'],
    }));
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.id)).toEqual(['first']);
  });

  test('unconfirmed stops keep all items even if completion arrives late', async () => {
    const h = interruptHarness();
    h.stopSession.mockImplementation(async (sessionId, id) => {
      h.coordinator.handleStopUnconfirmed(sessionId, id);
      return false;
    });
    expect(await h.click()).toBe(false);
    h.idle();
    h.coordinator.handleSessionCompleted('session-a');
    expect(h.continueSession).not.toHaveBeenCalled();
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.delivery)).toEqual([undefined, undefined]);
  });

  test('an acknowledgement without a terminal stream event leaves the message available to retry', async () => {
    vi.useFakeTimers();
    try {
      const h = interruptHarness();
      const sent = h.click();
      await vi.advanceTimersByTimeAsync(3500);
      expect(await sent).toBe(false);
      expect(h.getCoworkState().stopRequests['session-a'].phase).toBe(CoworkStopPhase.Unconfirmed);
      h.idle();
      expect(h.continueSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a media reference uses the prepared attachment after stopping', async () => {
    const h = interruptHarness();
    h.enqueue({ ...makeSteer('reference'), text: 'Use @图片1', hasMediaReferences: true,
      attachments: [{ name: 'map.png', path: '/map.png', isImage: true }] });
    h.stopSession.mockImplementation(async () => { h.idle(); return true; });
    expect(await h.coordinator.submitSelected('session-a', 'reference', 'turn')).toBe(true);
    expect(h.continueSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mediaReferences: [expect.objectContaining({ localPath: '/map.png' })],
    }));
  });

  test('a lost stop reply releases the queue and ignores a late response', async () => {
    vi.useFakeTimers();
    try {
      const h = interruptHarness();
      let reply!: (ok: boolean) => void;
      h.stopSession.mockImplementation(() => new Promise(resolve => { reply = resolve; }));
      const sent = h.click();
      await vi.advanceTimersByTimeAsync(9000);
      expect(await sent).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(h.getCoworkState().stopRequests['session-a'].phase).toBe(CoworkStopPhase.Unconfirmed);
      expect(h.getCoworkState().pendingSteers['session-a'][1].delivery).toBeUndefined();
      h.idle();
      reply(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.continueSession).not.toHaveBeenCalled();
      expect(await h.click()).toBe(true);
      expect(h.continueSession).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('clearing the session cancels an outstanding stop wait immediately', async () => {
    const h = interruptHarness();
    h.stopSession.mockImplementation(() => new Promise(() => {}));
    const sent = h.click();
    await vi.waitFor(() => expect(h.stopSession).toHaveBeenCalledTimes(1));
    h.coordinator.clearSession('session-a');
    expect(await sent).toBe(false);
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('a thrown stop error preserves the selected message and allows retry', async () => {
    const h = interruptHarness();
    h.stopSession.mockRejectedValueOnce(new Error('disconnected'));
    expect(await h.click()).toBe(false);
    expect(h.getCoworkState().stopRequests['session-a'].phase).toBe(CoworkStopPhase.Unconfirmed);
    expect(h.getCoworkState().pendingSteers['session-a'][1].delivery).toBeUndefined();
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('a successor turn or changed account prevents stale continuation', async () => {
    const h = interruptHarness();
    h.stopSession.mockImplementation(async () => {
      h.idle();
      h.coordinator.handleSessionRunning('session-a', true);
      return true;
    });
    expect(await h.click()).toBe(false);
    expect(h.continueSession).not.toHaveBeenCalled();
    const other = interruptHarness();
    other.stopSession.mockImplementation(async () => {
      other.idle();
      other.setAuthScope('other', 2);
      return true;
    });
    expect(await other.click()).toBe(false);
    expect(other.continueSession).not.toHaveBeenCalled();
  });

  test('keeps the mode of a queued plan request without restoring the slash prefix', async () => {
    const harness = createHarness();
    harness.enqueue({ ...makeSteer('plan-1'), text: 'review deployment', collaborationMode: CoworkCollaborationMode.Plan });
    harness.coordinator.handleSessionCompleted('session-a');
    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'review deployment', collaborationMode: CoworkCollaborationMode.Plan,
    })));
  });

  test('submits a non-current session queue when that session completes', async () => {
    const harness = createHarness();
    harness.openSession('session-b');
    harness.enqueue(makeSteer('steer-1'));

    harness.coordinator.handleSessionCompleted('session-a');

    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(1));
    expect(harness.continueSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-a',
      prompt: 'message-steer-1',
    }));
    expect(harness.getCoworkState().pendingSteers['session-a']).toBeUndefined();
  });

  test('processes queued follow-ups one at a time in FIFO order', async () => {
    const harness = createHarness();
    harness.enqueue(makeSteer('steer-1'));
    harness.enqueue(makeSteer('steer-2'));

    harness.coordinator.handleSessionCompleted('session-a');
    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(1));
    expect(harness.continueSession.mock.calls[0][0].prompt).toBe('message-steer-1');

    harness.coordinator.handleSessionRunning('session-a');
    harness.coordinator.handleSessionCompleted('session-a');
    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(2));
    expect(harness.continueSession.mock.calls[1][0].prompt).toBe('message-steer-2');
  });

  test('deduplicates repeated completion events while submission is in flight', async () => {
    let resolveContinue: ((value: boolean) => void) | undefined;
    const harness = createHarness();
    harness.continueSession.mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveContinue = resolve;
    }));
    harness.enqueue(makeSteer('steer-1'));
    harness.enqueue(makeSteer('steer-2'));

    harness.coordinator.handleSessionCompleted('session-a');
    harness.coordinator.handleSessionCompleted('session-a');

    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(1));
    resolveContinue?.(true);
    await vi.waitFor(() => {
      expect(harness.getCoworkState().pendingSteers['session-a']).toHaveLength(1);
    });
  });

  test('steers only the clicked item and keeps FIFO order until the step consumes it', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    for (const id of ['a', 'b', 'c']) h.enqueue(makeSteer(id));
    const sending = h.coordinator.submitSelected('session-a', 'b');
    expect(h.getCoworkState().pendingSteers['session-a'][1].delivery).toBe(CoworkSteerDelivery.Sending);
    expect(await h.coordinator.submitSelected('session-a', 'b')).toBe(false);
    expect(await sending).toBe(true);
    expect(h.submitSteer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 'session-a', clientSteerId: 'b', text: 'message-b', activeOnly: true,
    }));
    expect(h.continueSession).not.toHaveBeenCalled();
    expect(h.getCoworkState().pendingSteers['session-a'][1].delivery).toBe(CoworkSteerDelivery.Waiting);
    expect(await h.coordinator.submitSelected('session-a', 'b')).toBe(false);
    h.consume('b');
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.id)).toEqual(['a', 'c']);
  });

  test('steers only text with the current models and keeps media settings for queued turns', async () => {
    const h = createHarness();
    const sessionId = 'session-a';
    const mediaSelection = {
      mode: MediaSelectionMode.Image, imageModelId: 'gpt-image-2', imagePreference: MediaPreferenceMode.Selected,
    };
    h.openSession(sessionId, CoworkSessionStatusValue.Running);
    h.enqueue({ ...makeSteer('later'), mediaSelection, hasMediaReferences: true });
    h.enqueue({ ...makeSteer('now'), mediaSelection, text: '12.17日买的' });
    expect(await h.coordinator.submitSelected(sessionId, 'later')).toBe(false);
    expect(await h.coordinator.submitSelected(sessionId, 'now')).toBe(true);
    expect(h.submitSteer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId, clientSteerId: 'now', text: '12.17日买的', activeOnly: true,
    }));
    expect(h.submitSteer.mock.calls[0][0]).not.toHaveProperty('mediaSelection');
    expect(h.continueSession).not.toHaveBeenCalled();
    h.coordinator.handleSessionCompleted(sessionId);
    await vi.waitFor(() => expect(h.continueSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      prompt: 'message-later', mediaSelection,
    })));
  });

  test('allows a selected idle follow-up to start a regular turn', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Completed);
    h.enqueue(makeSteer('one'));
    await h.coordinator.submitSelected('session-a', 'one');
    expect(h.submitSteer).not.toHaveBeenCalled();
    expect(h.continueSession).toHaveBeenCalledTimes(1);
  });

  test('keeps the full attachment snapshot on rejection and sends attachment-only inputs', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    const attachments = [{ name: 'chart.png', path: 'inline:chart', stageId: 'stage', isImage: true }];
    h.enqueue({ ...makeSteer('image'), text: '', attachments });
    h.submitSteer.mockResolvedValueOnce({
      clientSteerId: 'image', success: false, status: CoworkSteerStatus.Rejected, reason: CoworkSteerRejectReason.RuntimeRejected,
    });
    expect(await h.coordinator.submitSelected('session-a', 'image')).toBe(false);
    expect(h.submitSteer).toHaveBeenCalledWith(expect.objectContaining({
      text: '', stagedAttachments: [expect.objectContaining({ stageId: 'stage' })],
    }));
    expect(h.getCoworkState().rejectedSteers['session-a'][0].attachments).toEqual(attachments);
    expect(h.getCoworkState().rejectedSteers['session-a'][0].delivery).toBeUndefined();
    expect(await h.coordinator.submitSelected('session-a', 'image')).toBe(true);
    expect(h.submitSteer.mock.calls[1][0]).toEqual(h.submitSteer.mock.calls[0][0]);
    expect(h.getCoworkState().rejectedSteers['session-a']).toBeUndefined();
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('does not start a new turn on stop while preparing, or silently discard a new skill', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.enqueue({ ...makeSteer('b'), selectedSkillIds: ['sheet'] });
    expect(await h.coordinator.submitSelected('session-a', 'b')).toBe(false);
    const pending = h.coordinator.submitSelected('session-a', 'a');
    h.coordinator.handleStopRequested('session-a');
    expect(await pending).toBe(false);
    expect(h.submitSteer).not.toHaveBeenCalled();
    expect(h.continueSession).not.toHaveBeenCalled();
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.delivery)).toEqual([undefined, undefined]);
  });

  test('stop coalesces clicks, keeps later input and rejects stale confirmations after a retry or completion', async () => {
    const h = createHarness();
    const session = 'session-a';
    h.openSession(session, CoworkSessionStatusValue.Running);
    const first = h.coordinator.handleStopRequested(session)!;
    expect(h.coordinator.handleStopRequested(session)).toBeUndefined();
    h.enqueue(makeSteer('later'));
    expect(h.coordinator.handleStopUnconfirmed(session, first)).toBe(true);
    expect(h.getCoworkState().stopRequests[session].phase).toBe(CoworkStopPhase.Unconfirmed);
    const second = h.coordinator.handleStopRequested(session)!;
    expect(h.coordinator.handleStopUnconfirmed(session, first)).toBe(false);
    expect(h.getCoworkState().stopRequests[session].phase).toBe(CoworkStopPhase.Requesting);
    expect(await h.coordinator.submitSelected(session, 'later')).toBe(false);
    h.openSession(session, CoworkSessionStatusValue.Completed);
    h.coordinator.handleSessionCompleted(session);
    expect(h.coordinator.handleStopUnconfirmed(session, second)).toBe(false);
    expect(h.getCoworkState().stopRequests[session]).toBeUndefined();
    expect(h.submitSteer).not.toHaveBeenCalled();
    expect(h.continueSession).not.toHaveBeenCalled();
    expect(await h.coordinator.submitSelected(session, 'later')).toBe(true);
    expect(h.continueSession).toHaveBeenCalledOnce();
  });

  test('a stop learned through steering keeps the message for manual sending', async () => {
    const h = createHarness();
    const session = 'session-a';
    h.openSession(session, CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.submitSteer.mockResolvedValueOnce({ success: false, clientSteerId: 'a',
      status: CoworkSteerStatus.Rejected, reason: CoworkSteerRejectReason.StopPending });
    expect(await h.coordinator.submitSelected(session, 'a')).toBe(false);
    expect(h.getCoworkState().stopRequests[session].phase).toBe(CoworkStopPhase.Unconfirmed);
    h.openSession(session, CoworkSessionStatusValue.Completed);
    h.coordinator.handleSessionCompleted(session);
    expect(h.continueSession).not.toHaveBeenCalled();
    expect(h.getCoworkState().pendingSteers[session][0].delivery).toBeUndefined();
    expect(h.getCoworkState().rejectedSteers[session]).toBeUndefined();
  });

  test('late completion after a stop cannot send a cancelled click until a fresh turn runs', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    const click = h.coordinator.submitSelected('session-a', 'a');
    h.coordinator.handleStopRequested('session-a');
    await click;
    h.coordinator.handleSessionRunning('session-a'); // final stream chunk from the old turn
    h.openSession('session-a', CoworkSessionStatusValue.Completed);
    h.coordinator.handleSessionCompleted('session-a');
    h.coordinator.handleSessionCompleted('session-a');
    expect(h.getCoworkState().pendingSteers['session-a'][0].delivery).toBeUndefined();
    expect(h.continueSession).not.toHaveBeenCalled();
    h.coordinator.handleSessionRunning('session-a', true);
    h.coordinator.handleSessionCompleted('session-a');
    await vi.waitFor(() => expect(h.continueSession).toHaveBeenCalledTimes(1));
  });

  test('a stop clears the admitted preview without replaying it or removing other local entries', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.enqueue(makeSteer('b'));
    await h.coordinator.submitSelected('session-a', 'b');
    h.coordinator.handleSessionIdle('session-a');
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.id)).toEqual(['a']);
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('draft recovery wins a lost admission reply without sending or removing the other queued click', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.enqueue(makeSteer('b'));
    h.submitSteer.mockImplementationOnce(async () => {
      h.coordinator.handleSessionError('session-a');
      h.coordinator.handleRecoveredSteers('session-a', ['b']);
      throw new Error('admission reply lost');
    });
    await h.coordinator.submitSelected('session-a', 'b');
    h.coordinator.handleRecoveredSteers('session-a', ['b']);
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.id)).toEqual(['a']);
    expect(h.getCoworkState().rejectedSteers['session-a']).toBeUndefined();
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('a stop beating a late ACK never restarts work or restores the waiting bubble', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.submitSteer.mockImplementationOnce(async () => {
      h.coordinator.handleSessionIdle('session-a');
      return { success: true, clientSteerId: 'a', status: CoworkSteerStatus.Accepted, awaitingStep: true };
    });
    await h.coordinator.submitSelected('session-a', 'a');
    expect(h.getCoworkState().pendingSteers['session-a']).toBeUndefined();
    expect(h.continueSession).not.toHaveBeenCalled();
  });

  test('natural completion before admission continues only the selected message once', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.enqueue(makeSteer('b'));
    h.submitSteer.mockImplementationOnce(async () => {
      h.openSession('session-a', CoworkSessionStatusValue.Completed);
      h.coordinator.handleSessionCompleted('session-a');
      h.coordinator.handleSessionCompleted('session-a');
      return { success: false, clientSteerId: 'b', status: CoworkSteerStatus.Rejected, reason: CoworkSteerRejectReason.NoActiveTurn };
    });
    expect(await h.coordinator.submitSelected('session-a', 'b')).toBe(true);
    expect(h.continueSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'message-b' }));
    expect(h.getCoworkState().pendingSteers['session-a'].map(item => item.id)).toEqual(['a']);
  });

  test('a user event and completion beating the ACK never resend the steer or strand the next item', async () => {
    const h = createHarness();
    h.openSession('session-a', CoworkSessionStatusValue.Running);
    h.enqueue(makeSteer('a'));
    h.enqueue(makeSteer('b'));
    h.submitSteer.mockImplementationOnce(async () => {
      h.consume('a');
      h.openSession('session-a', CoworkSessionStatusValue.Completed);
      h.coordinator.handleSessionCompleted('session-a');
      return { success: true, clientSteerId: 'a', status: CoworkSteerStatus.Accepted, awaitingStep: true };
    });
    expect(await h.coordinator.submitSelected('session-a', 'a')).toBe(true);
    await vi.waitFor(() => expect(h.continueSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'message-b' })));
    expect(h.getCoworkState().pendingSteers['session-a']).toBeUndefined();
  });

  test('moves a rejected submission out of the pending queue without retrying', async () => {
    const harness = createHarness(false);
    harness.enqueue(makeSteer('steer-1'));

    harness.coordinator.handleSessionCompleted('session-a');

    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      expect(harness.getCoworkState().pendingSteers['session-a']).toBeUndefined();
      expect(harness.getCoworkState().rejectedSteers['session-a']).toHaveLength(1);
    });
    harness.coordinator.handleSessionCompleted('session-a');
    expect(harness.continueSession).toHaveBeenCalledTimes(1);
  });

  test('keeps different session queues independent', async () => {
    const harness = createHarness();
    harness.enqueue(makeSteer('steer-a', 'session-a'));
    harness.enqueue(makeSteer('steer-b', 'session-b'));

    harness.coordinator.handleSessionCompleted('session-a');
    harness.coordinator.handleSessionCompleted('session-b');

    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(2));
    expect(harness.continueSession.mock.calls.map(call => call[0].sessionId).sort()).toEqual([
      'session-a',
      'session-b',
    ]);
  });

  test('uses the capability and media snapshot captured with the queued item', async () => {
    const harness = createHarness();
    harness.enqueue({
      ...makeSteer('steer-1'),
      skillPrompt: 'selected skill routing',
      activeSkillIds: ['skill-a'],
      runtimeSkillIds: ['skill-a', 'skill-from-kit'],
      kitIds: ['kit-a'],
      mediaSelection: { mode: 'image', modelId: 'image-model' },
    });

    harness.coordinator.handleSessionCompleted('session-a');

    await vi.waitFor(() => expect(harness.continueSession).toHaveBeenCalledTimes(1));
    expect(harness.continueSession).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-a',
      systemPrompt: expect.stringContaining('selected skill routing'),
      activeSkillIds: ['skill-a'],
      runtimeSkillIds: ['skill-a', 'skill-from-kit'],
      kitIds: ['kit-a'],
      mediaSelection: { mode: 'image', modelId: 'image-model' },
    }));
  });

  test('does not submit queued work on an error event', () => {
    const harness = createHarness();
    harness.enqueue(makeSteer('steer-1'));

    harness.coordinator.handleSessionError('session-a');

    expect(harness.continueSession).not.toHaveBeenCalled();
    expect(harness.getCoworkState().pendingSteers['session-a']).toHaveLength(1);
  });

  test('cancels payload preparation when the session is cleared', async () => {
    type PreparationResult = Awaited<ReturnType<typeof prepareCoworkPromptPayload>>;
    let resolvePreparation: ((result: PreparationResult) => void) | undefined;
    const preparePromptPayload = vi.fn(() => new Promise<PreparationResult>(
      resolve => {
        resolvePreparation = resolve;
      },
    ));
    const harness = createHarness(true, preparePromptPayload);
    harness.enqueue(makeSteer('steer-1'));

    const submission = harness.coordinator.submitSelected('session-a', 'steer-1');
    await vi.waitFor(() => expect(preparePromptPayload).toHaveBeenCalledTimes(1));
    harness.coordinator.clearSession('session-a');
    resolvePreparation?.({
      success: true,
      payload: { finalPrompt: 'message-steer-1' },
    });

    await expect(submission).resolves.toBe(false);
    expect(harness.continueSession).not.toHaveBeenCalled();
  });

  test('discards an entire queued turn when the account changes during preparation', async () => {
    type PreparationResult = Awaited<ReturnType<typeof prepareCoworkPromptPayload>>;
    let resolvePreparation: ((result: PreparationResult) => void) | undefined;
    const preparePromptPayload = vi.fn(() => new Promise<PreparationResult>(
      resolve => {
        resolvePreparation = resolve;
      },
    ));
    const harness = createHarness(true, preparePromptPayload);
    harness.enqueue({
      ...makeSteer('steer-1'),
      text: 'generate an image for account A',
      mediaSelection: { mode: 'image', modelId: 'image-a' },
    });

    const submission = harness.coordinator.submitSelected('session-a', 'steer-1');
    await vi.waitFor(() => expect(preparePromptPayload).toHaveBeenCalledTimes(1));
    harness.setAuthScope('enterprise:6:1002', 2);
    resolvePreparation?.({
      success: true,
      payload: { finalPrompt: 'generate an image for account A' },
    });

    await expect(submission).resolves.toBe(false);
    expect(harness.continueSession).not.toHaveBeenCalled();
    expect(harness.getCoworkState().pendingSteers['session-a']).toBeUndefined();
  });
});
