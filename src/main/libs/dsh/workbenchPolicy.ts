import type { WorkbenchRequest, WorkbenchTab } from '../../../shared/dshEngine/workbench';

const ID_PATTERN = /^[\w@][\w@./-]{0,159}$/;

export function validWorkbenchRequest(input: unknown): input is WorkbenchRequest {
  const request = input as Partial<WorkbenchRequest> | null;
  return !!request && typeof request.viewId === 'string' && /^[\da-f-]{36}$/i.test(request.viewId)
    && typeof request.coworkSessionId === 'string' && ID_PATTERN.test(request.coworkSessionId)
    && typeof request.top === 'number' && Number.isFinite(request.top) && request.top >= 0
    && (request.tabId === undefined || (typeof request.tabId === 'string' && ID_PATTERN.test(request.tabId)));
}

// Labels from third-party plugins are untrusted text. Only route by the advertised id.
export function workbenchTabs(value: unknown): WorkbenchTab[] {
  if (!Array.isArray(value)) return [];
  const tabs = new Map<string, WorkbenchTab>();
  for (const item of value.slice(0, 24)) {
    if (typeof item?.id !== 'string' || !ID_PATTERN.test(item.id) || typeof item.title !== 'string') continue;
    const title = item.title.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
    if (title && !tabs.has(item.id)) tabs.set(item.id, { id: item.id, title });
  }
  return [...tabs.values()];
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
    return target.protocol === 'http:' && target.origin === origin
      && (target.hostname === '127.0.0.1' || target.hostname === 'localhost' || target.hostname === '[::1]')
      && !target.username && !target.password;
  } catch {
    return false;
  }
}
