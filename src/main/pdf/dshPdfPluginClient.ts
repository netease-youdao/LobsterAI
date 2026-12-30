// Thin main-process bridge client talking to the standalone `dsh-darkline-pdf`
// DSH plugin over its owner-authenticated HTTP RPC route (`/api/dsh-pdf/rpc`).
//
// Zero Electron imports — directly unit-testable under Node Vitest.

import { DSH_PDF_RPC_ROUTE } from '../../shared/dshEngine/hostConstants';
import {
  type PdfEditAction,
  PdfEngineSource,
  PdfNavigateSource,
} from '../../shared/pdf/constants';
import type {
  PdfAnnotationDocument,
  PdfAnnotationItem,
  PdfDocumentInfo,
  PdfDocumentUpdatedPayload,
  PdfEditRequest,
  PdfEditResult,
  PdfEngineStatus,
  PdfExportRequest,
  PdfExportResult,
  PdfNavigatePayload,
  PdfOcrRequest,
  PdfOcrResult,
  PdfOutlineResult,
  PdfReadTextRequest,
  PdfReadTextResult,
  PdfRenderRegionRequest,
  PdfRenderRegionResult,
  PdfSearchRequest,
  PdfSearchResult,
  PdfTextRunsResult,
  PdfUndoResult,
} from '../../shared/pdf/types';

export const DshPdfRpcAction = {
  Health: 'health',
  EngineStatus: 'engineStatus',
  InstallEngine: 'installEngine',
  Inspect: 'inspect',
  Outline: 'outline',
  ReadText: 'readText',
  Search: 'search',
  Ocr: 'ocr',
  Export: 'export',
  RenderRegion: 'renderRegion',
  Edit: 'edit',
  ListTextRuns: 'listTextRuns',
  UndoEdit: 'undoEdit',
  ListAnnotations: 'listAnnotations',
  SaveAnnotations: 'saveAnnotations',
  ExportNotesMarkdown: 'exportNotesMarkdown',
  PollEvents: 'pollEvents',
} as const;
export type DshPdfRpcAction = typeof DshPdfRpcAction[keyof typeof DshPdfRpcAction];

export const DshPdfEventType = {
  Navigate: 'navigate',
  DocumentUpdated: 'documentUpdated',
} as const;
export type DshPdfEventType = typeof DshPdfEventType[keyof typeof DshPdfEventType];

export interface DshPdfRpcTransport {
  isReady(): boolean;
  callPluginRpc<TResult = Record<string, unknown>>(
    routePath: string,
    action: string,
    payload?: unknown,
    signal?: AbortSignal,
  ): Promise<TResult>;
}

export interface DshPdfPluginEvent {
  seq: number;
  type: string;
  payload?: Record<string, unknown>;
  timestamp?: number;
}

export interface DshPdfPollEventsResponse {
  latestSeq: number;
  events: DshPdfPluginEvent[];
}

export interface DshPdfEventListeners {
  onNavigate?: (payload: PdfNavigatePayload) => void;
  onDocumentUpdated?: (payload: PdfDocumentUpdatedPayload) => void;
}

export interface DshPdfPluginClientOptions {
  getTransport: () => DshPdfRpcTransport | null;
  pollTimeoutMs?: number;
  idleBackoffMs?: number;
  disabledBackoffMs?: number;
  errorBackoffMs?: number;
}

const SUPPORTED_PLATFORM_ARCH = new Set([
  'darwin-arm64',
  'darwin-x64',
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
]);

function isPlatformSupported(): boolean {
  return SUPPORTED_PLATFORM_ARCH.has(`${process.platform}-${process.arch}`);
}

function isPluginNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'http/404') return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && /\bHTTP 404\b/i.test(message);
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class DshPdfPluginClient {
  private readonly getTransport: () => DshPdfRpcTransport | null;
  private readonly pollTimeoutMs: number;
  private readonly idleBackoffMs: number;
  private readonly disabledBackoffMs: number;
  private readonly errorBackoffMs: number;
  private eventLoopController: AbortController | null = null;
  private eventLoopPromise: Promise<void> | null = null;

  constructor(options: DshPdfPluginClientOptions) {
    this.getTransport = options.getTransport;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 20_000;
    this.idleBackoffMs = options.idleBackoffMs ?? 1_000;
    this.disabledBackoffMs = options.disabledBackoffMs ?? 5_000;
    this.errorBackoffMs = options.errorBackoffMs ?? 2_000;
  }

  private async call<TResult>(
    action: DshPdfRpcAction,
    payload?: unknown,
    signal?: AbortSignal,
  ): Promise<TResult> {
    const transport = this.getTransport();
    if (!transport || !transport.isReady()) {
      throw new Error('DeepSeek Harness host is not ready yet; please wait a moment and retry.');
    }
    try {
      return await transport.callPluginRpc<TResult>(DSH_PDF_RPC_ROUTE, action, payload, signal);
    } catch (error) {
      if (isPluginNotFoundError(error)) {
        throw new Error('The dsh-darkline-pdf plugin is disabled or not installed. Enable it in Settings → Plugins.');
      }
      throw error;
    }
  }

  async getStatus(): Promise<PdfEngineStatus> {
    const transport = this.getTransport();
    if (!transport || !transport.isReady()) {
      return {
        available: false,
        pluginActive: false,
        platformSupported: isPlatformSupported(),
        source: PdfEngineSource.Missing,
        error: 'DeepSeek Harness host is starting.',
      };
    }
    try {
      const status = await transport.callPluginRpc<PdfEngineStatus>(
        DSH_PDF_RPC_ROUTE,
        DshPdfRpcAction.EngineStatus,
      );
      return {
        ...status,
        pluginActive: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        available: false,
        pluginActive: false,
        platformSupported: isPlatformSupported(),
        source: PdfEngineSource.Missing,
        error: isPluginNotFoundError(error)
          ? 'dsh-darkline-pdf plugin is disabled or uninstalled.'
          : message,
      };
    }
  }

  async installEngine(): Promise<PdfEngineStatus> {
    const status = await this.call<PdfEngineStatus>(DshPdfRpcAction.InstallEngine);
    return {
      ...status,
      pluginActive: true,
    };
  }

  async inspect(filePath: string): Promise<PdfDocumentInfo> {
    return this.call<PdfDocumentInfo>(DshPdfRpcAction.Inspect, { filePath });
  }

  async outline(filePath: string, generateIfEmpty = true): Promise<PdfOutlineResult> {
    return this.call<PdfOutlineResult>(DshPdfRpcAction.Outline, { filePath, generateIfEmpty });
  }

  async readText(request: PdfReadTextRequest): Promise<PdfReadTextResult> {
    return this.call<PdfReadTextResult>(DshPdfRpcAction.ReadText, request);
  }

  async search(request: PdfSearchRequest): Promise<PdfSearchResult> {
    return this.call<PdfSearchResult>(DshPdfRpcAction.Search, request);
  }

  async ocr(request: PdfOcrRequest): Promise<PdfOcrResult> {
    return this.call<PdfOcrResult>(DshPdfRpcAction.Ocr, request);
  }

  async exportDocument(request: PdfExportRequest): Promise<PdfExportResult> {
    return this.call<PdfExportResult>(DshPdfRpcAction.Export, request);
  }

  async renderRegion(request: PdfRenderRegionRequest): Promise<PdfRenderRegionResult> {
    return this.call<PdfRenderRegionResult>(DshPdfRpcAction.RenderRegion, request);
  }

  async edit(request: PdfEditRequest): Promise<PdfEditResult> {
    return this.call<PdfEditResult>(DshPdfRpcAction.Edit, request);
  }

  async getTextRuns(filePath: string, page: number): Promise<PdfTextRunsResult> {
    return this.call<PdfTextRunsResult>(DshPdfRpcAction.ListTextRuns, { filePath, page });
  }

  async undoEdit(filePath: string): Promise<PdfUndoResult> {
    return this.call<PdfUndoResult>(DshPdfRpcAction.UndoEdit, { filePath });
  }

  async listAnnotations(filePath: string): Promise<PdfAnnotationDocument> {
    return this.call<PdfAnnotationDocument>(DshPdfRpcAction.ListAnnotations, { filePath });
  }

  async saveAnnotations(
    filePath: string,
    annotations: PdfAnnotationItem[],
  ): Promise<PdfAnnotationDocument> {
    return this.call<PdfAnnotationDocument>(DshPdfRpcAction.SaveAnnotations, {
      filePath,
      annotations,
    });
  }

  async exportNotesMarkdown(filePath: string, markdown: string): Promise<{ outputPath: string }> {
    return this.call<{ outputPath: string }>(DshPdfRpcAction.ExportNotesMarkdown, {
      filePath,
      markdown,
    });
  }

  /**
   * Starts a lightweight long-poll subscription against the standalone
   * `dsh-darkline-pdf` plugin so agent `pdf_show` and `pdf_edit` tool calls
   * drive LobsterAI's native right-hand PDF Reader panel in real time.
   */
  startEventLoop(listeners: DshPdfEventListeners): void {
    this.stopEventLoop();
    const controller = new AbortController();
    this.eventLoopController = controller;
    this.eventLoopPromise = this.runEventLoop(listeners, controller.signal);
  }

  stopEventLoop(): void {
    if (this.eventLoopController) {
      this.eventLoopController.abort();
      this.eventLoopController = null;
    }
    this.eventLoopPromise = null;
  }

  /** Exposed for tests awaiting clean loop teardown after `stopEventLoop()`. */
  async waitForEventLoopStopped(): Promise<void> {
    await this.eventLoopPromise?.catch((): void => undefined);
  }

  private async runEventLoop(
    listeners: DshPdfEventListeners,
    signal: AbortSignal,
  ): Promise<void> {
    let afterSeq = 0;

    while (!signal.aborted) {
      const transport = this.getTransport();
      if (!transport || !transport.isReady()) {
        afterSeq = 0;
        await sleepAbortable(this.idleBackoffMs, signal);
        continue;
      }

      try {
        const res = await transport.callPluginRpc<DshPdfPollEventsResponse>(
          DSH_PDF_RPC_ROUTE,
          DshPdfRpcAction.PollEvents,
          { afterSeq, timeoutMs: this.pollTimeoutMs },
          signal,
        );
        if (signal.aborted) break;

        const latestSeq = typeof res?.latestSeq === 'number' && Number.isInteger(res.latestSeq)
          ? res.latestSeq
          : afterSeq;
        if (latestSeq < afterSeq) {
          // Plugin restarted and its sequence counter reset to 0.
          afterSeq = 0;
          continue;
        }

        const events = Array.isArray(res?.events) ? res.events : [];
        for (const event of events) {
          if (typeof event?.seq === 'number' && event.seq > afterSeq) {
            afterSeq = event.seq;
          }
          this.dispatchEvent(event, listeners);
        }
        if (latestSeq > afterSeq) {
          afterSeq = latestSeq;
        }
      } catch (error) {
        if (signal.aborted) break;
        afterSeq = 0;
        const backoff = isPluginNotFoundError(error)
          ? this.disabledBackoffMs
          : this.errorBackoffMs;
        await sleepAbortable(backoff, signal);
      }
    }
  }

  private dispatchEvent(event: DshPdfPluginEvent, listeners: DshPdfEventListeners): void {
    if (!event || typeof event !== 'object' || !event.payload || typeof event.payload !== 'object') {
      return;
    }
    const payload = event.payload;
    if (event.type === DshPdfEventType.Navigate) {
      const page = Number(payload.page);
      if (!Number.isInteger(page) || page < 1) return;
      listeners.onNavigate?.({
        ...(typeof payload.filePath === 'string' ? { filePath: payload.filePath } : {}),
        page,
        ...(Array.isArray(payload.rects) ? { rects: payload.rects as PdfNavigatePayload['rects'] } : {}),
        ...(typeof payload.label === 'string' ? { label: payload.label } : {}),
        ...(typeof payload.quote === 'string' ? { quote: payload.quote } : {}),
        source: (typeof payload.source === 'string'
          ? payload.source
          : PdfNavigateSource.Agent) as PdfNavigateSource,
      });
      return;
    }

    if (event.type === DshPdfEventType.DocumentUpdated) {
      // RPC-initiated edits from LobsterAI's native toolbar already trigger
      // immediate IPC notification in `handlers.ts`.
      if (payload.source === 'rpc') return;
      if (typeof payload.filePath !== 'string' || typeof payload.action !== 'string') return;
      listeners.onDocumentUpdated?.({
        filePath: payload.filePath,
        action: payload.action as PdfEditAction,
      });
    }
  }
}
