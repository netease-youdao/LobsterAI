import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  AttachmentIpcChannel,
  AttachmentPermissionSettingsPane,
  AttachmentStageResultKind,
  DshImageMediaType,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type {
  AttachmentStageOutcome,
  OpenAttachmentPermissionSettingsResponse,
  PickAccessibleFileResponse,
  ReadDurableImageResponse,
} from '../../../shared/attachments/types';
import type { ClipboardBackend } from '../../libs/attachments/clipboardImageReader';
import { CoworkAttachmentStageService } from '../../libs/attachments/coworkAttachmentStageService';
import { registerAttachmentHandlers } from './handlers';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function createMockIpc() {
  const handlers = new Map<string, (event: unknown, arg?: unknown) => Promise<unknown>>();
  return {
    handle: (channel: string, listener: (event: unknown, arg?: unknown) => Promise<unknown>) => {
      handlers.set(channel, listener);
    },
    invoke: async <T>(channel: string, arg?: unknown): Promise<T> => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler for ${channel}`);
      return fn({}, arg) as Promise<T>;
    },
  };
}

function createClipboard(pngBytes?: Buffer): ClipboardBackend {
  return {
    availableFormats: () => (pngBytes ? ['public.png'] : []),
    has: (format) => Boolean(pngBytes && format === 'public.png'),
    readBuffer: (format) => (format === 'public.png' && pngBytes ? pngBytes : Buffer.alloc(0)),
    readImage: () => ({
      isEmpty: () => !pngBytes,
      toPNG: () => pngBytes ?? Buffer.alloc(0),
      getSize: () => ({ width: 1, height: 1 }),
    }),
  };
}

describe('registerAttachmentHandlers', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  test('bypasses filesystem open and stages macOS WeChat sandbox image directly from pasteboard memory', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-attach-'));
    tempDirs.push(dir);
    const stageService = new CoworkAttachmentStageService(dir);
    const ipc = createMockIpc();

    registerAttachmentHandlers(ipc as never, {
      stageService,
      clipboard: createClipboard(PNG_1X1),
      platform: 'darwin',
    });

    const outcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: '/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/Documents/RWTemp/wechat.png',
      source: AttachmentIntakeSource.Paste,
      fileName: 'wechat.png',
      mimeType: 'image/png',
      allowClipboardFallback: true,
    });

    expect(outcome).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: {
        kind: StagedAttachmentKind.Image,
        name: 'wechat.png',
        mimeType: DshImageMediaType.Png,
        byteSize: PNG_1X1.byteLength,
      },
    });
    if (outcome.success && outcome.resultKind === AttachmentStageResultKind.Staged) {
      // Never retain the inaccessible WeChat sandbox path as sourceLocalPath
      expect(outcome.staged.sourceLocalPath).toBeUndefined();
      const loaded = await stageService.readStaged(outcome.staged.stageId);
      expect(loaded?.bytes).toEqual(PNG_1X1);
    }
  });

  test('fails fast with PermissionDenied when a macOS protected container image cannot be read from clipboard', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-attach-empty-'));
    tempDirs.push(dir);
    const ipc = createMockIpc();

    registerAttachmentHandlers(ipc as never, {
      stageService: new CoworkAttachmentStageService(dir),
      clipboard: createClipboard(undefined),
      platform: 'darwin',
    });

    const outcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: '/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/Documents/RWTemp/wechat.png',
      source: AttachmentIntakeSource.Paste,
      fileName: 'wechat.png',
      allowClipboardFallback: true,
    });

    expect(outcome).toMatchObject({
      success: false,
      errorCode: AttachmentIntakeErrorCode.PermissionDenied,
    });
  });

  test('returns PathReference for readable non-image files and stages readable local images', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-local-'));
    tempDirs.push(dir);
    const textFile = path.join(dir, 'notes.md');
    const imageFile = path.join(dir, 'chart.png');
    await fs.writeFile(textFile, '# report');
    await fs.writeFile(imageFile, PNG_1X1);

    const stageService = new CoworkAttachmentStageService(path.join(dir, 'stage'));
    const ipc = createMockIpc();
    registerAttachmentHandlers(ipc as never, {
      stageService,
      clipboard: createClipboard(undefined),
      platform: 'darwin',
    });

    const textOutcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: textFile,
      source: AttachmentIntakeSource.Drop,
    });
    expect(textOutcome).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.PathReference,
      path: path.resolve(textFile),
      name: 'notes.md',
      isDirectory: false,
      byteSize: 8,
    });

    const imageOutcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: imageFile,
      source: AttachmentIntakeSource.Drop,
    });
    expect(imageOutcome).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: {
        kind: StagedAttachmentKind.Image,
        name: 'chart.png',
        sourceLocalPath: path.resolve(imageFile),
      },
    });
  });

  test('resolves only existing managed files for messages without original paths', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-file-'));
    tempDirs.push(dir);
    const ipc = createMockIpc();
    registerAttachmentHandlers(ipc as never, {
      stageService: new CoworkAttachmentStageService(dir),
      dshHomeDir: dir,
      clipboard: createClipboard(),
    });
    const digest = 'a'.repeat(64);
    const ref = { attachmentId: `sha256:${digest}`, name: '产品 介绍.docx', bytes: 6 };
    const fileDir = path.join(dir, 'attachments', 'v1', 'files', 'aa', digest);
    const filePath = path.join(fileDir, ref.name);
    await fs.mkdir(fileDir, { recursive: true });
    await fs.writeFile(filePath, 'report');
    const channel = AttachmentIpcChannel.ResolveDurableFilePath;
    expect(await ipc.invoke(channel, ref)).toBe(filePath);
    expect(await ipc.invoke(channel, { ...ref, name: '../report.docx' })).toBeNull();
    await fs.unlink(filePath);
    expect(await ipc.invoke(channel, ref)).toBeNull();
  });

  test('supports StageFromBytes, DiscardStaged, and LRU-cached ReadDurableImage', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-bytes-'));
    tempDirs.push(dir);
    const stageService = new CoworkAttachmentStageService(dir);
    const readDurableImage = vi.fn(async () => ({
      data: PNG_1X1.toString('base64'),
      mediaType: DshImageMediaType.Png,
    }));
    const ipc = createMockIpc();
    registerAttachmentHandlers(ipc as never, {
      stageService,
      clipboard: createClipboard(undefined),
      readDurableImage,
    });

    const stagedOutcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromBytes, {
      bytes: new Uint8Array(PNG_1X1),
      fileName: 'pasted.png',
      mimeType: 'image/png',
      isImage: true,
    });
    expect(stagedOutcome.success).toBe(true);
    if (!stagedOutcome.success || stagedOutcome.resultKind !== AttachmentStageResultKind.Staged) return;

    await ipc.invoke(AttachmentIpcChannel.DiscardStaged, { stageId: stagedOutcome.staged.stageId });
    expect(await stageService.readStaged(stagedOutcome.staged.stageId)).toBeNull();

    const ref = {
      attachmentId: `sha256:${'c'.repeat(64)}`,
      mediaType: DshImageMediaType.Png,
      bytes: PNG_1X1.byteLength,
      width: 1,
      height: 1,
    };
    const firstRead = await ipc.invoke<ReadDurableImageResponse>(AttachmentIpcChannel.ReadDurableImage, {
      sessionId: 'cowork-1',
      attachment: ref,
    });
    const secondRead = await ipc.invoke<ReadDurableImageResponse>(AttachmentIpcChannel.ReadDurableImage, {
      sessionId: 'cowork-1',
      attachment: ref,
    });
    expect(firstRead).toEqual({
      success: true,
      dataUrl: `data:image/png;base64,${PNG_1X1.toString('base64')}`,
      mimeType: DshImageMediaType.Png,
    });
    expect(secondRead).toEqual(firstRead);
    expect(readDurableImage).toHaveBeenCalledTimes(1);
  });

  test('stages out-of-workspace non-image files verbatim while keeping in-workspace files as PathReference', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-workspace-'));
    tempDirs.push(dir);
    const workspaceDir = path.join(dir, 'workspace');
    const downloadsDir = path.join(dir, 'downloads');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.mkdir(downloadsDir, { recursive: true });

    const insideFile = path.join(workspaceDir, 'inside.xlsx');
    const outsideFile = path.join(downloadsDir, 'outside.xlsx');
    await fs.writeFile(insideFile, 'inside-bytes');
    await fs.writeFile(outsideFile, 'outside-bytes');

    const stageService = new CoworkAttachmentStageService(path.join(dir, 'stage'));
    const ipc = createMockIpc();
    registerAttachmentHandlers(ipc as never, {
      stageService,
      clipboard: createClipboard(undefined),
      platform: 'darwin',
    });

    const insideOutcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: insideFile,
      source: AttachmentIntakeSource.Drop,
      workspaceDir,
    });
    expect(insideOutcome).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.PathReference,
      path: path.resolve(insideFile),
    });

    const outsideOutcome = await ipc.invoke<AttachmentStageOutcome>(AttachmentIpcChannel.StageFromPath, {
      filePath: outsideFile,
      source: AttachmentIntakeSource.Drop,
      workspaceDir,
    });
    expect(outsideOutcome).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: {
        kind: StagedAttachmentKind.File,
        name: 'outside.xlsx',
        byteSize: 13,
      },
    });
  });

  test('opens macOS privacy settings with fallback and stages files picked via PickAccessibleFile', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-ipc-recover-'));
    tempDirs.push(dir);
    const workspaceDir = path.join(dir, 'workspace');
    const externalFile = path.join(dir, 'report.xlsx');
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.writeFile(externalFile, 'excel-content');

    const openExternal = vi.fn()
      .mockRejectedValueOnce(new Error('new scheme unsupported'))
      .mockResolvedValueOnce(undefined);
    const showOpenDialog = vi.fn(async () => ({
      canceled: false,
      filePaths: [externalFile],
    }));

    const ipc = createMockIpc();
    registerAttachmentHandlers(ipc as never, {
      stageService: new CoworkAttachmentStageService(path.join(dir, 'stage')),
      clipboard: createClipboard(undefined),
      platform: 'darwin',
      openExternal,
      showOpenDialog,
    });

    const settingsRes = await ipc.invoke<OpenAttachmentPermissionSettingsResponse>(
      AttachmentIpcChannel.OpenPermissionSettings,
      { pane: AttachmentPermissionSettingsPane.FullDiskAccess },
    );
    expect(settingsRes).toEqual({ success: true });
    expect(openExternal).toHaveBeenCalledTimes(2);
    expect(openExternal.mock.calls[0]?.[0]).toContain('Privacy_AllFiles');
    expect(openExternal.mock.calls[1]?.[0]).toContain('Privacy_AllFiles');

    const pickedRes = await ipc.invoke<PickAccessibleFileResponse>(
      AttachmentIpcChannel.PickAccessibleFile,
      { defaultPath: externalFile, fileName: 'report.xlsx', workspaceDir },
    );
    expect(pickedRes.success).toBe(true);
    expect(pickedRes.outcomes).toHaveLength(1);
    expect(pickedRes.outcomes[0]).toMatchObject({
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: {
        kind: StagedAttachmentKind.File,
        name: 'report.xlsx',
      },
    });
  });
});
