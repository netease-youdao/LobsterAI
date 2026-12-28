import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DSH_PDF_RPC_ROUTE,
  DSH_PDF_TOOL,
  DshPermissionPreset,
} from '../../shared/dshEngine/hostConstants';
import { PdfEditAction, PdfEngineSource, PdfNavigateSource } from '../../shared/pdf/constants';
import { evaluateDshToolApproval } from '../libs/dsh/dshHostBridgeWiring';
import { DshRemoteError } from '../libs/dsh/dshTypertClient';
import {
  DshPdfEventType,
  DshPdfPluginClient,
  DshPdfRpcAction,
  type DshPdfRpcTransport,
} from './dshPdfPluginClient';

describe('DshPdfPluginClient', () => {
  test('returns pluginActive=false gracefully when host is disconnected or plugin returns HTTP 404', async () => {
    const disconnected = new DshPdfPluginClient({ getTransport: () => null });
    const statusOffline = await disconnected.getStatus();
    expect(statusOffline.available).toBe(false);
    expect(statusOffline.pluginActive).toBe(false);
    expect(statusOffline.source).toBe(PdfEngineSource.Missing);

    const disabledTransport: DshPdfRpcTransport = {
      isReady: () => true,
      callPluginRpc: vi.fn(async () => {
        throw new DshRemoteError('http/404', 'Not found');
      }),
    };
    const disabled = new DshPdfPluginClient({ getTransport: () => disabledTransport });
    const statusDisabled = await disabled.getStatus();
    expect(statusDisabled.available).toBe(false);
    expect(statusDisabled.pluginActive).toBe(false);
    expect(statusDisabled.error).toMatch(/dsh-darkline-pdf/i);
    await expect(disabled.inspect('/tmp/a.pdf')).rejects.toThrow(/Settings → Plugins/);
  });

  test('forwards RPC calls and marks pluginActive=true when dsh-darkline-pdf responds', async () => {
    const callPluginRpc = vi.fn(async (route: string, action: string, payload?: unknown) => {
      expect(route).toBe(DSH_PDF_RPC_ROUTE);
      if (action === DshPdfRpcAction.EngineStatus) {
        return {
          available: true,
          version: '1.7.7',
          platformSupported: true,
          source: PdfEngineSource.Bundled,
        };
      }
      if (action === DshPdfRpcAction.Outline) {
        return { file: (payload as { filePath: string }).filePath, source: 'embedded', entries: [] };
      }
      return { ok: true };
    });

    const client = new DshPdfPluginClient({
      getTransport: () => ({
        isReady: () => true,
        callPluginRpc: callPluginRpc as DshPdfRpcTransport['callPluginRpc'],
      }),
    });

    const status = await client.getStatus();
    expect(status.available).toBe(true);
    expect(status.pluginActive).toBe(true);
    expect(status.version).toBe('1.7.7');

    const outline = await client.outline('/tmp/paper.pdf', true);
    expect(outline.source).toBe('embedded');
    expect(callPluginRpc).toHaveBeenCalledWith(
      DSH_PDF_RPC_ROUTE,
      DshPdfRpcAction.Outline,
      { filePath: '/tmp/paper.pdf', generateIfEmpty: true },
      undefined,
    );
  });

  test('streams pollEvents to onNavigate / onDocumentUpdated, ignores rpc echoes, and resets seq on restart', async () => {
    const navigated: unknown[] = [];
    const updated: unknown[] = [];
    let pollCount = 0;

    const client = new DshPdfPluginClient({
      pollTimeoutMs: 500,
      idleBackoffMs: 10,
      errorBackoffMs: 10,
      getTransport: () => ({
        isReady: () => true,
        callPluginRpc: (async (_route, action, payload, signal) => {
          expect(action).toBe(DshPdfRpcAction.PollEvents);
          pollCount += 1;
          const afterSeq = (payload as { afterSeq?: number })?.afterSeq ?? 0;

          if (pollCount === 1) {
            expect(afterSeq).toBe(0);
            return {
              latestSeq: 3,
              events: [
                {
                  seq: 1,
                  type: DshPdfEventType.Navigate,
                  payload: {
                    filePath: '/tmp/paper.pdf',
                    page: 4,
                    label: 'Table 1',
                    source: PdfNavigateSource.Agent,
                  },
                },
                {
                  seq: 2,
                  type: DshPdfEventType.DocumentUpdated,
                  payload: {
                    filePath: '/tmp/paper.pdf',
                    action: PdfEditAction.Rotate,
                    source: 'rpc',
                  },
                },
                {
                  seq: 3,
                  type: DshPdfEventType.DocumentUpdated,
                  payload: {
                    filePath: '/tmp/paper-edit.pdf',
                    action: PdfEditAction.Compress,
                    source: 'agent',
                  },
                },
              ],
            };
          }

          if (pollCount === 2) {
            expect(afterSeq).toBe(3);
            // Simulate plugin restart where latestSeq reset to 0.
            return { latestSeq: 0, events: [] };
          }

          if (pollCount === 3) {
            expect(afterSeq).toBe(0);
            return {
              latestSeq: 1,
              events: [
                {
                  seq: 1,
                  type: DshPdfEventType.Navigate,
                  payload: { page: 9, label: 'Appendix A' },
                },
              ],
            };
          }

          // Block until stopEventLoop() aborts the signal.
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return { latestSeq: 1, events: [] };
        }) as DshPdfRpcTransport['callPluginRpc'],
      }),
    });

    client.startEventLoop({
      onNavigate: (payload) => navigated.push(payload),
      onDocumentUpdated: (payload) => updated.push(payload),
    });

    await vi.waitFor(() => {
      expect(navigated).toHaveLength(2);
    });

    client.stopEventLoop();
    await client.waitForEventLoopStopped();

    expect(navigated).toEqual([
      {
        filePath: '/tmp/paper.pdf',
        page: 4,
        label: 'Table 1',
        source: PdfNavigateSource.Agent,
      },
      {
        page: 9,
        label: 'Appendix A',
        source: PdfNavigateSource.Agent,
      },
    ]);
    // RPC echo (seq=2) was suppressed; agent edit (seq=3) was forwarded.
    expect(updated).toEqual([
      {
        filePath: '/tmp/paper-edit.pdf',
        action: PdfEditAction.Compress,
      },
    ]);
  });
});

