import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  TerminalError, type TerminalFrame, TerminalFrameType as Frame, type TerminalInput, TerminalInputType as Input,
  type TerminalShell, TerminalState, type TerminalTab,
} from '../../../shared/terminal/constants';
import { DshRemoteError, type DshTypertClient } from './dshTypertClient';

export const TerminalRpc = {
  Shells: 'terminal/shells',
  Create: 'terminal/create',
  Retain: 'terminal/retain',
  Attach: 'terminal/attach',
  Close: 'terminal/close',
  Rename: 'terminal/rename',
} as const;

export const TerminalGatewayError = {
  Internal: 'gateway/internal',
  Closed: 'gateway/closed',
  SessionNotFound: 'session/not-found',
} as const;

type Client = Pick<DshTypertClient, 'call' | 'openStream' | 'isConnected' | 'waitUntilConnected'>;
export interface TerminalOwner {
  client: Client;
  agentId: string;
  sessionId: string;
  current: () => boolean;
}

interface HostInfo extends TerminalTab {
  origin: string;
  cols: number;
  rows: number;
}
type HostFrame =
  | { type: typeof Frame.Snapshot; info: HostInfo; sequence: number; screen: string; writable: boolean;
    inputWindow?: { maxBytes: number; frameOverheadBytes: number } }
  | { type: typeof Frame.State; info: HostInfo; writable: boolean }
  | { type: typeof Frame.Output; sequence: number; data: string }
  | { type: typeof Frame.Ack; sequence: number; refusal?: string };

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_PENDING_FRAMES = 2048;
const USER_ORIGIN = 'user';
const CLOSE_RETRY_DELAYS_MS = [1_000, 2_000] as const;
const timeout = () => AbortSignal.timeout(15_000);

export function terminalError(reason: unknown): TerminalError {
  const code = (reason as { code?: string })?.code;
  if (code === TerminalError.Limit) return TerminalError.Limit;
  if (code === TerminalError.Unavailable || code === TerminalGatewayError.SessionNotFound
    || code === TerminalGatewayError.Closed) return TerminalError.Unavailable;
  return TerminalError.Failed;
}

function tab(info: HostInfo, id: string): TerminalTab {
  if (info.origin !== USER_ORIGIN || info.id !== id) throw new Error('Wrong terminal owner');
  return { id, title: info.title, state: info.state, exitCode: info.exitCode };
}

export async function discoverShells({ client, agentId }: Pick<TerminalOwner, 'client' | 'agentId'>): Promise<TerminalShell[]> {
  const shells = await client.call<TerminalShell[]>(TerminalRpc.Shells, { agentId }, timeout());
  return shells.map(({ name, path }) => ({ name, path }));
}

/** Only a user gesture may allocate. Neither restoring the screen nor reconnecting calls create. */
export async function startTerminal(owner: TerminalOwner, path?: string, preferred?: boolean): Promise<UserTerminal> {
  const { client, agentId, current } = owner;
  let shellPath: string | undefined;
  if (path !== undefined) {
    shellPath = (await discoverShells(owner)).find(shell => shell.path === path)?.path;
    if (!shellPath && !preferred) throw new Error('Shell unavailable');
  }
  if (!current()) throw new Error('Session changed');
  const id = randomUUID();
  try {
    const info = await client.call<HostInfo>(TerminalRpc.Create, {
      agentId, request: { id, cols: 80, rows: 24, shellPath },
    }, timeout());
    if (!current()) throw new Error('Session changed');
    return new UserTerminal(owner, tab(info, id));
  } catch (error) {
    // The host may have committed the allocation before its response was lost.
    if (terminalError(error) === TerminalError.Failed) {
      void client.call(TerminalRpc.Close, { agentId, id }, timeout()).catch((): void => undefined);
    }
    throw error;
  }
}

/** A tab hold outlives React mounts and individual mux attachments. */
export class UserTerminal {
  private readonly hold = new AbortController();
  view?: TerminalView;

  constructor(readonly owner: TerminalOwner, public info: TerminalTab) {
    void this.retain();
  }

  private async retain(): Promise<void> {
    const { client, agentId: sessionId, current } = this.owner;
    const { signal } = this.hold;
    while (!signal.aborted && current()) {
      try {
        await client.waitUntilConnected();
        if (signal.aborted || !current()) return;
        for await (const _frame of client.openStream(TerminalRpc.Retain, { sessionId, id: this.info.id }, signal)) {
          if (signal.aborted) return;
        }
        return;
      } catch {
        if (client.isConnected() || signal.aborted) return;
        // Only reconnect to this same live Host. Its close rejects this wait.
        try { await client.waitUntilConnected(); } catch { return; }
      }
    }
  }

  async rename(title: string): Promise<void> {
    const { client, agentId } = this.owner;
    if (typeof title !== 'string' || !title.trim() || title.length > 120) throw new Error('Invalid title');
    await client.call(TerminalRpc.Rename, { agentId, id: this.info.id, title: title.trim() }, timeout());
    this.info.title = title.trim();
  }

