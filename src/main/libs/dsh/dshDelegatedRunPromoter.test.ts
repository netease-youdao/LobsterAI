import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentId } from '../../../shared/agent/constants';
import { SubagentRunStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { Agent, CoworkMessage, CoworkSession } from '../../coworkStore';
import type { SubagentRunWithParent } from '../../subagentRunStore';
import {
  derivePromotedSessionTitle,
  DshDelegatedRunPromoter,
} from './dshDelegatedRunPromoter';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-promote-'));
  tempDirs.push(dir);
  return dir;
}

function makeRun(overrides: Partial<SubagentRunWithParent> = {}): SubagentRunWithParent {
  return {
    id: `${DSH_SESSION_ID_PREFIX}child-uuid-1`,
    parentSessionId: 'cw-parent',
    sessionKey: `${DSH_SESSION_ID_PREFIX}child-uuid-1`,
    childCoworkSessionId: null,
    agentId: 'blog-publisher',
    task: 'Publish article to blog',
    label: '发布《DSH 架构解析》到博客',
    status: SubagentRunStatusValue.Done,
    createdAt: 1000,
    endedAt: 2000,
    parentAgentId: 'translator',
    parentTitle: '翻译并发布',
    parentUpdatedAt: 2100,
    callerAgentId: 'translator',
    rootAgentId: 'translator',
    promotedSessionId: null,
    updatedAt: 2000,
    ...overrides,
  };
}

function createHarness(options: {
  run?: SubagentRunWithParent;
  targetAgent?: Partial<Agent> | null;
  forkShouldFail?: boolean;
  history?: CoworkMessage[];
} = {}) {
  const blogDir = makeTempDir();
  const parentDir = makeTempDir();
  const sessions = new Map<string, CoworkSession>();
  const parentSession = {
    id: 'cw-parent',
    title: '翻译并发布',
    claudeSessionId: `${DSH_SESSION_ID_PREFIX}parent-dsh`,
    status: 'completed',
    pinned: false,
    cwd: parentDir,
    systemPrompt: '',
    executionMode: 'local',
    activeSkillIds: [],
    agentId: 'translator',
    createdAt: 500,
    updatedAt: 2100,
    messages: [],
  } as unknown as CoworkSession;
  sessions.set(parentSession.id, parentSession);

  const agentRecord: Agent | null = options.targetAgent === null
    ? null
    : ({
        id: 'blog-publisher',
        name: '博客发布 Agent',
        description: 'Publishes posts',
        systemPrompt: 'You publish blogs.',
        identity: '',
        model: 'deepseek/reasoner',
        icon: 'rocket',
        skillIds: ['blog-deploy'],
        workingDirectory: blogDir,
        enabled: true,
        isDefault: false,
        source: 'custom',
        createdAt: 1,
        updatedAt: 1,
        ...options.targetAgent,
      } as Agent);

  const createSession = vi.fn((
    title: string,
    cwd: string,
    systemPrompt = '',
    executionMode = 'local',
    activeSkillIds: string[] = [],
    agentId = AgentId.Main,
    modelOverride = '',
  ): CoworkSession => {
    const created = {
      id: 'cw-promoted-1',
      title,
      claudeSessionId: null,
      status: 'idle',
      pinned: false,
      cwd,
      systemPrompt,
      executionMode,
      activeSkillIds,
      agentId,
      modelOverride,
      createdAt: 3000,
      updatedAt: 3000,
      messages: [],
    } as unknown as CoworkSession;
    sessions.set(created.id, created);
    return created;
  });

  const addMessage = vi.fn((sessionId: string, msg: { type: CoworkMessage['type']; content: string; metadata?: Record<string, unknown> }, timestamp = 3001): CoworkMessage => {
    const session = sessions.get(sessionId)!;
    const created: CoworkMessage = {
      id: `m-${session.messages.length + 1}`,
      type: msg.type,
      content: msg.content,
      metadata: msg.metadata as CoworkMessage['metadata'],
      timestamp,
    };
    session.messages.push(created);
    return created;
  });

  const updateSession = vi.fn((sessionId: string, updates: { claudeSessionId?: string | null }) => {
    const session = sessions.get(sessionId);
    if (session && updates.claudeSessionId !== undefined) {
      session.claudeSessionId = updates.claudeSessionId;
    }
  });

  const run = options.run ?? makeRun();
  const history = options.history ?? [
    { id: 'h1', type: 'user', content: 'Publish article', timestamp: 1001 },
    { id: 'h2', type: 'assistant', content: 'Published at https://blog.example.com/1', timestamp: 1999, metadata: { isStreaming: true } },
  ];

  const forkSession = options.forkShouldFail
    ? vi.fn(async () => { throw new Error('DSH history unavailable'); })
    : vi.fn(async () => ({ sessionId: 'forked-dsh-99' }));
  const bindSessionContext = vi.fn(async () => {});
  const setPromotedSession = vi.fn();
  const onSessionsChanged = vi.fn();
  const recordLocalBinding = vi.fn();
  const syncSessionTitleToDsh = vi.fn();

  const promoter = new DshDelegatedRunPromoter({
    coworkStore: {
      getSession: (id) => sessions.get(id) ?? null,
      getAgent: (id) => (agentRecord && agentRecord.id === id ? agentRecord : null),
      createSession,
      addMessage,
      updateSession,
    },
    subagentSessions: {
      getSubagentRunWithParent: (id) => (id === run.id ? run : null),
      getSubTaskHistory: vi.fn(async () => history),
      setPromotedSession,
    },
    hostManager: {
      isReady: () => true,
      start: vi.fn(async () => {}),
      bindSessionContext,
      getClient: () => ({ forkSession }),
    },
    recordLocalBinding,
    syncSessionTitleToDsh,
    onSessionsChanged,
  });

  return {
    promoter,
    blogDir,
    parentDir,
    createSession,
    addMessage,
    updateSession,
    forkSession,
    bindSessionContext,
    setPromotedSession,
    onSessionsChanged,
    recordLocalBinding,
    syncSessionTitleToDsh,
  };
}

