import { describe, expect, test, vi } from 'vitest';

import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  AttachmentPermissionSettingsPane,
  AttachmentStageResultKind,
  DshImageMediaType,
  makeStagedAttachmentPath,
  StagedAttachmentKind,
} from '../../shared/attachments/constants';
import {
  type AttachmentIntakeBridge,
  discardStagedAttachment,
  formatAttachmentIntakeError,
  intakeIncomingFiles,
  intakeNativePaths,
  openAttachmentPermissionSettings,
  pickAccessibleAttachmentFiles,
} from './attachmentIntake';

function makeFile(name: string, type: string, content = 'abc'): File {
  const bytes = new TextEncoder().encode(content);
  return {
    name,
    type,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
}

describe('attachmentIntake', () => {
  test('enables clipboard fallback only for single pasted image and stages WeChat image cleanly', async () => {
    const wechatPath = '/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/Documents/pic.png';
    const bridge: AttachmentIntakeBridge = {
      getPathForFile: () => wechatPath,
      stageFromPath: vi.fn(async () => ({
        success: true as const,
        resultKind: AttachmentStageResultKind.Staged,
        staged: {
          stageId: 'stage-wechat-1',
          kind: StagedAttachmentKind.Image,
          name: 'pic.png',
          mimeType: DshImageMediaType.Png,
          byteSize: 2048,
          previewDataUrl: 'data:image/jpeg;base64,thumb',
        },
      })),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeIncomingFiles({
      files: [makeFile('pic.png', 'image/png')],
      source: AttachmentIntakeSource.Paste,
      sessionId: 'session-1',
      bridge,
    });

    expect(bridge.stageFromPath).toHaveBeenCalledWith({
      filePath: wechatPath,
      source: AttachmentIntakeSource.Paste,
      fileName: 'pic.png',
      mimeType: 'image/png',
      allowClipboardFallback: true,
      sessionId: 'session-1',
    });
    expect(result.errors).toEqual([]);
    expect(result.attachments).toEqual([{
      path: makeStagedAttachmentPath('stage-wechat-1'),
      name: 'pic.png',
      isImage: true,
      dataUrl: 'data:image/jpeg;base64,thumb',
      stageId: 'stage-wechat-1',
      mimeType: DshImageMediaType.Png,
      byteSize: 2048,
      sourceLocalPath: undefined,
    }]);
  });

  test('disables clipboard fallback for multi-file pastes and fails fast on unreadable non-image files', async () => {
    const bridge: AttachmentIntakeBridge = {
      getPathForFile: (file) => `/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/${file.name}`,
      stageFromPath: vi.fn(async (req) => ({
        success: false as const,
        errorCode: AttachmentIntakeErrorCode.PermissionDenied,
        error: 'EPERM',
        path: req.filePath,
      })),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeIncomingFiles({
      files: [makeFile('report.xlsx', 'application/vnd.ms-excel'), makeFile('a.png', 'image/png')],
      source: AttachmentIntakeSource.Paste,
      bridge,
      readFileBytes: async () => {
        throw new Error('EPERM');
      },
    });

    expect(bridge.stageFromPath).toHaveBeenNthCalledWith(1, expect.objectContaining({
      allowClipboardFallback: false,
    }));
    expect(bridge.stageFromPath).toHaveBeenNthCalledWith(2, expect.objectContaining({
      allowClipboardFallback: false,
    }));
    // Non-image unreadable file never triggers stageFromBytes and never degrades to a broken attachment
    expect(bridge.stageFromBytes).not.toHaveBeenCalled();
    expect(result.attachments).toEqual([]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]?.code).toBe(AttachmentIntakeErrorCode.PermissionDenied);
  });

  test('falls back to File bytes for pasted image when stageFromPath fails', async () => {
    const bridge: AttachmentIntakeBridge = {
      getPathForFile: () => '/tmp/stale.png',
      stageFromPath: vi.fn(async () => ({
        success: false as const,
        errorCode: AttachmentIntakeErrorCode.NotFound,
        error: 'ENOENT',
      })),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(async () => ({
        success: true as const,
        resultKind: AttachmentStageResultKind.Staged,
        staged: {
          stageId: 'stage-fallback-1',
          kind: StagedAttachmentKind.Image,
          name: 'stale.png',
          mimeType: DshImageMediaType.Png,
          byteSize: 3,
        },
      })),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeIncomingFiles({
      files: [makeFile('stale.png', 'image/png', 'png')],
      source: AttachmentIntakeSource.Paste,
      bridge,
    });

    expect(bridge.stageFromBytes).toHaveBeenCalledTimes(1);
    expect(result.errors).toEqual([]);
    expect(result.attachments[0]?.stageId).toBe('stage-fallback-1');
  });

  test('intakeNativePaths stages images and keeps readable non-image files as PathReference', async () => {
    const bridge: AttachmentIntakeBridge = {
      stageFromPath: vi.fn(async (req) => {
        if (req.filePath.endsWith('.png')) {
          return {
            success: true as const,
            resultKind: AttachmentStageResultKind.Staged,
            staged: {
              stageId: 'stage-picker-img',
              kind: StagedAttachmentKind.Image,
              name: 'diagram.png',
              mimeType: DshImageMediaType.Png,
              byteSize: 512,
              sourceLocalPath: req.filePath,
            },
          };
        }
        return {
          success: true as const,
          resultKind: AttachmentStageResultKind.PathReference,
          path: req.filePath,
          name: 'notes.txt',
          isDirectory: false,
          byteSize: 42,
        };
      }),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeNativePaths({
      paths: ['/workspace/diagram.png', '/workspace/notes.txt'],
      bridge,
    });

    expect(result.errors).toEqual([]);
    expect(result.attachments).toHaveLength(2);
    expect(result.attachments[0]).toMatchObject({
      stageId: 'stage-picker-img',
      isImage: true,
      sourceLocalPath: '/workspace/diagram.png',
    });
    expect(result.attachments[1]).toEqual({
      path: '/workspace/notes.txt',
      name: 'notes.txt',
      isDirectory: false,
      byteSize: 42,
    });
  });

  test('discardStagedAttachment dispatches discard only for staged paths and formats errors via translator', () => {
    const discardStaged = vi.fn(async () => ({ success: true }));
    const bridge: AttachmentIntakeBridge = {
      stageFromPath: vi.fn(),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(),
      discardStaged,
    };

    discardStagedAttachment({ path: '/workspace/readme.md' }, bridge);
    expect(discardStaged).not.toHaveBeenCalled();

    discardStagedAttachment({ path: makeStagedAttachmentPath('abc-123') }, bridge);
    expect(discardStaged).toHaveBeenCalledWith({ stageId: 'abc-123' });

    const t = (key: string) => `[${key}]`;
    expect(formatAttachmentIntakeError({
      code: AttachmentIntakeErrorCode.PermissionDenied,
      fileName: 'secret.pdf',
      message: 'EPERM',
    }, t)).toBe('[coworkAttachmentPermissionDenied]');
    expect(formatAttachmentIntakeError({
      code: AttachmentIntakeErrorCode.TooLarge,
      fileName: 'huge.png',
      message: 'too large',
    }, t)).toBe('[coworkAttachmentTooLarge]');
  });

  test('reads protected container files (.html, .pdf, .docx, .xlsx) via synchronous File bytes before touching stageFromPath', async () => {
    const wechatFiles = [
      { name: 'page.html', mime: 'text/html', content: '<h1>hi</h1>' },
      { name: 'doc.pdf', mime: 'application/pdf', content: '%PDF-1.7' },
      { name: 'spec.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', content: 'PKdocx' },
      { name: 'sheet.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content: 'PKxlsx' },
    ];
    let stageCount = 0;
    const bridge: AttachmentIntakeBridge = {
      getPathForFile: (file) => `/Users/alice/Library/Containers/com.tencent.xinWeChat/Data/RWTemp/${file.name}`,
      stageFromPath: vi.fn(async () => ({
        success: false as const,
        errorCode: AttachmentIntakeErrorCode.PermissionDenied,
        error: 'EPERM',
        isProtectedContainer: true,
      })),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(async (req) => {
        stageCount += 1;
        return {
          success: true as const,
          resultKind: AttachmentStageResultKind.Staged,
          staged: {
            stageId: `stage-file-${stageCount}`,
            kind: StagedAttachmentKind.File,
            name: req.fileName,
            mimeType: req.mimeType ?? 'application/octet-stream',
            byteSize: req.bytes instanceof Uint8Array ? req.bytes.byteLength : req.bytes.length,
          },
        };
      }),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeIncomingFiles({
      files: wechatFiles.map(item => makeFile(item.name, item.mime, item.content)),
      source: AttachmentIntakeSource.Paste,
      sessionId: 'sess-1',
      workspaceDir: '/workspace',
      bridge,
    });

    // DSH-first: synchronous browser File.arrayBuffer() stages all 4 types without calling fs.open()
    expect(bridge.stageFromPath).not.toHaveBeenCalled();
    expect(bridge.stageFromBytes).toHaveBeenCalledTimes(4);
    expect(result.errors).toEqual([]);
    expect(result.attachments.map(item => item.name)).toEqual([
      'page.html',
      'doc.pdf',
      'spec.docx',
      'sheet.xlsx',
    ]);
  });

  test('falls back to Chromium File bytes for ordinary Downloads file when stageFromPath returns PermissionDenied', async () => {
    const downloadsPdf = '/Users/alice/Downloads/report.pdf';
    const bridge: AttachmentIntakeBridge = {
      getPathForFile: () => downloadsPdf,
      stageFromPath: vi.fn(async () => ({
        success: false as const,
        errorCode: AttachmentIntakeErrorCode.PermissionDenied,
        error: 'EPERM',
        path: downloadsPdf,
      })),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(async () => ({
        success: true as const,
        resultKind: AttachmentStageResultKind.Staged,
        staged: {
          stageId: 'stage-pdf-1',
          kind: StagedAttachmentKind.File,
          name: 'report.pdf',
          mimeType: 'application/pdf',
          byteSize: 8,
        },
      })),
      discardStaged: vi.fn(async () => ({ success: true })),
    };

    const result = await intakeIncomingFiles({
      files: [makeFile('report.pdf', 'application/pdf', '%PDF-1.7')],
      source: AttachmentIntakeSource.Drop,
      sessionId: 'sess-1',
      workspaceDir: '/workspace',
      bridge,
    });

    expect(bridge.stageFromPath).toHaveBeenCalledWith(expect.objectContaining({
      workspaceDir: '/workspace',
    }));
    expect(bridge.stageFromBytes).toHaveBeenCalledWith(expect.objectContaining({
      fileName: 'report.pdf',
      isImage: false,
      sessionId: 'sess-1',
    }));
    expect(result.errors).toEqual([]);
    expect(result.attachments[0]?.stageId).toBe('stage-pdf-1');
  });

  test('routes permission recovery helpers to the right macOS pane and stages dialog-picked files', async () => {
    const openPermissionSettings = vi.fn(async () => ({ success: true }));
    const pickAccessibleFile = vi.fn(async () => ({
      success: true,
      outcomes: [{
        success: true as const,
        resultKind: AttachmentStageResultKind.Staged,
        staged: {
          stageId: 'picked-xlsx-1',
          kind: StagedAttachmentKind.File,
          name: 'report.xlsx',
          mimeType: 'application/octet-stream',
          byteSize: 64,
        },
      }],
    }));
    const bridge: AttachmentIntakeBridge = {
      stageFromPath: vi.fn(),
      stageFromClipboard: vi.fn(),
      stageFromBytes: vi.fn(),
      discardStaged: vi.fn(async () => ({ success: true })),
      openPermissionSettings,
      pickAccessibleFile,
    };

    await expect(openAttachmentPermissionSettings({ isProtectedContainer: true }, bridge)).resolves.toBe(true);
    expect(openPermissionSettings).toHaveBeenLastCalledWith({
      pane: AttachmentPermissionSettingsPane.FullDiskAccess,
    });

    await expect(openAttachmentPermissionSettings({ isProtectedContainer: false }, bridge)).resolves.toBe(true);
    expect(openPermissionSettings).toHaveBeenLastCalledWith({
      pane: AttachmentPermissionSettingsPane.FilesAndFolders,
    });

    const picked = await pickAccessibleAttachmentFiles({
      defaultPath: '/Users/alice/Downloads/report.xlsx',
      fileName: 'report.xlsx',
      sessionId: 'sess-1',
      workspaceDir: '/workspace',
      bridge,
    });
    expect(picked.canceled).toBe(false);
    expect(picked.errors).toEqual([]);
    expect(picked.attachments[0]?.stageId).toBe('picked-xlsx-1');
  });
});
