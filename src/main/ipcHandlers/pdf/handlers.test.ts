import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { BrowserWindow } from 'electron';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DSH_PDF_RPC_ROUTE } from '../../../shared/dshEngine/hostConstants';
import {
  PdfAnnotationAuthor,
  PdfEditAction,
  PdfHighlightColor,
  PdfIpcChannel,
  PdfNavigateSource,
} from '../../../shared/pdf/constants';
import { DshPdfPluginClient, DshPdfRpcAction } from '../../pdf/dshPdfPluginClient';
import { registerPdfHandlers } from './handlers';

const ipc = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: ipc }));

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-pdf-ipc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.clearAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('registerPdfHandlers', () => {
  test('registers IPC channels, rejects non-PDF paths, proxies to DSH plugin RPC, and pushes panel events', async () => {
    const dir = makeTempDir();
    const pdfPath = path.join(dir, 'paper.pdf');
    const txtPath = path.join(dir, 'notes.txt');
    fs.writeFileSync(pdfPath, '%PDF-1.7\n');
    fs.writeFileSync(txtPath, 'plain text');

    const send = vi.fn();
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as BrowserWindow;

    const storedAnnotations = new Map<string, unknown[]>();
    const callPluginRpc = vi.fn(async (route: string, action: string, payload?: Record<string, unknown>) => {
      expect(route).toBe(DSH_PDF_RPC_ROUTE);
      if (action === DshPdfRpcAction.SaveAnnotations) {
        const list = (payload?.annotations as unknown[]) ?? [];
        storedAnnotations.set(String(payload?.filePath), list);
        return { filePath: payload?.filePath, updatedAt: Date.now(), annotations: list };
      }
      if (action === DshPdfRpcAction.ListAnnotations) {
        const list = storedAnnotations.get(String(payload?.filePath)) ?? [];
        return { filePath: payload?.filePath, updatedAt: Date.now(), annotations: list };
      }
      if (action === DshPdfRpcAction.ExportNotesMarkdown) {
        const out = path.join(dir, 'paper-reading-notes.md');
        fs.writeFileSync(out, String(payload?.markdown ?? ''), 'utf8');
        return { outputPath: out };
      }
      if (action === DshPdfRpcAction.Edit) {
        return {
          file: payload?.filePath,
          action: payload?.action,
          outputPath: path.join(dir, 'paper-compressed.pdf'),
          summary: 'compressed',
          undoAvailable: true,
        };
      }
      if (action === DshPdfRpcAction.ListTextRuns) {
        return {
          file: payload?.filePath,
          page: payload?.page,
          runs: [{ index: 1, text: 'Abstract', rect: { x: 0.1, y: 0.2, width: 0.2, height: 0.03 } }],
        };
      }
      if (action === DshPdfRpcAction.UndoEdit) {
        return {
          filePath: payload?.filePath,
          remainingUndos: 0,
        };
      }
      return {};
    });

    const pluginClient = new DshPdfPluginClient({
      getTransport: () => ({
        isReady: () => true,
        callPluginRpc: callPluginRpc as never,
      }),
    });

    const bridge = registerPdfHandlers({
      getWindow: () => fakeWindow,
      pluginClient,
    });

    const invoke = async (channel: string, ...args: unknown[]) => {
      const match = ipc.handle.mock.calls.find(([ch]) => ch === channel);
      expect(match, `handler registered for ${channel}`).toBeDefined();
      return match![1]({}, ...args);
    };

    const bad = await invoke(PdfIpcChannel.Inspect, txtPath);
    expect(bad.success).toBe(false);
    expect(bad.error).toMatch(/\.pdf/i);

    const saved = await invoke(PdfIpcChannel.SaveAnnotations, pdfPath, [
      {
        id: 'a1',
        page: 2,
        color: PdfHighlightColor.Yellow,
        quote: 'Important theorem',
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
        author: PdfAnnotationAuthor.User,
        createdAt: 10,
        updatedAt: 10,
      },
    ]);
    expect(saved.success).toBe(true);
    expect(saved.data.annotations).toHaveLength(1);

    const listed = await invoke(PdfIpcChannel.ListAnnotations, pdfPath);
    expect(listed.success).toBe(true);
    expect(listed.data.annotations).toHaveLength(1);

    const exported = await invoke(PdfIpcChannel.ExportNotesMarkdown, pdfPath, '# Notes\n\n- Test\n');
    expect(exported.success).toBe(true);
    expect(fs.existsSync(exported.data.outputPath)).toBe(true);

    const edited = await invoke(PdfIpcChannel.Edit, {
      filePath: pdfPath,
      action: PdfEditAction.Compress,
      targetSize: '2M',
    });
    expect(edited.success).toBe(true);
    expect(send).toHaveBeenCalledWith(PdfIpcChannel.DocumentUpdatedEvent, {
      filePath: path.join(dir, 'paper-compressed.pdf'),
      action: PdfEditAction.Compress,
    });

    const runs = await invoke(PdfIpcChannel.GetTextRuns, pdfPath, 1);
    expect(runs.success).toBe(true);
    expect(runs.data.runs).toHaveLength(1);
    expect(runs.data.runs[0].text).toBe('Abstract');

    const undone = await invoke(PdfIpcChannel.UndoEdit, pdfPath);
    expect(undone.success).toBe(true);
    expect(undone.data.remainingUndos).toBe(0);
    expect(send).toHaveBeenCalledWith(PdfIpcChannel.DocumentUpdatedEvent, {
      filePath: pdfPath,
      action: PdfEditAction.Repair,
    });

    bridge.notifyNavigate({ page: 5, label: 'Figure 2', source: PdfNavigateSource.Agent });
    expect(send).toHaveBeenCalledWith(PdfIpcChannel.NavigateEvent, {
      page: 5,
      label: 'Figure 2',
      source: PdfNavigateSource.Agent,
    });
  });
});
