import { randomUUID } from 'node:crypto';

import type { IpcMainEvent, WebContents } from 'electron';

import { type OfficeAgentRequest, type OfficeAgentResponse, OfficeAgentSignal, type OfficeAgentToolResult } from '../../../shared/office/core/officeFile';

const failure = (text: string): OfficeAgentToolResult => ({ content: [{ type: 'text', text }], isError: true });

function isToolResult(value: unknown): value is OfficeAgentToolResult {
  const result = value as OfficeAgentToolResult | null;
  return !!result && Array.isArray(result.content)
    && result.content.every(block => block && block.type === 'text' && typeof block.text === 'string');
}

interface PendingCall {
  dispatchRead?: () => void;
  receiptTimer?: ReturnType<typeof setTimeout>;
  resolve: (result: OfficeAgentToolResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface OfficeAgentBridgeOptions {
  getContents: () => WebContents | null;
  getExtraContents?: () => readonly WebContents[];
  resolveTarget?: (args: Record<string, unknown>) => WebContents | null;
  tools: readonly string[];
  acknowledgedReadTool?: string;
  requestChannel: string;
  timeoutMs: number;
  /** Product name used in messages the agent reads, e.g. `Excel`. */
  editorName: string;
  logTag: string;
}

/**
 * Forwards agent tool calls to the renderer that owns this format's live editors.
 * Only its top frame may answer, and every call ends within the timeout.
 */
export class OfficeAgentBridge {
  private readonly pending = new Map<string, PendingCall>();
  private readonly readyFrames = new WeakSet<WebContents['mainFrame']>();
  private readonly tools: Set<string>;

  constructor(private readonly options: OfficeAgentBridgeOptions) {
    this.tools = new Set(options.tools);
  }

  private isAllowedSender(event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>): WebContents | null {
    const primary = this.options.getContents();
    if (primary && !primary.isDestroyed() && event.sender === primary && event.senderFrame === primary.mainFrame) {
      return primary;
    }
    for (const extra of this.options.getExtraContents?.() ?? []) {
      if (extra && !extra.isDestroyed() && event.sender === extra && event.senderFrame === extra.mainFrame) {
        return extra;
      }
    }
    return null;
  }

  /** Accept a reply from a trusted renderer; anything else is ignored. */
  handleResponse = (event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>, response: unknown): void => {
    const owner = this.isAllowedSender(event);
    if (!owner) return;
    const signal = (response as { signal?: unknown } | null)?.signal;
    if (signal === OfficeAgentSignal.Ready) {
      this.readyFrames.add(owner.mainFrame);
      for (const call of this.pending.values()) call.dispatchRead?.();
      return;
    }
    const { requestId, result } = (response ?? {}) as Partial<OfficeAgentResponse>;
    const call = typeof requestId === 'string' ? this.pending.get(requestId) : undefined;
    if (!call) return;
    clearTimeout(call.receiptTimer);
    if (signal === OfficeAgentSignal.Received) {
      call.dispatchRead = undefined;
      return;
    }
    clearTimeout(call.timer);
    this.pending.delete(requestId!);
    call.resolve(isToolResult(result) ? result : failure(`The ${this.options.editorName} editor returned an invalid result.`));
  };

  call(tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult> {
    const { editorName } = this.options;
    if (!this.tools.has(tool)) return Promise.resolve(failure(`Unknown ${editorName} tool "${tool}".`));
    const contents = this.options.resolveTarget?.(args) ?? this.options.getContents();
    if (!contents || contents.isDestroyed()) {
      return Promise.resolve(failure(`LobsterAI's main window is not open, so the ${editorName} editor is unavailable.`));
    }
    const requestId = randomUUID();
    return new Promise(resolve => {
      const request: OfficeAgentRequest = { requestId, tool, args };
      const timer = setTimeout(() => {
        clearTimeout(this.pending.get(requestId)?.receiptTimer);
        this.pending.delete(requestId);
        console.warn(`${this.options.logTag} Tool ${tool} timed out after ${this.options.timeoutMs}ms`);
        resolve(failure(`The ${editorName} editor did not answer in time. The file may be large or still opening; try again.`));
      }, this.options.timeoutMs);
      const call: PendingCall = { resolve, timer };
      this.pending.set(requestId, call);
      if (tool !== this.options.acknowledgedReadTool) {
        contents.send(this.options.requestChannel, request);
        return;
      }
      const send = () => {
        if (!contents.isDestroyed()) contents.send(this.options.requestChannel, request);
      };
      let receiptOverdue = false;
      call.dispatchRead = () => {
        if (!receiptOverdue || contents.isDestroyed() || !this.readyFrames.has(contents.mainFrame)) return;
        call.dispatchRead = undefined;
        console.warn(`${this.options.logTag} No receipt for ${tool}; redelivering read once`);
        send();
      };
      call.receiptTimer = setTimeout(() => {
        receiptOverdue = true;
        call.dispatchRead?.();
      }, 1000);
      send();
    });
  }

  /** Fail outstanding calls, e.g. when the renderer reloads. */
  cancelAll(reason: string): void {
    for (const [requestId, call] of this.pending) {
      clearTimeout(call.receiptTimer);
      clearTimeout(call.timer);
      call.resolve(failure(reason));
      this.pending.delete(requestId);
    }
  }
}
