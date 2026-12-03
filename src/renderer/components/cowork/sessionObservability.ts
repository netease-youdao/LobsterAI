import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';

export const CoworkSessionViewMode = {
  Chat: 'chat',
  Trajectory: 'trajectory',
  Stats: 'stats',
} as const;
export type CoworkSessionViewMode =
  typeof CoworkSessionViewMode[keyof typeof CoworkSessionViewMode];

export type DshSessionObservabilityViewId =
  | typeof CoworkSessionViewMode.Trajectory
  | typeof CoworkSessionViewMode.Stats;

const DSH_SESSION_VIEW_PANEL_KIND = 'session-view';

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

export function buildDshSessionViewHash(options: {
  sessionId: string;
  view: DshSessionObservabilityViewId;
  theme: 'light' | 'dark';
  language: 'zh' | 'en';
}): string {
  const params = new URLSearchParams({
    'lobster-embed': '1',
    panelKind: DSH_SESSION_VIEW_PANEL_KIND,
    sessionId: options.sessionId,
    view: options.view,
    theme: options.theme,
    lang: options.language,
  });
  return params.toString();
}

export function buildDshSessionViewUrl(
  baseUrl: string,
  options: {
    sessionId: string;
    view: DshSessionObservabilityViewId;
    theme: 'light' | 'dark';
    language: 'zh' | 'en';
  },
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
