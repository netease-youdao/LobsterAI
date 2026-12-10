import { LogReporterAction } from '../analytics/constants';
import { isUsageId, UsageFailureCode, usageFailureCode } from '../analytics/usage';
import { OpenClawEnginePhase } from '../openclawEngine/constants';
import { CompanionAppCategory, knownCompanionAppId } from './appCategories';
import { DesktopCompanionSnoozeMode, DesktopCompanionSurface } from './constants';
import { CompanionDropAction, CompanionFileKind } from './fileKinds';
import { LanguageTool, LanguageToolCode, LanguageToolErrorReason } from './languageTools';
import { CompanionPortrait, isCompanionPortraitId } from './portraits';
import { CompanionSelectionAction } from './selectionActions';
import { COMPANION_SKINS } from './skins';

export const CompanionAnalyticsAction = {
  Action: LogReporterAction.DesktopCompanionAction,
  SettingChanged: LogReporterAction.DesktopCompanionSettingChanged,
  Task: LogReporterAction.DesktopCompanionTask,
  Tool: LogReporterAction.DesktopCompanionTool,
  Hint: LogReporterAction.DesktopCompanionHint,
  FileDrop: LogReporterAction.DesktopCompanionFileDrop,
} as const;

export const CompanionAnalyticsSource = {
  Orb: 'orb', Shortcut: 'shortcut', Tray: 'tray', ContextMenu: 'context_menu',
  Panel: 'panel', Selection: 'selection', LanguageTools: 'language_tools',
  Result: 'result', FileDrop: 'file_drop', Hint: 'hint', Settings: 'settings', System: 'system', MainChat: 'main_chat',
  /** The card that opens when the pointer rests on the orb. */
  Launcher: 'launcher',
} as const;
export type CompanionAnalyticsSource = typeof CompanionAnalyticsSource[keyof typeof CompanionAnalyticsSource];

export const CompanionAnalyticsInteraction = {
  Click: 'click', Open: 'open', Close: 'close', OpenMain: 'open_main', OpenSettings: 'open_settings',
  OpenSkills: 'open_skills', OpenKits: 'open_kits', ContextMenu: 'context_menu', Copy: 'copy', Pin: 'pin',
  Pause: 'pause', Resume: 'resume', Stop: 'stop', Dismiss: 'dismiss', ExcludeApp: 'exclude_app',
  More: 'more', Permission: 'permission', LoginShown: 'login_shown', Run: 'run',
  LoginClick: 'login_click', LoginSuccess: 'login_success',
  /** Files picked from the launcher's file dialog. */
  AttachFiles: 'attach_files',
  /** A contextual suggestion chip or launcher row clicked by the user. */
  ContextAction: 'context_action',
  /** Dismissing a clipboard contextual chip. */
  ContextDismiss: 'context_dismiss',
  /** A selecting gesture over text that no readable selection followed. */
  Miss: 'miss',
} as const;

/** How selection-hook read a shown selection. */
export const CompanionSelectionMethod = {
  Uia: 'uia', Accessible: 'accessible', AxApi: 'axapi', Primary: 'primary', Clipboard: 'clipboard', Unknown: 'unknown',
} as const;
export type CompanionSelectionMethod = typeof CompanionSelectionMethod[keyof typeof CompanionSelectionMethod];

/** How precisely the hook placed a shown selection: from the pointer only, up to the text's own bounds. */
export const CompanionSelectionPosition = {
  None: 'none', MouseSingle: 'mouse_single', MouseDual: 'mouse_dual', Full: 'full', Detailed: 'detailed',
} as const;
export type CompanionSelectionPosition = typeof CompanionSelectionPosition[keyof typeof CompanionSelectionPosition];

