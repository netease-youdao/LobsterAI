import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ArtifactWorkspaceIpc,
  BlankDocumentKind,
  type CreateBlankDocumentRequest,
  type ListWorkspaceDirectoryRequest,
  type ProbeGitWorkspaceRequest,
} from '../../../shared/artifactPreview/blankDocument';
import { t } from '../../i18n';
import { LibraryFileAccessError, LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import { EMPTY_GIT_PROBE } from './gitProbe';
import { registerArtifactWorkspaceHandlers } from './handlers';

const handle = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ ipcMain: { handle } }));

describe('workspace IPC directory selection and account isolation', () => {
  let root: string;
  let home: string;
  let saved: string;
  let epoch: string;
  const visibleSession = 'visible-session';
  const getSessionCwd = vi.fn((id: string) => id === visibleSession ? saved : undefined);
  const getDefaultCwd = vi.fn(() => root);
  const policy = new LibraryFileAccessPolicy({
    resolvePath: vi.fn(),
    getFileAccess: file => ({ tracked: path.basename(file) === 'private.txt', visible: false }),
  }, () => ({ userId: 'A', scopeKey: 'personal' }), () => epoch);
  const capture = vi.fn(policy.capture.bind(policy));

  function invoke(channel: ArtifactWorkspaceIpc, request: unknown) {
    const handler = handle.mock.calls.find(([key]) => key === channel)![1];
    return handler({}, request);
  }
  const list = (input: ListWorkspaceDirectoryRequest) => invoke(ArtifactWorkspaceIpc.ListDirectory, input);
  const create = (input: CreateBlankDocumentRequest) => invoke(ArtifactWorkspaceIpc.CreateBlankDocument, input);
  const probe = (input: ProbeGitWorkspaceRequest) => invoke(ArtifactWorkspaceIpc.ProbeGitWorkspace, input);

  beforeEach(async () => {
    epoch = 'boot:1';
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'artifact-workspace-'));
    home = path.join(root, 'LobsterAI工作区');
    saved = path.join(root, 'session');
    await Promise.all([fs.mkdir(home), fs.mkdir(saved)]);
    registerArtifactWorkspaceHandlers({ capture, getSessionCwd, getDefaultCwd });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  test('uses the explicit home folder for all document formats, nested listings and Git status', async () => {
    execFileSync('git', ['init', '-b', 'home-branch'], { cwd: home, stdio: 'ignore' });
    const nested = path.join(home, '资料');
    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested, 'private.txt'), 'hidden');
    await fs.writeFile(path.join(nested, 'visible.txt'), 'visible');
    const input = { cwd: home };
    for (const kind of Object.values(BlankDocumentKind)) {
      const result = await create({ ...input, kind, baseName: '计划' });
      expect(result.success).toBe(true);
      expect(path.dirname(result.filePath)).toBe(home);
    }
    expect(await list(input)).toMatchObject({ success: true, rootPath: home, totalCount: 5 });
    expect(await list({ ...input, targetPath: nested })).toMatchObject({
      success: true, entries: [{ name: 'visible.txt' }], totalCount: 1,
    });
    expect(await list({ ...input, targetPath: saved })).toMatchObject({ success: false });
    expect(await probe(input)).toMatchObject({ isGitRepository: true, branch: 'home-branch' });
    expect(getSessionCwd).not.toHaveBeenCalled();
    expect(getDefaultCwd).not.toHaveBeenCalled();
  });

  test('stored sessions always use their own snapshot even when given a different cwd', async () => {
    execFileSync('git', ['init', '-b', 'stored-branch'], { cwd: saved, stdio: 'ignore' });
    const target = { sessionId: visibleSession, cwd: home };
    expect(await create({ ...target, kind: BlankDocumentKind.Markdown, baseName: '草稿' }))
      .toMatchObject({ success: true, filePath: path.join(saved, '草稿.md') });
    expect(await list(target)).toMatchObject({ success: true, rootPath: saved, totalCount: 1 });
    expect(await probe(target)).toMatchObject({ isGitRepository: true, branch: 'stored-branch' });
    expect(await fs.readdir(home)).toEqual([]);
    expect(getDefaultCwd).not.toHaveBeenCalled();
  });

  test('preserves the default for unscoped calls but rejects an explicit relative path', async () => {
    expect(await list({})).toMatchObject({ success: true, rootPath: root });
    expect(await list({ cwd: 'relative' })).toEqual({ success: false, error: t('workspaceDirectoryInvalid') });
    expect(getDefaultCwd).toHaveBeenCalledTimes(1);
  });

  test.each(['unavailable', '__home__', '  '])('never falls back when session "%s" cannot be resolved', async sessionId => {
    const target = { sessionId, cwd: home };
    const failure = { success: false, error: t('workspaceSessionUnavailable') };
    expect(await list(target)).toEqual(failure);
    expect(await create({ ...target, kind: BlankDocumentKind.Word })).toEqual(failure);
    expect(await probe(target)).toEqual(EMPTY_GIT_PROBE);
    expect(capture).not.toHaveBeenCalled();
    expect(getDefaultCwd).not.toHaveBeenCalled();
  });

  test('rejects all three results if the account changes during file access', async () => {
    execFileSync('git', ['init', '-b', 'home-branch'], { cwd: home, stdio: 'ignore' });
    const listing = list({ cwd: home });
    const writing = create({ cwd: home, kind: BlankDocumentKind.Sheet });
    const probing = probe({ cwd: home });
    epoch = 'boot:2';
    expect(await listing).toEqual({ success: false, error: t('libraryFileUnavailable') });
    expect(await writing).toEqual({ success: false, error: t('libraryFileUnavailable') });
    expect(await probing).toEqual(EMPTY_GIT_PROBE);
    expect(await fs.readdir(home)).toEqual(['.git']);
  });

  test('reports missing folders and OS errors without exposing paths or changing access denials', async () => {
    expect(await list({ cwd: path.join(home, 'missing') })).toEqual({
      success: false, error: t('workspaceDirectoryMissing'),
    });
    capture.mockImplementationOnce(() => { throw new LibraryFileAccessError('EACCES'); });
    expect(await list({ cwd: home })).toEqual({ success: false, error: t('workspaceDirectoryPermissionDenied') });
    capture.mockImplementationOnce(() => { throw new LibraryFileAccessError(); });
    expect(await list({ cwd: home })).toEqual({ success: false, error: t('libraryFileUnavailable') });
  });
});