  async close(): Promise<void> {
    const { client, agentId, current } = this.owner;
    const signal = timeout();
    const target = { agentId, id: this.info.id };
    for (let attempt = 0; ; attempt++) {
      try {
        await client.call(TerminalRpc.Close, target, signal);
        break;
      } catch (error) {
        if (terminalError(error) === TerminalError.Unavailable) break;
        // A shell starting its profile can spawn children during DSH's first
        // cleanup pass. Close is idempotent and the same id can no longer attach.
        if (attempt >= CLOSE_RETRY_DELAYS_MS.length || !(error instanceof DshRemoteError)
          || error.code !== TerminalGatewayError.Internal || !current() || !client.isConnected()) throw error;
        await delay(CLOSE_RETRY_DELAYS_MS[attempt], undefined, { signal });
        if (!current() || !client.isConnected()) throw error;
      }
    }
    this.dispose();
  }

  dispose(): void {
    this.view?.dispose();
    this.hold.abort();
  }
}

/** Per-attachment input/ack sequence and renderer backpressure. No terminal bytes are logged or stored. */
export class TerminalView {
  private readonly lifetime = new AbortController();
  private send?: (value: unknown) => void;
  private writable = false;
  private outputSequence = -1;
  private readonly output = new Map<number, number>();
  private outputBytes = 0;
  private inputSequence = 0;
  private acknowledged = 0;
  private inputLimit = MAX_INPUT_BYTES;
  private frameOverhead = 0;
  private inputBytes = 0;
  private readonly pending: number[] = [];

  constructor(
    readonly viewId: string,
    private readonly terminal: UserTerminal,
    private readonly publish: (frame: TerminalFrame) => void,
  ) {}

  async run(): Promise<void> {
    const { owner: { client, agentId, current }, info: { id } } = this.terminal;
    const { signal } = this.lifetime;
    try {
      const frames = client.openStream<HostFrame>(TerminalRpc.Attach, { agentId, id }, signal, send => { this.send = send; });
      for await (const frame of frames) {
        if (signal.aborted || !current()) return;
        switch (frame.type) {
          case Frame.Snapshot:
            this.terminal.info = tab(frame.info, id);
            this.writable = frame.writable;
            this.outputSequence = frame.sequence;
            if (frame.inputWindow) {
              this.inputLimit = Math.min(MAX_INPUT_BYTES, frame.inputWindow.maxBytes);
              this.frameOverhead = frame.inputWindow.frameOverheadBytes;
            }
            this.publish({ type: Frame.Snapshot, sequence: frame.sequence, screen: frame.screen,
              writable: frame.writable, info: this.terminal.info, cols: frame.info.cols, rows: frame.info.rows });
            break;
          case Frame.State:
            this.terminal.info = tab(frame.info, id);
            this.writable = frame.writable;
            this.publish({ ...frame, info: this.terminal.info });
            break;
          case Frame.Output: {
            const bytes = Buffer.byteLength(frame.data);
            this.outputBytes += bytes;
            if (frame.sequence !== ++this.outputSequence || this.outputBytes > MAX_OUTPUT_BYTES
              || this.output.size >= MAX_PENDING_FRAMES) throw new Error('Terminal output overflow');
            this.output.set(frame.sequence, bytes);
            this.publish(frame);
            break;
          }
          case Frame.Ack: {
            const size = this.pending.shift();
            if (frame.sequence !== ++this.acknowledged || size === undefined) throw new Error('Unexpected input receipt');
            this.inputBytes -= size;
            if (frame.refusal && this.writable) {
              this.writable = false;
              this.publish({ type: Frame.State, info: this.terminal.info, writable: false });
            }
            break;
          }
        }
      }
      if (this.terminal.info.state === TerminalState.Running) this.disconnect();
    } catch (error) {
      this.disconnect(terminalError(error));
    } finally {
      this.dispose();
    }
  }

  rendered(sequence: number): void {
    const bytes = this.output.get(sequence);
    if (bytes !== undefined) {
      this.output.delete(sequence);
      this.outputBytes -= bytes;
    }
  }

  input(input: TerminalInput): void {
    if (!this.writable || !this.send || this.lifetime.signal.aborted || !this.terminal.owner.current()) return;
    const sequence = this.inputSequence + 1;
    let value;
    if (input?.type === Input.Write && typeof input.data === 'string' && input.data) {
      value = { type: Input.Write, sequence, data: input.data, typed: true };
    } else if (input?.type === Input.Resize && Number.isInteger(input.cols) && Number.isInteger(input.rows)
      && input.cols >= 2 && input.cols <= 500 && input.rows >= 1 && input.rows <= 200) {
      value = { type: Input.Resize, sequence, cols: input.cols, rows: input.rows };
    } else return;
    const bytes = Buffer.byteLength(JSON.stringify(value)) + this.frameOverhead;
    if (this.inputBytes + bytes > this.inputLimit) {
      this.disconnect();
      return;
    }
    this.inputBytes += bytes;
    this.pending.push(bytes);
    this.inputSequence = sequence;
    try { this.send(value); } catch { this.disconnect(); }
  }

  private disconnect(error: TerminalError = TerminalError.Failed): void {
    if (!this.lifetime.signal.aborted && this.terminal.owner.current()) {
      this.publish({ type: Frame.Disconnected, error });
    }
    this.dispose();
  }

  dispose(): void {
    this.lifetime.abort();
    if (this.terminal.view === this) this.terminal.view = undefined;
  }
}