describe('DshDelegatedRunPromoter', () => {
  test('derives title preferring label, then first task line, then parent title', () => {
    expect(derivePromotedSessionTitle(makeRun({ label: '发布博客' }))).toBe('发布博客');
    expect(derivePromotedSessionTitle(makeRun({ label: null, task: 'Line 1\nLine 2' }))).toBe('Line 1');
    expect(derivePromotedSessionTitle(makeRun({ label: null, task: null, parentTitle: '父标题' }))).toBe('父标题');
  });

  test('promotes completed delegated run into standalone session and forks native DSH context', async () => {
    const h = createHarness();
    const promoted = await h.promoter.promoteRun('cw-parent', `${DSH_SESSION_ID_PREFIX}child-uuid-1`);

    expect(promoted.id).toBe('cw-promoted-1');
    expect(promoted.agentId).toBe('blog-publisher');
    expect(promoted.cwd).toBe(h.blogDir);
    expect(promoted.claudeSessionId).toBe(`${DSH_SESSION_ID_PREFIX}forked-dsh-99`);
    expect(promoted.messages).toHaveLength(2);
    expect(promoted.messages[1].metadata?.isStreaming).toBe(false);
    expect(h.createSession).toHaveBeenCalledWith(
      promoted.title, h.blogDir, 'You publish blogs.', 'local', ['blog-deploy'], 'blog-publisher', 'deepseek/reasoner',
      expect.objectContaining({ inheritOwnershipFromSessionId: 'cw-parent' }),
    );

    expect(h.forkSession).toHaveBeenCalledWith({ sessionId: 'child-uuid-1' });
    expect(h.bindSessionContext).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'forked-dsh-99',
      coworkSessionId: 'cw-promoted-1',
      agentId: 'blog-publisher',
      workspaceDir: h.blogDir,
      sideChat: false,
    }));
    expect(h.setPromotedSession).toHaveBeenCalledWith(`${DSH_SESSION_ID_PREFIX}child-uuid-1`, 'cw-promoted-1');
    expect(h.onSessionsChanged).toHaveBeenCalledWith(['cw-promoted-1']);
  });

  test('degrades gracefully to local history when native DSH session/fork fails', async () => {
    const h = createHarness({ forkShouldFail: true });
    const promoted = await h.promoter.promoteRun('cw-parent', `${DSH_SESSION_ID_PREFIX}child-uuid-1`);

    expect(promoted.id).toBe('cw-promoted-1');
    expect(promoted.claudeSessionId).toBeNull();
    expect(promoted.messages).toHaveLength(2);
    expect(h.setPromotedSession).toHaveBeenCalledWith(`${DSH_SESSION_ID_PREFIX}child-uuid-1`, 'cw-promoted-1');
    expect(h.onSessionsChanged).toHaveBeenCalledWith(['cw-promoted-1']);
  });

  test('rejects promoting a running delegated task and falls back to main if target agent was deleted', async () => {
    const runningHarness = createHarness({ run: makeRun({ status: SubagentRunStatusValue.Running }) });
    await expect(
      runningHarness.promoter.promoteRun('cw-parent', `${DSH_SESSION_ID_PREFIX}child-uuid-1`),
    ).rejects.toThrow('Wait for the delegated task to finish');

    const deletedAgentHarness = createHarness({ targetAgent: null });
    const promoted = await deletedAgentHarness.promoter.promoteRun('cw-parent', `${DSH_SESSION_ID_PREFIX}child-uuid-1`);
    expect(promoted.agentId).toBe(AgentId.Main);
    expect(promoted.cwd).toBe(deletedAgentHarness.parentDir);
  });
});
