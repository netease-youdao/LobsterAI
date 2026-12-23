import { AgentId, AgentSource } from '@shared/agent';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { CoworkUiEvent } from '../components/cowork/constants';
import { store } from '../store';
import { setAgents, setCurrentAgentId } from '../store/slices/agentSlice';
import {
  dismissDeletedDelegatedRun,
  setActiveDelegatedRun,
  setCurrentSession,
  setSessions,
  updateActiveDelegatedRun,
} from '../store/slices/coworkSlice';
import { type CoworkSession, CoworkSessionStatusValue, SubagentSessionStatus } from '../types/cowork';
import { coworkService } from './cowork';

const request = { parentSessionId: 'parent', runId: 'child' };
const session: CoworkSession = {
  id: 'independent',
  agentId: AgentId.Main,
  title: 'Translation',
  status: CoworkSessionStatusValue.Idle,
  claudeSessionId: null,
  scheduledTaskId: null,
  pinned: false,
  pinOrder: null,
  cwd: '/tmp',
  systemPrompt: '',
  modelOverride: '',
  executionMode: 'local',
  activeSkillIds: [],
  messages: [],
  messagesOffset: 0,
  totalMessages: 0,
  createdAt: 1,
  updatedAt: 1,
};

function setup() {
  const promoteSubagentRun = vi.fn().mockResolvedValue({ success: true, session });
  const dispatchEvent = vi.fn();
  const frame = vi.fn<(callback: FrameRequestCallback) => void>();
  vi.stubGlobal('window', { electron: { cowork: { promoteSubagentRun } }, dispatchEvent });
  vi.stubGlobal('requestAnimationFrame', frame);
  return { promoteSubagentRun, dispatchEvent, frame };
}

afterEach(() => {
  store.dispatch(setCurrentSession(null));
  store.dispatch(setSessions([]));
  store.dispatch(setCurrentAgentId(AgentId.Main));
  store.dispatch(setAgents([]));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('creating an independent conversation', () => {
  test('a linked conversation stays open until the selected run itself is deleted', () => {
    store.dispatch(setActiveDelegatedRun({
      id: request.runId, parentSessionId: request.parentSessionId, agentId: AgentId.Main,
      task: null, label: null, sessionKey: null, createdAt: 1, endedAt: 2, status: SubagentSessionStatus.Done,
    }));
    store.dispatch(updateActiveDelegatedRun({ id: request.runId, promotedSessionId: session.id }));
    store.dispatch(dismissDeletedDelegatedRun('other-run'));
    expect(store.getState().cowork.activeDelegatedRun?.promotedSessionId).toBe(session.id);
    store.dispatch(dismissDeletedDelegatedRun(request.runId));
    expect(store.getState().cowork.activeDelegatedRun).toBeNull();
  });

  test('simultaneous actions create one session, switch to its owner and focus without clearing the draft', async () => {
    const { promoteSubagentRun, dispatchEvent, frame } = setup();
    const otherAgentId = 'other-agent';
    store.dispatch(setAgents([{
      id: otherAgentId, name: 'Editor', description: '', icon: '', model: '', thinkingLevel: '',
      workingDirectory: '', enabled: true, pinned: false, isDefault: false, source: AgentSource.Custom,
      skillIds: [], subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId(otherAgentId));
    expect(store.getState().agent.currentAgentId).toBe(otherAgentId);
    const reload = vi.spyOn(coworkService, 'loadSessions').mockResolvedValue();
    const first = coworkService.promoteDelegatedRun(request);
    const duplicate = coworkService.promoteDelegatedRun(request);
    expect((await first).session?.id).toBe(session.id);
    expect((await duplicate).session).toBeNull();
    expect(promoteSubagentRun).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledWith(session.agentId);
    expect(store.getState().agent.currentAgentId).toBe(session.agentId);
    expect(store.getState().cowork.currentSession?.id).toBe(session.id);
    frame.mock.calls[0][0](0);
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: CoworkUiEvent.FocusInput, detail: { clear: false },
    }));
  });

  test('a failed request can be retried and a late frame cannot focus another session', async () => {
    const { promoteSubagentRun, dispatchEvent, frame } = setup();
    promoteSubagentRun.mockRejectedValueOnce(new Error('failed'));
    expect((await coworkService.promoteDelegatedRun(request)).session).toBeNull();
    expect(frame).not.toHaveBeenCalled();
    dispatchEvent.mockClear();
    expect((await coworkService.promoteDelegatedRun(request)).session?.id).toBe(session.id);
    store.dispatch(setCurrentSession(null));
    frame.mock.calls[0][0](0);
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  test('a follow-up keeps its own submission flow and reuses an already listed session', async () => {
    const { frame } = setup();
    store.dispatch(setSessions([session]));
    await coworkService.promoteDelegatedRun({ ...request, initialPrompt: 'follow-up' });
    expect(store.getState().cowork.sessions.map(item => item.id)).toEqual([session.id]);
    expect(store.getState().cowork.currentSession?.id).toBe(session.id);
    expect(frame).not.toHaveBeenCalled();
  });
});