export const CompanionAnalyticsStage = { Shown: 'shown', Submit: 'submit', Result: 'result' } as const;
export const CompanionAnalyticsOutcome = {
  Success: 'success', Failed: 'failed', Cancelled: 'cancelled', Blocked: 'blocked',
} as const;
export type CompanionAnalyticsOutcome = typeof CompanionAnalyticsOutcome[keyof typeof CompanionAnalyticsOutcome];
export const CompanionAnalyticsTool = { ...CompanionSelectionAction, ...LanguageTool, Screenshot: 'screenshot' } as const;
export const CompanionAnalyticsSetting = {
  Enabled: 'enabled', Shortcut: 'shortcut', Skin: 'skin', SelectionToolbar: 'selectionToolbar',
  ContextHints: 'contextHints', ExcludedApps: 'selectionExcludedApps',
  ToolbarOrder: 'selectionToolbarOrder',
} as const;
export const CompanionAnalyticsReason = {
  LoginRequired: 'login_required', NoModel: 'no_model', InvalidInput: 'invalid_input',
  Unavailable: 'unavailable', Limit: 'limit', Upstream: 'upstream',
  AnonymousTranslationDailyLimit: LanguageToolErrorReason.AnonymousTranslationDailyLimit,
} as const;

/** Reuse configured rlog columns; bounded values contain no prompts, paths or raw errors. */
export const CompanionTaskFailureCode = {
  ...UsageFailureCode,
  NoModel: 'no_model', ModelBillingSide: 'model_billing_side',
  WorkingDirectory: 'working_directory', PayloadPreparation: 'payload_preparation',
} as const;
export const CompanionTaskFailureStage = {
  Preflight: 'preflight', Prepare: 'prepare', SessionStart: 'session_start',
  SessionLookup: 'session_lookup', SessionStop: 'session_stop', SessionContinue: 'session_continue',
} as const;
export type CompanionTaskFailureStage = typeof CompanionTaskFailureStage[keyof typeof CompanionTaskFailureStage];
export const CompanionTaskBlockedReason = {
  ...OpenClawEnginePhase,
  Unknown: 'unknown', EnterpriseQuota: 'enterprise_quota', ModelBillingSide: 'model_billing_side', NoModel: 'no_model',
} as const;

export interface CompanionTaskFailure {
  failureCode: ValueOf<typeof CompanionTaskFailureCode>;
  failureStage: CompanionTaskFailureStage;
  blockedReason?: ValueOf<typeof CompanionTaskBlockedReason>;
}

/** Prefer structured IPC codes and retain a bounded gateway phase for readiness races. */
export function companionTaskFailure(error: unknown, failureStage: CompanionTaskFailureStage): CompanionTaskFailure {
  const response = error && typeof error === 'object' && !(error instanceof Error)
    ? error as { code?: unknown; error?: unknown; engineStatus?: { phase?: unknown } } : undefined;
  const code = response?.code;
  const knownCode = Object.values(CompanionTaskFailureCode).find(value => value === code);
  const failureCode = knownCode ?? usageFailureCode(code ?? response?.error ?? error);
  const phase = response?.engineStatus?.phase;
  return { failureCode, failureStage,
    ...(failureCode === CompanionTaskFailureCode.EngineNotReady ? { blockedReason:
      Object.values(OpenClawEnginePhase).find(value => value === phase) ?? CompanionTaskBlockedReason.Unknown } : {}) };
}

type ValueOf<T> = T[keyof T];
export interface CompanionAnalyticsEvent {
  action: ValueOf<typeof CompanionAnalyticsAction>;
  source: CompanionAnalyticsSource;
  interactionType?: ValueOf<typeof CompanionAnalyticsInteraction>;
  stage?: ValueOf<typeof CompanionAnalyticsStage>;
  outcome?: CompanionAnalyticsOutcome;
  surface?: DesktopCompanionSurface;
  tool?: ValueOf<typeof CompanionAnalyticsTool>;
  setting?: ValueOf<typeof CompanionAnalyticsSetting>;
  reason?: ValueOf<typeof CompanionAnalyticsReason>;
  failureCode?: CompanionTaskFailure['failureCode'];
  failureStage?: CompanionTaskFailureStage;
  blockedReason?: CompanionTaskFailure['blockedReason'];
  /** The category of the app a selection or contextual action came from. */
  topic?: CompanionAppCategory;
  /** The app a selection came from, only when it is a well-known app (see knownCompanionAppId). */
  app?: string;
  selectionMethod?: CompanionSelectionMethod;
  positionLevel?: CompanionSelectionPosition;
  textLength?: number;
  dropAction?: CompanionDropAction;
  snoozeMode?: DesktopCompanionSnoozeMode;
  skin?: string;
  enabled?: boolean;
  hasShortcut?: boolean;
  hasSession?: boolean;
  isFollowUp?: boolean;
  pinned?: boolean;
  attachmentCount?: number;
  excludedAppCount?: number;
  recentTaskCount?: number;
  durationMs?: number;
  fileKinds?: string;
  callId?: string;
  journeyId?: string;
  taskId?: string;
  turnId?: string;
}

