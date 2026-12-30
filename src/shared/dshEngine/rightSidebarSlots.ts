import { BlankDocumentKind } from '../artifactPreview/blankDocument';

export const UNIFIED_RIGHT_SIDEBAR_DISABLE_ENV = 'LOBSTERAI_UNIFIED_RIGHTBAR_DISABLE';
export const UNIFIED_RIGHTBAR_ARGUMENT = '--lobsterai-unified-rightbar';

export function isUnifiedRightSidebarEnabled(
  env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' ? process.env : {},
): boolean {
  return env[UNIFIED_RIGHT_SIDEBAR_DISABLE_ENV] !== '1';
}

export const RightSidebarSlotIpc = {
  // Main -> DSH preview view
  OpenSlot: 'dshHost:rightSidebar:openSlot',
  UpdateSlotMeta: 'dshHost:rightSidebar:updateSlotMeta',
  PushSnapshot: 'dshHost:rightSidebar:pushSnapshot',
  ForceCloseTab: 'dshHost:rightSidebar:forceCloseTab',
  Toggle: 'dshHost:rightSidebar:toggle',
  GuideQueryResult: 'dshHost:rightSidebar:guideQueryResult',
  // DSH preview view -> Main
  ClientReady: 'dshHost:rightSidebar:clientReady',
  ReportLayout: 'dshHost:rightSidebar:reportLayout',
  ReportSlotBounds: 'dshHost:rightSidebar:reportSlotBounds',
  SlotLifecycle: 'dshHost:rightSidebar:slotLifecycle',
  RequestCloseConfirm: 'dshHost:rightSidebar:requestCloseConfirm',
  GuideQuery: 'dshHost:rightSidebar:guideQuery',
  GuideInvoke: 'dshHost:rightSidebar:guideInvoke',
  // Main <-> Main Window renderer
  LayoutChanged: 'dshHost:rightSidebar:layoutChanged',
  FallbackAction: 'dshHost:rightSidebar:fallbackAction',
  OpenWordDocument: 'dshHost:rightSidebar:openWordDocument',
  OpenFile: 'dshHost:rightSidebar:openFile',
  OpenFiles: 'dshHost:rightSidebar:openFiles',
  OpenAgentBrowser: 'dshHost:rightSidebar:openAgentBrowser',
  ToggleFromRenderer: 'dshHost:rightSidebar:toggleFromRenderer',
  AgentBrowserCommand: 'dshHost:rightSidebar:agentBrowserCommand',
} as const;
export type RightSidebarSlotIpc = typeof RightSidebarSlotIpc[keyof typeof RightSidebarSlotIpc];

export const TrustedRightSidebarKind = {
  Guide: 'lobster-guide',
  Word: 'lobster-word',
  Office: 'lobster-office',
  AgentBrowser: 'lobster-agent-browser',
  Artifact: 'lobster-artifact',
  Browser: 'lobster-browser',
  Files: 'lobster-files',
  SideChat: 'lobster-sidechat',
  Subagents: 'lobster-subagents',
  Attachment: 'lobster-attachment',
  Terminal: 'lobster-terminal',
} as const;
export type TrustedRightSidebarKind = typeof TrustedRightSidebarKind[keyof typeof TrustedRightSidebarKind];

export const RightSidebarSlotLifecycleEvent = {
  Mounted: 'mounted',
  Unmounted: 'unmounted',
  Closed: 'closed',
  Refresh: 'refresh',
  Retry: 'retry',
} as const;
export type RightSidebarSlotLifecycleEvent =
  typeof RightSidebarSlotLifecycleEvent[keyof typeof RightSidebarSlotLifecycleEvent];

