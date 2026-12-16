export const TerminalIpc = {
  List: 'terminal:list',
  Shells: 'terminal:shells',
  Create: 'terminal:create',
  Rename: 'terminal:rename',
  Close: 'terminal:close',
  Attach: 'terminal:attach',
  Detach: 'terminal:detach',
  Input: 'terminal:input',
  Rendered: 'terminal:rendered',
  Frame: 'terminal:frame',
} as const;

export const TerminalState = {
  Running: 'running',
  Exited: 'exited',
  Failed: 'failed',
} as const;
export type TerminalState = typeof TerminalState[keyof typeof TerminalState];

export const TerminalFrameType = {
  Snapshot: 'snapshot',
  Output: 'output',
  State: 'state',
  Ack: 'ack',
  Disconnected: 'disconnected',
} as const;

export const TerminalInputType = { Write: 'write', Resize: 'resize' } as const;
export type TerminalInput =
  | { type: typeof TerminalInputType.Write; data: string }
  | { type: typeof TerminalInputType.Resize; cols: number; rows: number };

export const TerminalError = {
  Unavailable: 'terminal/unavailable',
  Limit: 'terminal/limit-reached',
  Failed: 'terminal/failed',
} as const;
export type TerminalError = typeof TerminalError[keyof typeof TerminalError];

export interface TerminalTab {
  id: string;
  title: string;
  state: TerminalState;
  exitCode: number | null;
}

export interface TerminalShell {
  name: string;
  path: string;
}

export type TerminalFrame =
  | { type: typeof TerminalFrameType.Snapshot; sequence: number; screen: string; info: TerminalTab; writable: boolean; cols: number; rows: number }
  | { type: typeof TerminalFrameType.Output; sequence: number; data: string }
  | { type: typeof TerminalFrameType.State; info: TerminalTab; writable: boolean }
  | { type: typeof TerminalFrameType.Disconnected; error: TerminalError };

export type TerminalResult<T> = { ok: true; value: T } | { ok: false; error: TerminalError };

export interface TerminalBridge {
  list(sessionId: string): Promise<TerminalResult<TerminalTab[]>>;
  shells(sessionId: string): Promise<TerminalResult<TerminalShell[]>>;
  create(sessionId: string, shellPath?: string, preferred?: boolean): Promise<TerminalResult<TerminalTab>>;
  rename(sessionId: string, id: string, title: string): Promise<TerminalResult<boolean>>;
  close(sessionId: string, id: string): Promise<TerminalResult<boolean>>;
  attach(sessionId: string, id: string, viewId: string): void;
  detach(viewId: string): void;
  input(viewId: string, input: TerminalInput): void;
  rendered(viewId: string, sequence: number): void;
  onFrame(callback: (viewId: string, frame: TerminalFrame) => void): () => void;
}
