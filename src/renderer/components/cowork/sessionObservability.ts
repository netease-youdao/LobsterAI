import { CoworkSystemMessageKind } from '../../../common/coworkSystemMessages';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { BuiltinSessionViewId, DSH_SESSION_VIEW_PANEL_KIND } from '../../../shared/dshEngine/sessionExtensions';
import type { CoworkSession } from '../../types/cowork';

export const CoworkSessionViewMode = BuiltinSessionViewId;
export type CoworkSessionViewMode =
  typeof CoworkSessionViewMode[keyof typeof CoworkSessionViewMode];

export type DshSessionObservabilityViewId = string;

const SessionMessageType = { Assistant: 'assistant', System: 'system' } as const;

export function buildDshSessionViewTargetKey(sessionId: string, viewId: string): string {
  return `${DSH_SESSION_VIEW_PANEL_KIND}:${sessionId}:${viewId}`;
}

/**
 * Extract the native DSH session ID from a stored Cowork `claudeSessionId`.
 * Returns `null` when the session is not backed by DSH (blank or legacy OpenClaw).
 */
export function extractDshSessionId(storedSessionId: string | null | undefined): string | null {
  if (!storedSessionId) return null;
  const trimmed = storedSessionId.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(DSH_SESSION_ID_PREFIX)) {
    const raw = trimmed.slice(DSH_SESSION_ID_PREFIX.length).trim();
    return raw.length > 0 ? raw : null;
  }
  if (trimmed.startsWith('session-')) {
    return trimmed;
  }
  return null;
}

// The first completed turn can reach the renderer before the freshly bound
// session is reloaded. Only use the event position supplied by the adapter.
export function resolveObservabilitySessionId(
  session: Pick<CoworkSession, 'claudeSessionId' | 'parentSessionId' | 'messages'> | null | undefined,
): string | null {
  if (!session) return null;
  if (session.claudeSessionId?.trim()) return extractDshSessionId(session.claudeSessionId);
  // A fork may still carry the parent's events until it has its own binding.
  if (session.parentSessionId) return null;
  for (let i = session.messages.length - 1; i >= 0; i -= 1) {
    const { type, metadata } = session.messages[i];
    if (type === SessionMessageType.System && metadata?.kind === CoworkSystemMessageKind.SessionReset) break;
    if (type !== SessionMessageType.Assistant) continue;
    const { dshSessionId, seq } = metadata ?? {};
    if (typeof dshSessionId === 'string' && dshSessionId.startsWith(DSH_SESSION_ID_PREFIX)
      && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) {
      return extractDshSessionId(dshSessionId);
    }
  }
  return null;
}

export function resolveEffectiveSessionViewMode(options: {
  requestedMode: CoworkSessionViewMode;
  developerModeEnabled: boolean;
  dshSessionId: string | null;
}): CoworkSessionViewMode {
  if (!options.developerModeEnabled || !options.dshSessionId) {
    return CoworkSessionViewMode.Chat;
  }
  return options.requestedMode;
}

interface SessionViewUrlOptions {
  sessionId: string;
  view: DshSessionObservabilityViewId;
  theme: 'light' | 'dark';
  language: 'zh' | 'en';
  contextPlugin?: boolean;
  prewarm?: boolean;
}

export function buildDshSessionViewHash(options: SessionViewUrlOptions): string {
  const params = new URLSearchParams({
    'lobster-embed': '1',
    panelKind: DSH_SESSION_VIEW_PANEL_KIND,
    sessionId: options.sessionId,
    view: options.view,
    theme: options.theme,
    lang: options.language,
    ...(options.contextPlugin ? { contextPlugin: '1' } : {}),
    ...(options.prewarm ? { prewarm: '1' } : {}),
  });
  return params.toString();
}

export function buildDshSessionViewUrl(
  baseUrl: string,
  options: SessionViewUrlOptions,
): string {
  const hash = buildDshSessionViewHash(options);
  try {
    const parsed = new URL(baseUrl);
    parsed.hash = hash;
    return parsed.href;
  } catch {
    const withoutHash = baseUrl.split('#')[0];
    return `${withoutHash}#${hash}`;
  }
}
