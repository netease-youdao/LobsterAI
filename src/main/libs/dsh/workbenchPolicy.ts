import {
  BuiltinSessionViewId,
  isValidSidebarTabId,
  type RuntimeSessionCatalogPayload,
  type RuntimeSessionViewEntry,
  type RuntimeSidebarTabEntry,
  SESSION_EXTENSION_ID_PATTERN,
} from '../../../shared/dshEngine/sessionExtensions';
import type { WorkbenchRequest, WorkbenchTab } from '../../../shared/dshEngine/workbench';

const ID_PATTERN = SESSION_EXTENSION_ID_PATTERN;
const MAX_RUNTIME_CATALOG_ITEMS = 24;
const MAX_HEADER_ACTION_COUNT = 64;
const BUILTIN_PACKAGE_PREFIX = '@deepseek-ai/';
const WorkbenchProtocol = {
  Http: 'http:',
  Https: 'https:',
  Mailto: 'mailto:',
} as const;
const EXTERNAL_PROTOCOLS = new Set<string>([
  WorkbenchProtocol.Http,
  WorkbenchProtocol.Https,
  WorkbenchProtocol.Mailto,
]);

function cleanLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
}

export function validWorkbenchRequest(input: unknown): input is WorkbenchRequest {
  const request = input as Partial<WorkbenchRequest> | null;
  return !!request && typeof request.viewId === 'string' && /^[\da-f-]{36}$/i.test(request.viewId)
    && typeof request.coworkSessionId === 'string' && ID_PATTERN.test(request.coworkSessionId)
    && typeof request.top === 'number' && Number.isFinite(request.top) && request.top >= 0
    && (request.tabId === undefined || isValidSidebarTabId(request.tabId));
}

// Labels from third-party plugins are untrusted text. Only route by the advertised id.
export function workbenchTabs(value: unknown): WorkbenchTab[] {
  if (!Array.isArray(value)) return [];
  const tabs = new Map<string, WorkbenchTab>();
  for (const item of value.slice(0, MAX_RUNTIME_CATALOG_ITEMS)) {
    if (!isValidSidebarTabId(item?.id) || typeof item.title !== 'string') continue;
    const title = cleanLabel(item.title);
    if (title && !tabs.has(item.id)) tabs.set(item.id, { id: item.id, title });
  }
  return [...tabs.values()];
}

export function sanitizeRuntimeSessionCatalog(value: unknown): RuntimeSessionCatalogPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rawLocale = typeof record.locale === 'string' ? record.locale.trim().toLowerCase() : '';
  const locale = rawLocale.startsWith('zh') ? 'zh' : (rawLocale.startsWith('en') ? 'en' : undefined);

  const viewsMap = new Map<string, RuntimeSessionViewEntry>();
  if (Array.isArray(record.views)) {
    for (const raw of record.views.slice(0, MAX_RUNTIME_CATALOG_ITEMS)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.id !== 'string' || !ID_PATTERN.test(item.id)) continue;
      if (item.id === BuiltinSessionViewId.Chat || viewsMap.has(item.id)) continue;
      const label = cleanLabel(item.label) || item.id;
      const order = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : 100;
      viewsMap.set(item.id, { id: item.id, label, order });
    }
  }

  const tabsMap = new Map<string, RuntimeSidebarTabEntry>();
  if (Array.isArray(record.tabs)) {
    for (const raw of record.tabs.slice(0, MAX_RUNTIME_CATALOG_ITEMS)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (!isValidSidebarTabId(item.id)) continue;
      if (item.id.startsWith(BUILTIN_PACKAGE_PREFIX) || tabsMap.has(item.id)) continue;
      const title = cleanLabel(item.title);
      if (!title) continue;
      const kind = isValidSidebarTabId(item.kind) ? item.kind : item.id;
      tabsMap.set(item.id, { id: item.id, kind, title });
    }
  }

  const rawCount = typeof record.headerActionCount === 'number' && Number.isFinite(record.headerActionCount)
    ? Math.floor(record.headerActionCount)
    : 0;
  const headerActionCount = Math.max(0, Math.min(MAX_HEADER_ACTION_COUNT, rawCount));

  return {
    ...(locale ? { locale } : {}),
    views: [...viewsMap.values()],
    tabs: [...tabsMap.values()],
    headerActionCount,
    hasTabsInfo: record.hasTabsInfo === true,
  };
}

// Only copy a single slash command, never arguments, descriptions, or control characters.
export function workbenchCommands(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const commands = new Set<string>();
  for (const item of value.slice(0, 128)) {
    if (typeof item?.name === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.name)) {
      commands.add('/' + item.name);
    }
  }
  return [...commands];
}

export function workbenchOriginMatches(url: string, origin: string): boolean {
  try {
    const target = new URL(url);
    return target.protocol === WorkbenchProtocol.Http && target.origin === origin
      && (target.hostname === '127.0.0.1' || target.hostname === 'localhost' || target.hostname === '[::1]')
      && !target.username && !target.password;
  } catch {
    return false;
  }
}

export function workbenchExternalUrl(url: unknown, origin: string): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const target = new URL(url);
    if (!EXTERNAL_PROTOCOLS.has(target.protocol)) return null;
    if (target.protocol === WorkbenchProtocol.Mailto) {
      return target.pathname || target.search ? target.href : null;
    }
    if (target.username || target.password || (origin && target.origin === origin)) return null;
    return target.href;
  } catch {
    return null;
  }
}
