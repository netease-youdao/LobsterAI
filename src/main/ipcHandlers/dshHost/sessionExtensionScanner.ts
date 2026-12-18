// Zero-Electron static scanner that extracts session-level DSH slot
// registrations (`conversation.view`, `sidebar.right.pane.tab`,
// `conversation.session.header.actions` / `.utilities`, and workbench-only
// surfaces such as `tool.call.toolview` / `conversation.input.*`) from plugin
// manifests and compiled client bundles.

import {
  BuiltinSessionViewId,
  type DshPluginSessionCapabilities,
  isValidSessionExtensionId,
  type LocalizedLabelMap,
  type StaticConversationViewMeta,
  type StaticRightSidebarTabMeta,
} from '../../../shared/dshEngine/sessionExtensions';

const BUILTIN_PACKAGE_PREFIX = '@deepseek-ai/';
const RESERVED_CONVERSATION_VIEW_IDS = new Set<string>([BuiltinSessionViewId.Chat]);
const I18N_KEY_PATTERN =
  /^(?:[a-z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*|[A-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)+)$/;

const HEADER_ACTIONS_PATTERN =
  /(['"`])conversation\.session\.header\.(?:actions|utilities)\1/;
const WORKBENCH_FEATURE_PATTERN =
  /(['"`])(?:tool\.call\.toolview|conversation\.input\.[a-zA-Z0-9._-]+|conversation\.chat\.(?:assistant|user|selection)-actions)\1/;

const CONVERSATION_VIEW_NAME_PATTERN =
  /\bname\s*:\s*(['"`])conversation\.view\1/g;
const RIGHT_SIDEBAR_TAB_NAME_PATTERN =
  /\bname\s*:\s*(['"`])sidebar\.right\.pane\.tab\1/g;
const SIDEBAR_RIGHT_TABS_REGISTER_PATTERN =
  /\bsidebarRightTabs\s*\??\.\s*register\s*\(\s*\{/g;

const MAX_OBJECT_SCAN_CHARS = 1200;
const MAX_BACKWARD_BRACE_SCAN_CHARS = 600;
const MAX_ENTRIES_PER_PLUGIN = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeLabelText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
}

function decodeJsStringLiteral(raw: string): string {
  try {
    const normalized = raw
      .replace(/\\'/g, "'")
      .replace(/\\`/g, '`')
      .replace(/(?<!\\)"/g, '\\"');
    const parsed: unknown = JSON.parse(`"${normalized}"`);
    return typeof parsed === 'string' ? sanitizeLabelText(parsed) : sanitizeLabelText(raw);
  } catch {
    return sanitizeLabelText(
      raw.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    );
  }
}

function normalizeManifestLabel(value: unknown): LocalizedLabelMap | undefined {
  if (typeof value === 'string') {
    const cleaned = sanitizeLabelText(value);
    return cleaned ? { en: cleaned, zh: cleaned } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const en = typeof value.en === 'string' ? sanitizeLabelText(value.en) : '';
  const zhRaw = typeof value.zh === 'string' ? value.zh : (typeof value['zh-CN'] === 'string' ? value['zh-CN'] : '');
  const zh = zhRaw ? sanitizeLabelText(zhRaw) : '';
  if (!en && !zh) return undefined;
  return {
    ...(en ? { en } : {}),
    ...(zh ? { zh } : {}),
  };
}

function findEnclosingObjectStart(source: string, index: number): number {
  let depth = 0;
  const floor = Math.max(0, index - MAX_BACKWARD_BRACE_SCAN_CHARS);
  for (let i = index; i >= floor; i -= 1) {
    const ch = source[i];
    if (ch === '}') {
      depth += 1;
    } else if (ch === '{') {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return -1;
}

/**
 * Extracts only the top-level text of an object literal starting at `openBraceIndex`,
 * replacing nested `{ ... }` and `[ ... ]` blocks with spaces so regex property
 * lookups cannot accidentally match identifiers inside nested `inject` callbacks.
 */
function extractTopLevelObjectText(source: string, openBraceIndex: number): string {
  if (openBraceIndex < 0 || source[openBraceIndex] !== '{') return '';
  const limit = Math.min(source.length, openBraceIndex + MAX_OBJECT_SCAN_CHARS);
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;
  let escaped = false;
  const parts: string[] = [];

  for (let i = openBraceIndex; i < limit; i += 1) {
    const ch = source[i];
    if (quote) {
      if (braceDepth === 1 && bracketDepth === 0) parts.push(ch);
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      if (braceDepth === 1 && bracketDepth === 0) parts.push(ch);
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      if (braceDepth > 1) parts.push(' ');
      continue;
    }
    if (ch === '}') {
      braceDepth -= 1;
      if (braceDepth === 0) break;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      parts.push(' ');
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth -= 1;
      continue;
    }
    if (braceDepth === 1 && bracketDepth === 0) {
      parts.push(ch);
    }
  }
  return parts.join('');
}

function resolveIdentifierStringLiteral(source: string, identifier: string): string | null {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declPattern = new RegExp(
    `(?:\\b(?:var|let|const)\\s+|[,;]\\s*)${escaped}\\s*=\\s*(['"\`])([^'"\`\\\\\\r\\n$]+)\\1`,
  );
  const match = declPattern.exec(source);
  return match?.[2] ? decodeJsStringLiteral(match[2]) : null;
}

function extractStringProp(source: string, topLevel: string, propName: string): string | null {
  const literalMatch = new RegExp(`(?:^|[,;\\s])${propName}\\s*:\\s*(['"\`])([^'"\`\\\\\\r\\n$]+)\\1`).exec(topLevel);
  if (literalMatch?.[2]) {
    return decodeJsStringLiteral(literalMatch[2]);
  }
  const identMatch = new RegExp(`(?:^|[,;\\s])${propName}\\s*:\\s*([A-Za-z_$][A-Za-z0-9_$]*)`).exec(topLevel);
  if (identMatch?.[1]) {
    return resolveIdentifierStringLiteral(source, identMatch[1]);
  }
  return null;
}

function extractNumberProp(topLevel: string, propName: string): number | undefined {
  const match = new RegExp(`(?:^|[,;\\s])${propName}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(topLevel);
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function extractLabelProp(topLevel: string, propName: 'label' | 'title'): LocalizedLabelMap | undefined {
  const callMatch = new RegExp(
    `(?:^|[,;\\s])${propName}\\s*:\\s*(?:\\(\\s*\\)\\s*=>\\s*)?[A-Za-z_$][A-Za-z0-9_$.]*\\s*\\(\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])+)\\1`,
  ).exec(topLevel);
  const directMatch = new RegExp(
    `(?:^|[,;\\s])${propName}\\s*:\\s*(?:\\(\\s*\\)\\s*=>\\s*)?(['"\`])((?:\\\\.|(?!\\1)[^\\\\\\r\\n])+)\\1`,
  ).exec(topLevel);
  const raw = directMatch?.[2] ?? callMatch?.[2];
  const isWrappedCall = !directMatch && Boolean(callMatch);
  if (!raw) return undefined;
  const decoded = decodeJsStringLiteral(raw);
  if (!decoded || (isWrappedCall && I18N_KEY_PATTERN.test(decoded))) {
    return undefined;
  }
  return { en: decoded, zh: decoded };
}

function extractManifestCapabilities(
  manifest: Record<string, unknown> | null | undefined,
): DshPluginSessionCapabilities {
  if (!isRecord(manifest)) return {};
  const dsh = isRecord(manifest.dsh) ? manifest.dsh : null;
  const client = dsh && isRecord(dsh.client) ? dsh.client : null;
  const slots = client && isRecord(client.slots) ? client.slots : null;
  if (!slots) return {};

  const conversationViews: StaticConversationViewMeta[] = [];
  const seenViews = new Set<string>();
  if (Array.isArray(slots.conversationViews)) {
    for (const raw of slots.conversationViews.slice(0, MAX_ENTRIES_PER_PLUGIN)) {
      if (!isRecord(raw) || !isValidSessionExtensionId(raw.id)) continue;
      if (RESERVED_CONVERSATION_VIEW_IDS.has(raw.id) || raw.id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
      if (seenViews.has(raw.id)) continue;
      seenViews.add(raw.id);
      const label = normalizeManifestLabel(raw.label);
      const order = typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : undefined;
      conversationViews.push({
        id: raw.id,
        ...(label ? { label } : {}),
        ...(order !== undefined ? { order } : {}),
      });
    }
  }

  const rightSidebarTabs: StaticRightSidebarTabMeta[] = [];
  const seenTabs = new Set<string>();
  if (Array.isArray(slots.rightSidebarTabs)) {
    for (const raw of slots.rightSidebarTabs.slice(0, MAX_ENTRIES_PER_PLUGIN)) {
      if (!isRecord(raw) || !isValidSessionExtensionId(raw.id)) continue;
      if (raw.id.startsWith(BUILTIN_PACKAGE_PREFIX) || seenTabs.has(raw.id)) continue;
      seenTabs.add(raw.id);
      const kind = isValidSessionExtensionId(raw.kind) ? raw.kind : undefined;
      const label = normalizeManifestLabel(raw.label ?? raw.title);
      rightSidebarTabs.push({
        id: raw.id,
        ...(kind ? { kind } : {}),
        ...(label ? { label } : {}),
      });
    }
  }

  return {
    ...(conversationViews.length > 0 ? { conversationViews } : {}),
    ...(rightSidebarTabs.length > 0 ? { rightSidebarTabs } : {}),
    ...(slots.headerActions === true ? { hasHeaderActions: true } : {}),
    ...(slots.workbenchFeatures === true ? { hasWorkbenchFeatures: true } : {}),
  };
}

function isResourceOrMultipleTab(topLevel: string): boolean {
  if (/(?:^|[,\s])patterns\s*:/.test(topLevel)) return true;
  if (/(?:^|[,\s])multiple\s*:\s*true\b/.test(topLevel)) return true;
  return false;
}

export function extractSessionCapabilitiesFromClientSource(
  source: string,
  manifest?: Record<string, unknown> | null,
): DshPluginSessionCapabilities {
  const fromManifest = extractManifestCapabilities(manifest);
  const viewsById = new Map<string, StaticConversationViewMeta>();
  const tabsById = new Map<string, StaticRightSidebarTabMeta>();

  for (const view of fromManifest.conversationViews ?? []) {
    viewsById.set(view.id, view);
  }
  for (const tab of fromManifest.rightSidebarTabs ?? []) {
    tabsById.set(tab.id, tab);
  }

  let hasHeaderActions = fromManifest.hasHeaderActions === true;
  let hasWorkbenchFeatures = fromManifest.hasWorkbenchFeatures === true;

  if (source) {
    // 1. `conversation.view` slot registrations
    CONVERSATION_VIEW_NAME_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CONVERSATION_VIEW_NAME_PATTERN.exec(source)) !== null) {
      if (viewsById.size >= MAX_ENTRIES_PER_PLUGIN) break;
      const start = findEnclosingObjectStart(source, match.index);
      const topLevel = extractTopLevelObjectText(source, start);
      if (!topLevel) continue;
      const id = extractStringProp(source, topLevel, 'id');
      if (!id || !isValidSessionExtensionId(id)) continue;
      if (RESERVED_CONVERSATION_VIEW_IDS.has(id) || id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
      if (viewsById.has(id)) continue;
      const label = extractLabelProp(topLevel, 'label');
      const order = extractNumberProp(topLevel, 'order');
      viewsById.set(id, {
        id,
        ...(label ? { label } : {}),
        ...(order !== undefined ? { order } : {}),
      });
    }

    // 2. `sidebarRightTabs.register({ id, kind, ... })` (preferred: carries `kind`, `patterns`, `multiple`)
    SIDEBAR_RIGHT_TABS_REGISTER_PATTERN.lastIndex = 0;
    while ((match = SIDEBAR_RIGHT_TABS_REGISTER_PATTERN.exec(source)) !== null) {
      if (tabsById.size >= MAX_ENTRIES_PER_PLUGIN) break;
      const openBrace = match.index + match[0].length - 1;
      const topLevel = extractTopLevelObjectText(source, openBrace);
      if (!topLevel || isResourceOrMultipleTab(topLevel)) continue;
      const id = extractStringProp(source, topLevel, 'id');
      if (!id || !isValidSessionExtensionId(id) || id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
      const kind = extractStringProp(source, topLevel, 'kind');
      const label = extractLabelProp(topLevel, 'title') ?? extractLabelProp(topLevel, 'label');
      const existing = tabsById.get(id);
      if (!existing) {
        tabsById.set(id, {
          id,
          ...(kind && isValidSessionExtensionId(kind) ? { kind } : {}),
          ...(label ? { label } : {}),
        });
      } else {
        tabsById.set(id, {
          ...existing,
          ...(existing.kind ? {} : (kind && isValidSessionExtensionId(kind) ? { kind } : {})),
          ...(existing.label ? {} : (label ? { label } : {})),
        });
      }
    }

    // 3. `sidebar.right.pane.tab` slot registrations (fallback when register() was not matched)
    RIGHT_SIDEBAR_TAB_NAME_PATTERN.lastIndex = 0;
    while ((match = RIGHT_SIDEBAR_TAB_NAME_PATTERN.exec(source)) !== null) {
      if (tabsById.size >= MAX_ENTRIES_PER_PLUGIN) break;
      const start = findEnclosingObjectStart(source, match.index);
      const topLevel = extractTopLevelObjectText(source, start);
      if (!topLevel || isResourceOrMultipleTab(topLevel)) continue;
      const id = extractStringProp(source, topLevel, 'key') ?? extractStringProp(source, topLevel, 'id');
      if (!id || !isValidSessionExtensionId(id) || id.startsWith(BUILTIN_PACKAGE_PREFIX)) continue;
      // Skip if the same id was registered elsewhere as a resource/multiple tab.
      const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const resourceHint = new RegExp(
        `id\\s*:\\s*(['"\`])${escapedId}\\1[^}]{0,300}\\b(?:patterns\\s*:|multiple\\s*:\\s*true\\b)`,
      );
      if (resourceHint.test(source)) {
        hasWorkbenchFeatures = true;
        continue;
      }
      if (!tabsById.has(id)) {
        const label = extractLabelProp(topLevel, 'title') ?? extractLabelProp(topLevel, 'label');
        tabsById.set(id, {
          id,
          ...(label ? { label } : {}),
        });
      }
    }

    if (HEADER_ACTIONS_PATTERN.test(source)) {
      hasHeaderActions = true;
    }
    if (WORKBENCH_FEATURE_PATTERN.test(source)) {
      hasWorkbenchFeatures = true;
    }
  }

  const conversationViews = [...viewsById.values()];
  const rightSidebarTabs = [...tabsById.values()];
  return {
    ...(conversationViews.length > 0 ? { conversationViews } : {}),
    ...(rightSidebarTabs.length > 0 ? { rightSidebarTabs } : {}),
    ...(hasHeaderActions ? { hasHeaderActions: true } : {}),
    ...(hasWorkbenchFeatures ? { hasWorkbenchFeatures: true } : {}),
  };
}

export function mergeSessionCapabilities(
  left: DshPluginSessionCapabilities | undefined,
  right: DshPluginSessionCapabilities | undefined,
): DshPluginSessionCapabilities | undefined {
  if (!left) return right && hasAnySessionCapabilities(right) ? right : undefined;
  if (!right) return hasAnySessionCapabilities(left) ? left : undefined;

  const viewsById = new Map<string, StaticConversationViewMeta>();
  for (const view of [...(left.conversationViews ?? []), ...(right.conversationViews ?? [])]) {
    if (viewsById.size >= MAX_ENTRIES_PER_PLUGIN) break;
    const prev = viewsById.get(view.id);
    viewsById.set(view.id, prev
      ? {
          id: view.id,
          ...(prev.label || view.label ? { label: prev.label ?? view.label } : {}),
          ...(prev.order !== undefined ? { order: prev.order } : (view.order !== undefined ? { order: view.order } : {})),
        }
      : view);
  }

  const tabsById = new Map<string, StaticRightSidebarTabMeta>();
  for (const tab of [...(left.rightSidebarTabs ?? []), ...(right.rightSidebarTabs ?? [])]) {
    if (tabsById.size >= MAX_ENTRIES_PER_PLUGIN) break;
    const prev = tabsById.get(tab.id);
    tabsById.set(tab.id, prev
      ? {
          id: tab.id,
          ...(prev.kind || tab.kind ? { kind: prev.kind ?? tab.kind } : {}),
          ...(prev.label || tab.label ? { label: prev.label ?? tab.label } : {}),
        }
      : tab);
  }

  const merged: DshPluginSessionCapabilities = {
    ...(viewsById.size > 0 ? { conversationViews: [...viewsById.values()] } : {}),
    ...(tabsById.size > 0 ? { rightSidebarTabs: [...tabsById.values()] } : {}),
    ...(left.hasHeaderActions || right.hasHeaderActions ? { hasHeaderActions: true } : {}),
    ...(left.hasWorkbenchFeatures || right.hasWorkbenchFeatures ? { hasWorkbenchFeatures: true } : {}),
  };
  return hasAnySessionCapabilities(merged) ? merged : undefined;
}

export function hasAnySessionCapabilities(
  capabilities: DshPluginSessionCapabilities | undefined,
): boolean {
  if (!capabilities) return false;
  return Boolean(
    (capabilities.conversationViews && capabilities.conversationViews.length > 0)
    || (capabilities.rightSidebarTabs && capabilities.rightSidebarTabs.length > 0)
    || capabilities.hasHeaderActions
    || capabilities.hasWorkbenchFeatures,
  );
}
