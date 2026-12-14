export const XLoginAction = {
  Open: 'open',
  Continue: 'continue',
  Cancel: 'cancel',
} as const;

export const XLoginPhase = {
  Available: 'available',
  Requested: 'requested',
  Waiting: 'waiting',
  Connecting: 'connecting',
  Connected: 'connected',
  ChromeMissing: 'chrome-missing',
  Failed: 'failed',
} as const;

export interface XLoginState {
  pageId: number;
  phase: typeof XLoginPhase[keyof typeof XLoginPhase];
}

export interface XLoginRequest {
  pageId: number;
  action: typeof XLoginAction[keyof typeof XLoginAction];
}

export const XInput = {
  Click: 'click',
  Scroll: 'scroll',
  Text: 'text',
  Key: 'key',
  Viewport: 'viewport',
} as const;

export type XPageInput = { pageId: number } & (
  | { kind: typeof XInput.Click; x: number; y: number }
  | { kind: typeof XInput.Scroll; dx: number; dy: number }
  | { kind: typeof XInput.Text; text: string }
  | { kind: typeof XInput.Key; key: string }
  | { kind: typeof XInput.Viewport; width: number; height: number }
);

export interface XPageFrame {
  pageId: number;
  jpeg: string;
}