export const RightSidebarGuideAction = {
  OpenGuide: 'openGuide',
  ToggleInput: 'toggleInput',
  CreateBlankDocument: 'createBlankDocument',
  OpenFiles: 'openFiles',
  OpenBrowser: 'openBrowser',
  OpenAgentBrowser: 'openAgentBrowser',
  OpenSideChat: 'openSideChat',
  OpenLocalFile: 'openLocalFile',
  OpenUrl: 'openUrl',
  OpenItem: 'openItem',
  RevealWorkspace: 'revealWorkspace',
} as const;
export type RightSidebarGuideAction = typeof RightSidebarGuideAction[keyof typeof RightSidebarGuideAction];

export const RightSidebarGuideIconKind = {
  Word: 'word',
  Sheet: 'sheet',
  Slides: 'slides',
  Markdown: 'markdown',
  Pdf: 'pdf',
  Html: 'html',
  Image: 'image',
  Video: 'video',
  Code: 'code',
  File: 'file',
  Browser: 'browser',
  Url: 'url',
  Search: 'search',
} as const;
export type RightSidebarGuideIconKind = typeof RightSidebarGuideIconKind[keyof typeof RightSidebarGuideIconKind];

export interface RightSidebarRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RightSidebarLayoutState {
  readonly expanded: boolean;
  readonly fullscreen: boolean;
  readonly rightbarWidth: number;
  /** One-shot drag completion, never inferred from layout animations. */
  readonly userResized?: boolean;
}

export const EMPTY_RIGHT_SIDEBAR_LAYOUT: RightSidebarLayoutState = {
  expanded: false,
  fullscreen: false,
  rightbarWidth: 0,
};

export interface RightSidebarOpenSlotPayload {
  readonly sessionId: string;
  readonly slotToken: string;
  readonly kind: TrustedRightSidebarKind;
  readonly title: string;
  readonly iconKind?: RightSidebarGuideIconKind;
  readonly replaceTabId?: string;
  readonly guideTabId?: string;
  readonly preferredWidth?: number;
  readonly activate?: boolean;
}

export interface RightSidebarSlotMetaPayload {
  readonly slotToken: string;
  readonly title?: string;
  readonly dirty?: boolean;
  readonly failed?: boolean;
  readonly expired?: boolean;
  readonly subtitle?: string;
  readonly browserUrl?: string;
  readonly browserLoading?: boolean;
  readonly browserCanGoBack?: boolean;
  readonly browserCanGoForward?: boolean;
}

export interface RightSidebarSnapshotPayload {
  readonly slotToken: string;
  readonly dataUrl: string | null;
}

export interface RightSidebarForceClosePayload {
  readonly sessionId: string;
  readonly tabId: string;
  readonly slotToken: string;
}

export interface RightSidebarSlotBoundsReport {
  readonly sessionId: string;
  readonly slotToken: string;
  readonly tabId: string;
  readonly occurrenceId: string;
  readonly bounds: RightSidebarRect | null;
  readonly visible: boolean;
  readonly isFloating: boolean;
}

export interface RightSidebarSlotLifecycleReport {
  readonly sessionId: string;
  readonly slotToken: string;
  readonly tabId: string;
  readonly occurrenceId: string;
  readonly event: RightSidebarSlotLifecycleEvent;
}

export interface RightSidebarCloseConfirmRequest {
  readonly sessionId: string;
  readonly slotToken: string;
  readonly tabId: string;
}

export interface RightSidebarGuideQueryRequest {
  readonly requestId: string;
  readonly sessionId: string;
  readonly query: string;
}

export interface RightSidebarGuideResultItem {
  readonly itemToken: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly iconKind: RightSidebarGuideIconKind;
  readonly isSearch?: boolean;
}

export interface RightSidebarGuideQueryResponse {
  readonly requestId: string;
  readonly sessionId: string;
  readonly items: readonly RightSidebarGuideResultItem[];
  readonly isGitRepository?: boolean;
  readonly hasWorkingDirectory?: boolean;
}

export interface RightSidebarGuideInvokeRequest {
  readonly sessionId: string;
  readonly tabId?: string;
  readonly action: RightSidebarGuideAction;
  readonly blankKind?: BlankDocumentKind;
  readonly itemToken?: string;
  readonly url?: string;
}

