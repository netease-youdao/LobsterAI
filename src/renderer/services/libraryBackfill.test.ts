import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { collectSessionArtifactsMock } = vi.hoisted(() => ({
  collectSessionArtifactsMock: vi.fn(),
}));

vi.mock('./artifactDetection', () => ({
  collectSessionArtifacts: collectSessionArtifactsMock,
}));

const originalWindow = globalThis.window;

const createMockElectron = () => ({
  library: {
    getBackfillState: vi.fn(async () => ({
      success: true,
      data: { policyVersion: 0, cursor: undefined, completedAt: undefined },
    })),
    recordCandidates: vi.fn(async () => ({ success: true })),
    setBackfillState: vi.fn(async () => ({ success: true })),
  },
  cowork: {
    listSessions: vi.fn(),
    getSession: vi.fn(),
    getSessionMessages: vi.fn(async () => ({
      success: true,
      messages: [],
      total: 0,
    })),
  },
});

describe('startLibraryBackfill', () => {
  beforeEach(() => {
    vi.resetModules();
    collectSessionArtifactsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  test('uses summary.cwd directly without calling getSession when summary includes cwd', async () => {
    const electron = createMockElectron();
    electron.cowork.listSessions.mockResolvedValueOnce({
      success: true,
      sessions: [
        {
          id: 'sess-1',
          title: 'Feishu Chat',
          scheduledTaskId: null,
          status: 'completed',
          pinned: false,
          cwd: '/workspace/main',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      hasMore: false,
    });
    (globalThis as Record<string, unknown>).window = {
      electron,
      requestIdleCallback: (cb: () => void) => {
        cb();
        return 1;
      },
    };

    const { startLibraryBackfill } = await import('./libraryBackfill');
    await startLibraryBackfill();

    expect(electron.cowork.getSession).not.toHaveBeenCalled();
    expect(electron.cowork.getSessionMessages).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      limit: 200,
      offset: 0,
    });
    expect(collectSessionArtifactsMock).toHaveBeenCalledWith([], 'sess-1', '/workspace/main');
    expect(electron.library.setBackfillState).toHaveBeenCalledTimes(1);
  });

  test('falls back to getSession when summary.cwd is undefined', async () => {
    const electron = createMockElectron();
    electron.cowork.listSessions.mockResolvedValueOnce({
      success: true,
      sessions: [
        {
          id: 'sess-legacy',
          title: 'Legacy Summary',
          scheduledTaskId: null,
          status: 'completed',
          pinned: false,
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      hasMore: false,
    });
    electron.cowork.getSession.mockResolvedValueOnce({
      success: true,
      session: { id: 'sess-legacy', cwd: '/fallback/cwd' },
    });
    (globalThis as Record<string, unknown>).window = {
      electron,
      requestIdleCallback: (cb: () => void) => {
        cb();
        return 1;
      },
    };

    const { startLibraryBackfill } = await import('./libraryBackfill');
    await startLibraryBackfill();

    expect(electron.cowork.getSession).toHaveBeenCalledWith('sess-legacy');
    expect(collectSessionArtifactsMock).toHaveBeenCalledWith([], 'sess-legacy', '/fallback/cwd');
  });
});
