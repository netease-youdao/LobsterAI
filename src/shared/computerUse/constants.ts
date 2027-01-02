export const CuaPreviewIssue = {
  Missing: 'missing',
  Invalid: 'invalid',
  Disabled: 'disabled',
} as const;
export type CuaPreviewIssue = typeof CuaPreviewIssue[keyof typeof CuaPreviewIssue];

export interface BuiltinComputerUse {
  enabled: boolean;
  writable: boolean;
  previewIssue?: CuaPreviewIssue;
}

// Only the signed product window can receive desktop frames. Auxiliary windows
// reuse preload.js but never receive this switch or the texture consumer.
export const NATIVE_CHAT_ARGUMENT = '--lobsterai-native-chat';
export const NativeCastIpc = {
  State: 'cua:state',
  Viewport: 'cua:viewport',
  Retry: 'cua:retry',
} as const;

export const CastStatus = { Starting: 'starting', Streaming: 'streaming', Failed: 'failed' } as const;
export type CastStatus = typeof CastStatus[keyof typeof CastStatus];

export interface CastWindow {
  id: string;
  active: boolean;
  status: CastStatus;
  window?: { appName: string; title: string; width: number; height: number };
  media?: { rx: string };
  overlays?: { key: string; data: Record<string, string | number | boolean> }[];
  failure?: { code: string };
}

export interface CastViewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
  visible: boolean;
}

export interface CastFrame {
  frame: VideoFrame;
  metadata: unknown;
  release: () => void;
}

export interface NativeCastApi {
  onState: (listener: (key: string, windows: CastWindow[]) => void) => () => void;
  onFrame: (listener: (lease: CastFrame) => void) => () => void;
  viewport: (key: string, rx: string, viewport: CastViewport) => Promise<number | null>;
  retry: (key: string, id: string) => Promise<boolean>;
}

export const CUA_PANEL_ID = 'lobster-cua';
export const OPEN_CUA_SETTINGS = 'lobsterai:openCuaSettings';

// Reserved during upgrades, including on platforms without an official provider.
export const LEGACY_COMPUTER_USE_ID = 'computer-use';