export interface RightSidebarFallbackActionEvent {
  readonly coworkSessionId: string;
  readonly action: RightSidebarGuideAction;
  readonly blankKind?: BlankDocumentKind;
  readonly filePath?: string;
  readonly url?: string;
}

export const RightSidebarAgentBrowserCommand = {
  Back: 'back',
  Forward: 'forward',
  Reload: 'reload',
  Navigate: 'navigate',
} as const;
export type RightSidebarAgentBrowserCommand =
  typeof RightSidebarAgentBrowserCommand[keyof typeof RightSidebarAgentBrowserCommand];

export interface RightSidebarAgentBrowserCommandRequest {
  readonly sessionId: string;
  readonly slotToken: string;
  readonly command: RightSidebarAgentBrowserCommand;
  readonly url?: string;
}

const TOKEN_RE = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ID_MAX_LEN = 256;
const MAX_COORD = 32_768;

function isBoundedString(value: unknown, maxLen = ID_MAX_LEN): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLen && !value.includes('\0');
}

export function isValidSlotToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

export function sanitizeRightSidebarRect(input: unknown): RightSidebarRect | null {
  if (!input || typeof input !== 'object') return null;
  const rect = input as Partial<RightSidebarRect>;
  const { x, y, width, height } = rect;
  if (
    typeof x !== 'number' || typeof y !== 'number'
    || typeof width !== 'number' || typeof height !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y)
    || !Number.isFinite(width) || !Number.isFinite(height)
  ) return null;
  if (width <= 0 || height <= 0 || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD
    || width > MAX_COORD || height > MAX_COORD) return null;
  return { x, y, width, height };
}

export function sanitizeRightSidebarLayout(input: unknown): RightSidebarLayoutState | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarLayoutState>;
  if (typeof raw.expanded !== 'boolean' || typeof raw.fullscreen !== 'boolean') return null;
  if (typeof raw.rightbarWidth !== 'number' || !Number.isFinite(raw.rightbarWidth)
    || raw.rightbarWidth < 0 || raw.rightbarWidth > MAX_COORD) return null;
  return {
    expanded: raw.expanded,
    fullscreen: raw.expanded && raw.fullscreen,
    rightbarWidth: raw.expanded ? Math.round(raw.rightbarWidth) : 0,
    ...(raw.userResized === true && raw.expanded && !raw.fullscreen && raw.rightbarWidth > 0
      ? { userResized: true } : {}),
  };
}

export function sanitizeSlotBoundsReport(input: unknown): RightSidebarSlotBoundsReport | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarSlotBoundsReport>;
  if (!isBoundedString(raw.sessionId) || !isValidSlotToken(raw.slotToken)
    || !isBoundedString(raw.tabId) || !isBoundedString(raw.occurrenceId)
    || typeof raw.visible !== 'boolean' || typeof raw.isFloating !== 'boolean') return null;
  const bounds = raw.bounds === null || raw.bounds === undefined ? null : sanitizeRightSidebarRect(raw.bounds);
  if (raw.bounds !== null && raw.bounds !== undefined && !bounds) return null;
  return {
    sessionId: raw.sessionId,
    slotToken: raw.slotToken,
    tabId: raw.tabId,
    occurrenceId: raw.occurrenceId,
    bounds: raw.visible ? bounds : null,
    visible: raw.visible,
    isFloating: raw.isFloating,
  };
}

export function sanitizeSlotLifecycleReport(input: unknown): RightSidebarSlotLifecycleReport | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarSlotLifecycleReport>;
  if (!isBoundedString(raw.sessionId) || !isValidSlotToken(raw.slotToken)
    || !isBoundedString(raw.tabId) || !isBoundedString(raw.occurrenceId)) return null;
  if (!Object.values(RightSidebarSlotLifecycleEvent).includes(raw.event as RightSidebarSlotLifecycleEvent)) return null;
  return {
    sessionId: raw.sessionId,
    slotToken: raw.slotToken,
    tabId: raw.tabId,
    occurrenceId: raw.occurrenceId,
    event: raw.event as RightSidebarSlotLifecycleEvent,
  };
}

