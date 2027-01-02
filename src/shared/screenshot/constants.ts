import type { CompanionPoint, CompanionRect, CompanionSize } from '../desktopCompanion/geometry';

export const ScreenshotChannel = {
  Start: 'screenshot:start',
  Frame: 'screenshot:frame',
  Ready: 'screenshot:ready',
  Sync: 'screenshot:sync',
  Submit: 'screenshot:submit',
  Cancel: 'screenshot:cancel',
} as const;

export const ScreenshotAction = { Attach: 'attach', Save: 'save' } as const;
export type ScreenshotAction = typeof ScreenshotAction[keyof typeof ScreenshotAction];
export const ScreenshotTool = {
  Rectangle: 'rectangle', Ellipse: 'ellipse', Arrow: 'arrow', Pen: 'pen', Mosaic: 'mosaic', Text: 'text',
} as const;
export type ScreenshotTool = typeof ScreenshotTool[keyof typeof ScreenshotTool];
export const ScreenshotError = {
  Capture: 'screenshotCaptureFailed', Write: 'screenshotWriteFailed', Size: 'screenshotTooLarge',
  Folder: 'workspaceFilesSelectDirectory',
} as const;
export type ScreenshotError = typeof ScreenshotError[keyof typeof ScreenshotError];

export type Point = CompanionPoint;
export type Rect = CompanionRect;
export interface ScreenshotDisplay extends CompanionSize {
  id: number;
  bounds: Rect;
}

export const ScreenshotColorSpace = { SRGB: 'srgb', DisplayP3: 'display-p3' } as const;
export type ScreenshotColorSpace = typeof ScreenshotColorSpace[keyof typeof ScreenshotColorSpace];

export interface ScreenshotFrame {
  display: ScreenshotDisplay;
  displays: ScreenshotDisplay[];
  colorSpace: ScreenshotColorSpace;
  pixels: Uint8Array;
}

export interface Mark {
  tool: ScreenshotTool;
  color: string;
  weight: number;
  points: Point[];
  scale: number;
  text?: string;
}

export interface ScreenshotState {
  selection: Rect | null;
  marks: Mark[];
  redo: Mark[];
  pending?: Mark;
  magnifier?: Point;
  owner: number;
  dragging: boolean;
  tool: ScreenshotTool | null;
  color: string;
  weight: number;
}

export interface ScreenshotResult { path?: string; error?: ScreenshotError }
export interface ScreenshotBridge {
  start(directory: string, hideWindow: boolean): Promise<ScreenshotResult>;
  frame(id?: number): Promise<ScreenshotFrame>;
  ready(): Promise<void>;
  cancel(failed?: boolean): Promise<void>;
  sync(patch: Partial<ScreenshotState>): void;
  onSync(listener: (patch: Partial<ScreenshotState>) => void): () => void;
  submit(png: Uint8Array, action: ScreenshotAction): Promise<ScreenshotError | null>;
}
