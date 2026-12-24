import { afterEach, describe, expect, test, vi } from 'vitest';

import { BlankDocumentKind } from '../../shared/artifactPreview/blankDocument';
import {
  ArtifactBrowserWindowOpenDisposition,
  type ArtifactBrowserWindowOpenEvent,
} from '../../shared/artifactPreview/constants';
import { COWORK_TEMP_SESSION_ID_PREFIX } from '../../shared/cowork/constants';
import { store } from '../store';
import { invalidateAuthAccountContext } from '../store/slices/authSlice';
import { CoworkArtifactScope } from '../types/artifact';
import {
  createBlankWorkspaceDocument,
  listWorkspaceDirectory,
  probeWorkspaceGitStatus,
  readWorkspaceChangesReview,
  subscribeArtifactBrowserWindowOpen,
} from './artifactWorkspace';
import { i18nService } from './i18n';

describe('artifact workspace requests', () => {
  const cwd = 'F:\\LobsterAI工作区';
  const home = { sessionId: CoworkArtifactScope.Home, cwd };
  const document = { kind: BlankDocumentKind.Word, baseName: '报告' };
  const listing = { targetPath: `${cwd}\\资料`, includeHidden: true };

  function setup() {
    const api = {
      listWorkspaceDirectory: vi.fn().mockResolvedValue({ success: true, entries: [] }),
      createBlankDocument: vi.fn().mockResolvedValue({ success: true, fileName: '报告.docx' }),
      probeGitWorkspace: vi.fn().mockResolvedValue({ isGitRepository: true, branch: 'main' }),
    };
    vi.stubGlobal('window', { electron: { artifact: api } });
    return api;
  }

  afterEach(() => vi.unstubAllGlobals());

  test('logs review failures without exposing the Git error or session and preserves the rejection', async () => {
    const error = new Error('private remote URL');
    const read = vi.fn().mockRejectedValue(error);
    vi.stubGlobal('window', { electron: { workspaceReview: { read } } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(readWorkspaceChangesReview('private session')).rejects.toBe(error);
      expect(warn).toHaveBeenCalledExactlyOnceWith('[ArtifactWorkspace] Repository review failed', {
        elapsedMs: expect.any(Number),
      });
    } finally {
      warn.mockRestore();
    }
  });

  test('Home uses the current directory for every operation without sending the UI scope', async () => {
    const api = setup();
    await listWorkspaceDirectory({ ...home, ...listing });
    await createBlankWorkspaceDocument({ ...home, ...document });
    expect(await probeWorkspaceGitStatus(home)).toMatchObject({ isGitRepository: true, branch: 'main' });
    expect(api.listWorkspaceDirectory.mock.calls[0][0]).toStrictEqual({ cwd, ...listing });
    expect(api.createBlankDocument.mock.calls[0][0]).toStrictEqual({ cwd, ...document });
    expect(api.probeGitWorkspace.mock.calls[0][0]).toStrictEqual({ cwd });

    const draft = { ...home, cwd: '/tmp/draft' };
    await listWorkspaceDirectory(draft);
    expect(api.listWorkspaceDirectory).toHaveBeenLastCalledWith({ cwd: draft.cwd });
  });

  test.each([
    { ...home, cwd: '  ' },
    { sessionId: CoworkArtifactScope.Home },
    { sessionId: `${COWORK_TEMP_SESSION_ID_PREFIX}42`, cwd },
  ])('does not read, probe or write a fallback directory for $sessionId with cwd=$cwd', async target => {
    const api = setup();
    expect(await listWorkspaceDirectory(target)).toMatchObject({ success: false });
    expect(await createBlankWorkspaceDocument({ ...target, ...document })).toMatchObject({ success: false });
    expect(await probeWorkspaceGitStatus(target)).toMatchObject({ isGitRepository: false });
    for (const method of Object.values(api)) expect(method).not.toHaveBeenCalled();
  });

  test('uses the real session once available and never retries a denied request with cwd', async () => {
    const api = setup();
    const pending = { sessionId: `${COWORK_TEMP_SESSION_ID_PREFIX}42`, cwd };
    await listWorkspaceDirectory(pending);
    await probeWorkspaceGitStatus(pending);
    const sessionId = 'stored-session';
    const target = { sessionId, cwd };
    const denied = { success: false, error: 'denied' };
    api.listWorkspaceDirectory.mockResolvedValue(denied);
    api.createBlankDocument.mockResolvedValue(denied);
    api.probeGitWorkspace.mockRejectedValue(new Error('denied'));
    expect(await listWorkspaceDirectory({ ...target, ...listing })).toEqual(denied);
    expect(await createBlankWorkspaceDocument({ ...target, ...document })).toEqual(denied);
    expect(await probeWorkspaceGitStatus(target)).toMatchObject({ isGitRepository: false });
    expect(api.listWorkspaceDirectory).toHaveBeenCalledExactlyOnceWith({ sessionId, ...listing });
    expect(api.createBlankDocument).toHaveBeenCalledExactlyOnceWith({ sessionId, ...document });
    expect(api.probeGitWorkspace).toHaveBeenCalledExactlyOnceWith({ sessionId });
  });

  test('discards stale responses if the account changes while IPC is in flight', async () => {
    setup();
    const listingRequest = listWorkspaceDirectory(home);
    const createRequest = createBlankWorkspaceDocument({ ...home, ...document });
    const probeRequest = probeWorkspaceGitStatus(home);
    store.dispatch(invalidateAuthAccountContext());
    const denied = { success: false, error: i18nService.t('accountSessionChanged') };
    expect(await listingRequest).toEqual(denied);
    expect(await createRequest).toEqual(denied);
    expect(await probeRequest).toMatchObject({ isGitRepository: false, branch: null });
  });
});

describe('subscribeArtifactBrowserWindowOpen', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  test('multiplexes multiple tab subscribers onto a single IPC listener and unsubscribes cleanly', () => {
    let ipcCallback: ((event: ArtifactBrowserWindowOpenEvent) => void) | undefined;
    const unsubscribeIpc = vi.fn();
    const onBrowserWindowOpen = vi.fn((callback: (event: ArtifactBrowserWindowOpenEvent) => void) => {
      ipcCallback = callback;
      return unsubscribeIpc;
    });

    (globalThis as { window?: unknown }).window = {
      electron: {
        artifact: {
          onBrowserWindowOpen,
        },
      },
    };

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const offA = subscribeArtifactBrowserWindowOpen(listenerA);
    const offB = subscribeArtifactBrowserWindowOpen(listenerB);

    expect(onBrowserWindowOpen).toHaveBeenCalledTimes(1);

    const payload: ArtifactBrowserWindowOpenEvent = {
      webContentsId: 9,
      url: 'https://www.baidu.com/s?wd=test',
      disposition: ArtifactBrowserWindowOpenDisposition.ForegroundTab,
      referrer: 'https://www.baidu.com/',
    };
    ipcCallback?.(payload);

    expect(listenerA).toHaveBeenCalledWith(payload);
    expect(listenerB).toHaveBeenCalledWith(payload);

    offA();
    expect(unsubscribeIpc).not.toHaveBeenCalled();

    offB();
    expect(unsubscribeIpc).toHaveBeenCalledTimes(1);

    // Subscribing again re-registers the underlying IPC listener.
    const listenerC = vi.fn();
    const offC = subscribeArtifactBrowserWindowOpen(listenerC);
    expect(onBrowserWindowOpen).toHaveBeenCalledTimes(2);
    offC();
    expect(unsubscribeIpc).toHaveBeenCalledTimes(2);
  });
});