const enumFields = {
  action: Object.values(CompanionAnalyticsAction), source: Object.values(CompanionAnalyticsSource),
  interactionType: Object.values(CompanionAnalyticsInteraction), stage: Object.values(CompanionAnalyticsStage),
  outcome: Object.values(CompanionAnalyticsOutcome),
  surface: Object.values(DesktopCompanionSurface), tool: Object.values(CompanionAnalyticsTool),
  setting: Object.values(CompanionAnalyticsSetting), reason: Object.values(CompanionAnalyticsReason),
  failureCode: Object.values(CompanionTaskFailureCode), failureStage: Object.values(CompanionTaskFailureStage),
  blockedReason: Object.values(CompanionTaskBlockedReason),
  topic: Object.values(CompanionAppCategory), dropAction: Object.values(CompanionDropAction),
  snoozeMode: Object.values(DesktopCompanionSnoozeMode), skin: [...COMPANION_SKINS.map(skin => skin.id), CompanionPortrait.AnalyticsId],
  selectionMethod: Object.values(CompanionSelectionMethod), positionLevel: Object.values(CompanionSelectionPosition),
};

/** One allowlist for native events and renderer IPC: never forward business payloads. */
export function normalizeCompanionAnalyticsEvent(input: unknown): CompanionAnalyticsEvent | null {
  if (!input || typeof input !== 'object') return null;
  const value = input as Record<string, unknown>;
  const event: Record<string, string | number | boolean> = {};
  for (const [key, values] of Object.entries(enumFields)) {
    if (typeof value[key] === 'string' && (values as readonly string[]).includes(value[key])) event[key] = value[key];
  }
  if (!event.action || !event.source) return null;
  if (isCompanionPortraitId(value.skin)) event.skin = CompanionPortrait.AnalyticsId;
  for (const key of ['callId', 'journeyId', 'taskId', 'turnId']) {
    if (isUsageId(value[key])) event[key] = value[key];
  }
  for (const key of ['enabled', 'hasShortcut', 'hasSession', 'isFollowUp', 'pinned']) {
    if (typeof value[key] === 'boolean') event[key] = value[key];
  }
  for (const key of ['attachmentCount', 'excludedAppCount', 'recentTaskCount', 'durationMs', 'textLength']) {
    if (typeof value[key] === 'number' && Number.isSafeInteger(value[key]) && value[key] >= 0) event[key] = value[key];
  }
  // Only apps from the built-in list: an arbitrary executable name could identify a person or employer.
  const app = typeof value.app === 'string' ? knownCompanionAppId(value.app) : null;
  if (app) event.app = app;
  if (typeof value.fileKinds === 'string') {
    const kinds = [...new Set(value.fileKinds.split(',').filter(kind => Object.values(CompanionFileKind).includes(kind as CompanionFileKind)))];
    if (kinds.length) event.fileKinds = kinds.join(',');
  }
  return event as unknown as CompanionAnalyticsEvent;
}

export function companionLanguageErrorReason(code?: number): ValueOf<typeof CompanionAnalyticsReason> {
  if (code === LanguageToolCode.Unauthorized) return CompanionAnalyticsReason.LoginRequired;
  if (code === LanguageToolCode.DailyLimit || code === LanguageToolCode.RateLimit || code === LanguageToolCode.TooLong) return CompanionAnalyticsReason.Limit;
  if (code === LanguageToolCode.InvalidInput || code === LanguageToolCode.Duplicate) return CompanionAnalyticsReason.InvalidInput;
  if (code === LanguageToolCode.Upstream) return CompanionAnalyticsReason.Upstream;
  return CompanionAnalyticsReason.Unavailable;
}