export function sanitizeCloseConfirmRequest(input: unknown): RightSidebarCloseConfirmRequest | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarCloseConfirmRequest>;
  if (!isBoundedString(raw.sessionId) || !isValidSlotToken(raw.slotToken) || !isBoundedString(raw.tabId)) return null;
  return { sessionId: raw.sessionId, slotToken: raw.slotToken, tabId: raw.tabId };
}

export function sanitizeGuideQueryRequest(input: unknown): RightSidebarGuideQueryRequest | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarGuideQueryRequest>;
  if (!isBoundedString(raw.requestId, 64) || !isBoundedString(raw.sessionId)) return null;
  if (typeof raw.query !== 'string' || raw.query.length > 512 || raw.query.includes('\0')) return null;
  return { requestId: raw.requestId, sessionId: raw.sessionId, query: raw.query };
}

export function sanitizeGuideInvokeRequest(input: unknown): RightSidebarGuideInvokeRequest | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarGuideInvokeRequest>;
  if (!isBoundedString(raw.sessionId)) return null;
  if (!Object.values(RightSidebarGuideAction).includes(raw.action as RightSidebarGuideAction)) return null;
  if (raw.tabId !== undefined && !isBoundedString(raw.tabId)) return null;
  if (raw.blankKind !== undefined && !Object.values(BlankDocumentKind).includes(raw.blankKind)) return null;
  if (raw.itemToken !== undefined && !isValidSlotToken(raw.itemToken)) return null;
  if (raw.url !== undefined && (typeof raw.url !== 'string' || raw.url.length > 4096 || raw.url.includes('\0'))) {
    return null;
  }
  return {
    sessionId: raw.sessionId,
    ...(raw.tabId ? { tabId: raw.tabId } : {}),
    action: raw.action as RightSidebarGuideAction,
    ...(raw.blankKind ? { blankKind: raw.blankKind } : {}),
    ...(raw.itemToken ? { itemToken: raw.itemToken } : {}),
    ...(raw.url ? { url: raw.url } : {}),
  };
}

export function sanitizeAgentBrowserCommand(input: unknown): RightSidebarAgentBrowserCommandRequest | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Partial<RightSidebarAgentBrowserCommandRequest>;
  if (!isBoundedString(raw.sessionId) || !isValidSlotToken(raw.slotToken)) return null;
  if (!Object.values(RightSidebarAgentBrowserCommand).includes(raw.command as RightSidebarAgentBrowserCommand)) {
    return null;
  }
  if (raw.url !== undefined && (typeof raw.url !== 'string' || raw.url.length > 4096 || raw.url.includes('\0'))) {
    return null;
  }
  return {
    sessionId: raw.sessionId,
    slotToken: raw.slotToken,
    command: raw.command as RightSidebarAgentBrowserCommand,
    ...(raw.url !== undefined ? { url: raw.url } : {}),
  };
}

/** Translate a DSH-viewport-relative rect into main-window DIP coordinates clamped inside `container`. */
export function clampSlotRectToContainer(
  container: RightSidebarRect,
  slotRect: RightSidebarRect,
  minSize = 20,
): RightSidebarRect | null {
  if (container.width < minSize || container.height < minSize) return null;
  const rawLeft = container.x + slotRect.x;
  const rawTop = container.y + slotRect.y;
  const rawRight = rawLeft + slotRect.width;
  const rawBottom = rawTop + slotRect.height;
  const left = Math.max(container.x, rawLeft);
  const top = Math.max(container.y, rawTop);
  const right = Math.min(container.x + container.width, rawRight);
  const bottom = Math.min(container.y + container.height, rawBottom);
  const width = right - left;
  const height = bottom - top;
  if (width < minSize || height < minSize) return null;
  return { x: left, y: top, width, height };
}