describe('LobsterAI PDF tool approval policy', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('enforces permission presets on pdf_edit', () => {
    const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-pdf-approval-')));
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-pdf-approval-out-')));
    tempDirs.push(workdir, outsideDir);

    const insidePdf = path.join(workdir, 'paper.pdf');
    const outsidePdf = path.join(outsideDir, 'secret.pdf');
    fs.writeFileSync(insidePdf, '%PDF-1.7\n');
    fs.writeFileSync(outsidePdf, '%PDF-1.7\n');

    expect(evaluateDshToolApproval({
      toolName: DSH_PDF_TOOL.Edit,
      args: { path: insidePdf, action: PdfEditAction.Compress },
      agentId: 'main',
      effectiveWorkdir: workdir,
      permissionPreset: DshPermissionPreset.ReadOnly,
    }).kind).toBe('deny');

    expect(evaluateDshToolApproval({
      toolName: DSH_PDF_TOOL.Edit,
      args: { path: insidePdf, action: PdfEditAction.Compress },
      agentId: 'main',
      effectiveWorkdir: workdir,
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
    }).kind).toBe('allow');

    expect(evaluateDshToolApproval({
      toolName: DSH_PDF_TOOL.Edit,
      args: { path: outsidePdf, action: PdfEditAction.DeletePages },
      agentId: 'main',
      effectiveWorkdir: workdir,
      permissionPreset: DshPermissionPreset.WorkspaceWrite,
    }).kind).toBe('ask');

    expect(evaluateDshToolApproval({
      toolName: DSH_PDF_TOOL.Edit,
      args: { path: outsidePdf, action: PdfEditAction.Rotate },
      agentId: 'main',
      effectiveWorkdir: workdir,
      permissionPreset: DshPermissionPreset.FullAccess,
    }).kind).toBe('allow');
  });
});
