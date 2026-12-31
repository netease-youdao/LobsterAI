import { createAccountOwnerKey } from '@shared/auth/accountOwner';
import {
  type AuthAccessState,
  type AuthLifecycleEvent,
  AuthLifecycleEventType,
  AuthLoginFailureReason,
  type AuthLoginResult,
  type AuthSessionChangedEvent,
  AuthSessionChangeReason,
  AuthSessionStatus,
  AuthSubscriptionStatus,
} from '@shared/auth/constants';
import { appendLoginParams } from '@shared/auth/loginUrl';
import { EnterpriseAccountMode } from '@shared/enterpriseAccount/constants';
import {
  type ModelThinkingConfig,
  parseLobsterAIRequestCapabilities,
  parseModelThinkingConfig,
  ProviderName,
} from '@shared/providers';
import type { ModelRuntimeProfile } from '@shared/providers/modelRuntimeProfiles';

import type { AccountSwitchRequest, EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import { parseModelPresetId, parseModelPresetPreference } from '../../shared/modelPresets/constants';
import { parseContextWindowOptions } from '../../shared/providers/modelContextWindow';
import {
  applyEnterpriseAccountContext,
  refreshEnterpriseAccountContext,
} from '../features/enterpriseAccount/context';
import { store } from '../store';
import {
  clearProfileSummary,
  invalidateAuthAccountContext,
  type LowCreditPurchaseOffer,
  type ProfileSummary,
  setAuthAccessState,
  setAuthExpired,
  setAuthLoading,
  setAuthTemporarilyUnavailable,
  setLoggedIn,
  setLoggedOut,
  setProfileSummary,
  updatePurchaseOffer,
  updateQuota,
  type UserProfile,
  type UserQuota,
} from '../store/slices/authSlice';
import { clearMediaAccountState } from '../store/slices/coworkSlice';
import type { Model, ModelCustomTag } from '../store/slices/modelSlice';
import {
  clearServerModels,
  ServerModelLoadStatus,
  setSelectedModel,
  setServerModelLoadStatus,
  setServerModels,
} from '../store/slices/modelSlice';
import { AuthRecovery } from './authRecovery';
import { browserLoginSession, BrowserLoginStatus } from './browserLoginSession';
import {
  CreditsRefreshReason,
  CreditsRefreshScheduler,
} from './creditsRefreshScheduler';
import { i18nService } from './i18n';
import { LogReporterAction, reportYdAnalyzer } from './logReporter';
import { getCreditQuotaSnapshot } from './lowCreditPurchaseOffer';
import {
  clearPendingPublishingConversionAttribution,
  reportPendingPublishingSubscriptionObserved,
} from './publishingConversionAttribution';
import {
  consumePublishingSubscriptionRecoveryFocusRefresh,
  observePublishingSubscriptionRecoveryAuthSnapshot,
} from './publishingSubscriptionRecovery';

const CachedAuthHydrationResult = {
  Unauthenticated: 'unauthenticated',
  AuthenticatedPendingRefresh: 'authenticated-pending-refresh',
  FallbackBlocking: 'fallback-blocking',
  Aborted: 'aborted',
} as const;
type CachedAuthHydrationResult = typeof CachedAuthHydrationResult[keyof typeof CachedAuthHydrationResult];

interface AuthStateRefreshResult {
  isLoggedIn: boolean;
  user: UserProfile | null;
  quota: UserQuota | null;
  enterpriseContext: EnterpriseAccountContext | null;
}

interface AuthQuotaCheckResult {
  success: boolean;
  enterpriseQuotaAvailable: boolean;
}

interface RefreshQuotaOptions {
  refreshProfileSummary?: boolean;
}

export interface PricingCatalogBaseModel {
  modelId?: string;
  modelName?: string;
  provider?: string;
  providerLabel?: string;
  description?: string;
  capabilities?: string | null;
}

export interface PricingCatalogTextModel extends PricingCatalogBaseModel {
  limitedFree?: boolean;
  limitedFreeActive?: boolean;
  limitedFreeStartAt?: string | null;
  limitedFreeEndAt?: string | null;
  subscriptionPriority?: boolean;
  customTag?: unknown;
  busy?: boolean;
  supportsImage?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  contextWindow?: number | null;
  contextWindowOptions?: number[] | null;
  costMultiplier?: number;
  moreModel?: boolean;
}

export interface PricingCatalogMediaModel extends PricingCatalogBaseModel {
  mediaType?: string;
  billingUnit?: string;
  unitLabel?: string;
  unitCredits?: number;
  unitPriceYuan?: number;
  pricingDescription?: string | null;
}

export interface PricingCatalogResponse {
  textModels?: PricingCatalogTextModel[];
  imageModels?: PricingCatalogMediaModel[];
  videoModels?: PricingCatalogMediaModel[];
}

export interface AvailableServerModelEntry {
  modelId: string;
  presetId?: unknown;
  modelName: string;
  provider: string;
  apiFormat: string;
  runtimeProfile?: ModelRuntimeProfile;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: unknown;
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  contextWindowOptions?: number[];
  maxTokens?: number;
  explicitContextCache?: boolean;
  costMultiplier?: number;
  description?: string;
  moreModel?: boolean;
  accessible?: boolean;
  restrictionHint?: string;
  limitedFree?: boolean;
  limitedFreeActive?: boolean;
  limitedFreeStartAt?: string | null;
  limitedFreeEndAt?: string | null;
  subscriptionPriority?: boolean;
  customTag?: unknown;
  busy?: boolean;
}

const readString = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : ''
);

const readPositiveNumber = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined
);

const MODEL_CUSTOM_TAG_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** Server-configured tag; anything malformed is dropped rather than rendered. */
export const parseModelCustomTag = (value: unknown): ModelCustomTag | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const text = readString(raw.text);
  if (!text) return undefined;
  const textEn = readString(raw.textEn);
  const iconUrl = readString(raw.iconUrl);
  const color = readString(raw.color);
  return {
    text,
    textEn: textEn || undefined,
    iconUrl: /^https?:\/\//i.test(iconUrl) ? iconUrl : undefined,
    color: MODEL_CUSTOM_TAG_COLOR.test(color) ? color : undefined,
  };
};

type AuthRendererLogLevel = 'debug' | 'info' | 'warn';

export interface AuthAccountRequestSnapshot {
  isLoggedIn: boolean;
  ownerAccountKey: string | null;
  accountGeneration: number;
}

export const isAuthAccountRequestCurrent = (
  expected: AuthAccountRequestSnapshot,
  current: AuthAccountRequestSnapshot,
): boolean => (
  current.isLoggedIn === expected.isLoggedIn
  && current.ownerAccountKey === expected.ownerAccountKey
  && current.accountGeneration === expected.accountGeneration
);

// Overmind normally answers in a few hundred ms; past this, use a fallback URL.
const LOGIN_URL_LOOKUP_TIMEOUT_MS = 3_000;
const LOGIN_URL_LOOKUP_TIMED_OUT = Symbol('loginUrlLookupTimedOut');

const writeAuthRendererLog = (
  level: AuthRendererLogLevel,
  message: string,
  error?: unknown,
): void => {
  const errorMessage = error === undefined
    ? ''
    : `: ${error instanceof Error ? error.message : String(error)}`;
  const resolvedMessage = `${message}${errorMessage}`.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (level === 'warn') {
    if (error === undefined) {
      console.warn(`[Auth] ${resolvedMessage}`);
    } else {
      console.warn(`[Auth] ${message}:`, error);
    }
  } else if (level === 'debug') {
    console.debug(`[Auth] ${resolvedMessage}`);
  } else {
    console.log(`[Auth] ${resolvedMessage}`);
  }

  try {
    window.electron?.log?.fromRenderer?.(level, 'AuthService', resolvedMessage);
  } catch {
    // Logging is best-effort and must never interrupt authentication.
  }
};

const reportAuthLifecycleEvent = (event: AuthLifecycleEvent): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.AuthLifecycle,
    event_type: event.eventType,
    outcome: event.outcome,
    reason: 'reason' in event ? event.reason : undefined,
    duration_ms: 'durationMs' in event ? event.durationMs : undefined,
    failure_kind: 'failureKind' in event ? event.failureKind : undefined,
    http_status: 'httpStatus' in event ? event.httpStatus : undefined,
    error_code: 'errorCode' in event ? event.errorCode : undefined,
    joined_requests: 'joinedRequests' in event ? event.joinedRequests : undefined,
  });
};

export function mapPricingCatalogTextModelsToServerModels(
  textModels: PricingCatalogTextModel[],
): Model[] {
  return textModels.flatMap((model): Model[] => {
    const modelId = readString(model.modelId);
    if (!modelId) return [];

    const modelName = readString(model.modelName) || modelId;
    const provider = readString(model.providerLabel)
      || readString(model.provider)
      || 'LobsterAI';
    const contextWindow = readPositiveNumber(model.contextWindow);
    const costMultiplier = model.limitedFreeActive ? 0 : readPositiveNumber(model.costMultiplier);
    const thinkingConfig = model.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;

    return [{
      id: modelId,
      name: modelName,
      provider,
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      supportsImage: model.supportsImage === true,
      supportsThinking: model.supportsThinking === true,
      thinkingConfig,
      description: readString(model.description) || undefined,
      costMultiplier,
      contextWindow,
      limitedFree: model.limitedFree,
      limitedFreeActive: model.limitedFreeActive,
      limitedFreeStartAt: model.limitedFreeStartAt,
      limitedFreeEndAt: model.limitedFreeEndAt,
      subscriptionPriority: model.subscriptionPriority,
      customTag: parseModelCustomTag(model.customTag),
      busy: model.busy === true,
      moreModel: model.moreModel === true,
      accessible: false,
    }];
  });
}

export function mapPricingCatalogToPublicServerModels(
  catalog: PricingCatalogResponse,
): Model[] {
  return mapPricingCatalogTextModelsToServerModels(
    Array.isArray(catalog.textModels) ? catalog.textModels : [],
  );
}

export function mapAvailableServerModelsToModels(
  models: AvailableServerModelEntry[],
): Model[] {
  return models.map(model => {
    const thinkingConfig = model.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;
    const requestCapabilities = parseLobsterAIRequestCapabilities(model.requestCapabilities);
    return {
      id: model.modelId,
      presetId: parseModelPresetId(model.presetId) ?? undefined,
      name: model.modelName,
      provider: model.provider,
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      serverApiFormat: model.apiFormat,
      runtimeProfile: model.runtimeProfile,
      supportsImage: model.supportsImage ?? false,
      supportsVideo: model.supportsVideo ?? false,
      supportsThinking: model.supportsThinking ?? false,
      thinkingConfig,
      requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: model.contextWindow,
      contextWindowOptions: parseContextWindowOptions(model.contextWindowOptions),
      maxTokens: model.maxTokens,
      explicitContextCache: model.explicitContextCache ?? false,
      description: model.description,
      costMultiplier: model.costMultiplier,
      limitedFree: model.limitedFree,
      limitedFreeActive: model.limitedFreeActive,
      limitedFreeStartAt: model.limitedFreeStartAt,
      limitedFreeEndAt: model.limitedFreeEndAt,
      subscriptionPriority: model.subscriptionPriority,
      customTag: parseModelCustomTag(model.customTag),
      busy: model.busy === true,
      moreModel: model.moreModel === true,
      accessible: model.busy !== true && (model.accessible ?? true),
      restrictionHint: model.restrictionHint ?? undefined,
    };
  });
}

/**
 * Backoff between server model load attempts. A single transient failure
 * (offline at launch, token refresh hiccup, server blip) must not leave the
 * plan model group empty until the next app launch.
 */
const SERVER_MODEL_LOAD_RETRY_DELAYS_MS = [1_000, 3_000, 8_000] as const;

const ServerModelLoadOutcome = {
  Loaded: 'loaded',
  Retryable: 'retryable',
  Abandoned: 'abandoned',
} as const;
type ServerModelLoadOutcome = typeof ServerModelLoadOutcome[keyof typeof ServerModelLoadOutcome];

class AuthService {
  private authRestoreGeneration = 0;
  private pendingAuthRestore: {
    requestSnapshot: AuthAccountRequestSnapshot;
    promise: Promise<AuthStateRefreshResult>;
  } | null = null;
  private readonly recovery = new AuthRecovery({
    recover: async () => {
      const generation = this.authRestoreGeneration;
      // An online signal can arrive before the offline startup request settles.
      // Re-evaluate its result, then issue a fresh request if it failed.
      await this.pendingAuthRestore?.promise;
      if (generation !== this.authRestoreGeneration) return;
      if (this.needsAuthRestore()) {
        await this.refreshAuthState({ clearOnFailure: true });
      } else if (store.getState().auth.isLoggedIn) {
        await this.checkQuota();
      } else {
        await this.loadPublicPricingCatalogModels();
      }
    },
    shouldRetry: () => this.needsAuthRestore(),
    onError: error => writeAuthRendererLog('warn', 'account recovery failed', error),
  });
  private unsubCallback: (() => void) | null = null;
  private unsubAccessStateChanged: (() => void) | null = null;
  private unsubLifecycleEvent: (() => void) | null = null;
  private unsubQuotaChanged: (() => void) | null = null;
  private unsubCreditsActivity: (() => void) | null = null;
  private unsubSessionChanged: (() => void) | null = null;
  private unsubEnterpriseContextInvalidated: (() => void) | null = null;
  private unsubWindowState: (() => void) | null = null;
  private readonly handleDocumentVisibilityChange = () => {
    this.creditsRefreshScheduler.handleVisibilityChange();
  };
  private readonly creditsRefreshScheduler = new CreditsRefreshScheduler({
    canRefresh: () => {
      const auth = store.getState().auth;
      return auth.isLoggedIn && Boolean(auth.ownerAccountKey);
    },
    refresh: () => this.refreshCreditsBalance(),
    onError: error => writeAuthRendererLog('warn', 'lightweight credits refresh failed', error),
  });
  private pendingQuotaCheck: {
    requestSnapshot: AuthAccountRequestSnapshot;
    promise: Promise<AuthQuotaCheckResult>;
  } | null = null;
  private pendingServerModelLoad: {
    requestSnapshot: AuthAccountRequestSnapshot;
    promise: Promise<boolean>;
  } | null = null;
  private serverModelLoadSequence = 0;
  private quotaRefreshSequence = 0;
  private lastRefreshTime = 0;
  private loginAttemptSequence = 0;
  private switchLoginAttempt: number | null = null;
  private lastResolvedLoginUrl: { lookupUrl: string; value: string } | null = null;
  private unsubBrowserLoginCompletion: (() => void) | null = null;
  private enterpriseQuotaBoundaryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTriggeredEnterpriseQuotaBoundary = '';

  private applyAuthenticatedState(
    user: UserProfile,
    quota: UserQuota | null | undefined,
    purchaseOffer: LowCreditPurchaseOffer | null | undefined,
    enterpriseContext: EnterpriseAccountContext | null | undefined,
  ): void {
    const isEnterpriseAccount = (
      user.accountMode === EnterpriseAccountMode.Enterprise
      || quota?.accountMode === EnterpriseAccountMode.Enterprise
      || quota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
    );
    const hasMismatchedEnterpriseId = (
      enterpriseContext !== null
      && enterpriseContext !== undefined
      && typeof quota?.enterpriseId === 'number'
      && quota.enterpriseId !== enterpriseContext.enterpriseId
    );
    const ownerAccountKey = createAccountOwnerKey({
      user,
      enterpriseId: enterpriseContext?.enterpriseId,
    });
    if (
      !ownerAccountKey
      || (isEnterpriseAccount && !enterpriseContext)
      || hasMismatchedEnterpriseId
    ) {
      this.clearAuthenticatedAccountState();
      throw new Error('Authenticated account context is missing or inconsistent');
    }
    if (store.getState().auth.ownerAccountKey !== ownerAccountKey) {
      this.creditsRefreshScheduler.reset();
      store.dispatch(clearMediaAccountState());
      // Only drop the current list when the account actually changed. Clearing
      // on every refresh turns a failed reload into an empty plan model group,
      // while setServerModels replaces the list atomically on success.
      store.dispatch(clearServerModels());
    }
    this.quotaRefreshSequence += 1;
    store.dispatch(setLoggedIn({
      user,
      quota: quota ?? null,
      purchaseOffer: purchaseOffer ?? null,
      ownerAccountKey,
    }));
    const publishingRecoveryAuthSnapshot = {
      ownerAccountKey,
      accountMode: quota?.accountMode
        ?? user.accountMode
        ?? (isEnterpriseAccount
          ? EnterpriseAccountMode.Enterprise
          : EnterpriseAccountMode.Personal),
      subscriptionStatus: quota?.subscriptionStatus,
    };
    void reportPendingPublishingSubscriptionObserved(publishingRecoveryAuthSnapshot);
    observePublishingSubscriptionRecoveryAuthSnapshot(publishingRecoveryAuthSnapshot);
    const context = applyEnterpriseAccountContext(enterpriseContext);
    this.scheduleEnterpriseQuotaBoundary(context);
    if (context) {
      store.dispatch(clearProfileSummary());
    }
  }

  private clearAuthenticatedAccountState(): void {
    this.cancelAuthRecovery();
    this.creditsRefreshScheduler.reset();
    this.clearEnterpriseQuotaBoundaryTimer();
    clearPendingPublishingConversionAttribution();
    observePublishingSubscriptionRecoveryAuthSnapshot({
      ownerAccountKey: null,
      accountMode: null,
      subscriptionStatus: null,
    });
    store.dispatch(setLoggedOut());
    applyEnterpriseAccountContext(null);
    store.dispatch(clearServerModels());
    store.dispatch(clearMediaAccountState());
    // Like every other signed-out path, fall back to the public catalog so the
    // selector keeps showing the plan models instead of going empty.
    void this.loadPublicPricingCatalogModels();
  }

  async loadAccessState(): Promise<AuthAccessState | null> {
    if (typeof window.electron?.auth?.getAccessState !== 'function') {
      return null;
    }
    const state = await window.electron.auth.getAccessState();
    store.dispatch(setAuthAccessState(state));
    return state;
  }

  /**
   * Initialize: try to restore login state from persisted token.
   */
  async init() {
    // Clean up any existing listeners to prevent stacking on repeated init()
    this.destroy();

    store.dispatch(setAuthLoading(true));

    // Listen for OAuth callback from protocol handler
    this.unsubCallback = window.electron.auth.onCallback(async ({ code }) => {
      await this.handleCallback(code);
    });
    this.unsubAccessStateChanged = window.electron.auth.onAccessStateChanged?.(nextState => {
      store.dispatch(setAuthAccessState(nextState));
    }) ?? null;
    this.unsubSessionChanged = window.electron.auth.onSessionChanged(event => {
      void this.handleSessionChanged(event);
    });
    this.unsubLifecycleEvent = window.electron.auth.onLifecycleEvent(reportAuthLifecycleEvent);
    this.unsubEnterpriseContextInvalidated = window.electron.enterpriseAccount.onContextInvalidated(() => {
      this.clearAuthenticatedAccountState();
      writeAuthRendererLog(
        'warn',
        'Enterprise account context was invalidated by the server; account-scoped media state was cleared',
      );
    });

    try {
      const pendingCode = await window.electron.auth.getPendingCallback();
      let handledPendingCode = false;
      if (pendingCode) {
        handledPendingCode = await this.handleCallback(pendingCode);
      }
      if (!handledPendingCode) {
        const hydratedViaSnapshot = await this.tryHydrateFromCachedSnapshot();
        if (hydratedViaSnapshot === CachedAuthHydrationResult.AuthenticatedPendingRefresh) {
          void this.refreshAuthState({
            clearOnFailure: true,
            reportLifecycle: true,
          });
        } else if (hydratedViaSnapshot === CachedAuthHydrationResult.FallbackBlocking) {
          await this.refreshAuthState({
            clearOnFailure: true,
            reportLifecycle: true,
          });
        }
      }
    } catch {
      store.dispatch(setAuthTemporarilyUnavailable({ hasCredentials: false }));
      reportAuthLifecycleEvent({
        eventType: AuthLifecycleEventType.Restore,
        outcome: AuthSessionStatus.TemporarilyUnavailable,
      });
      void this.loadPublicPricingCatalogModels();
      this.recovery.schedule();
    }

    // Listen for quota changes (e.g. after cowork session using server model)
    this.unsubQuotaChanged = window.electron.auth.onQuotaChanged(() => {
      this.creditsRefreshScheduler.cancelPending();
      void this.recoverAccount();
    });
    this.unsubCreditsActivity = window.electron.auth.onCreditsActivity?.(() => {
      this.creditsRefreshScheduler.notifyActivity();
    }) ?? null;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleDocumentVisibilityChange);
    }

    // Refresh quota and models when Electron window gains focus — user may have purchased on portal
    this.unsubWindowState = window.electron.window.onStateChanged((state) => {
      if (state.isFocused && browserLoginSession.isActive()) {
        writeAuthRendererLog('debug', 'skipping focus refresh during browser login');
        return;
      }
      if (state.isFocused && this.needsAuthRestore()) {
        void this.recoverAccount();
        return;
      }
      if (state.isFocused && store.getState().auth.isLoggedIn) {
        const now = Date.now();
        const forcePublishingRecoveryRefresh =
          consumePublishingSubscriptionRecoveryFocusRefresh(
            store.getState().auth.ownerAccountKey,
          );
        const enterpriseContext = store.getState().enterpriseAccount.context;
        const periodEnd = enterpriseContext?.memberQuota.periodEndExclusive
          ? Date.parse(enterpriseContext.memberQuota.periodEndExclusive)
          : Number.NaN;
        const quotaBoundaryReached = Number.isFinite(periodEnd) && now >= periodEnd;
        if (
          forcePublishingRecoveryRefresh
          || quotaBoundaryReached
          || store.getState().auth.purchaseOffer
          || now - this.lastRefreshTime > 30_000
        ) {
          this.lastRefreshTime = now;
          void this.recoverAccount();
        }
      } else if (
        state.isFocused
        && !store.getState().model.availableModels.some(model => model.isServerModel)
      ) {
        // Logged out with no plan models: the public catalog load and its
        // retries failed, and only an OS "online" event would retry it again.
        const now = Date.now();
        if (now - this.lastRefreshTime > 30_000) {
          this.lastRefreshTime = now;
          void this.recoverAccount();
        }
      }
    });
  }

  /**
   * Initiate login (opens system browser).
   */
  async login(options?: { switchAccount: boolean }): Promise<AuthLoginResult> {
    const replacesAttempt = browserLoginSession.getSnapshot() !== null || browserLoginSession.isCancelled();
    const attemptId = ++this.loginAttemptSequence;
    this.switchLoginAttempt = options?.switchAccount ? attemptId : null;
    writeAuthRendererLog('info', `login attempt ${attemptId} started`);
    browserLoginSession.start();

    try {
      if (replacesAttempt) await window.electron.auth.cancelLogin();
      const loginUrl = await this.fetchLoginUrl();
      if (attemptId !== this.loginAttemptSequence) {
        return { success: false, reason: AuthLoginFailureReason.Cancelled };
      }
      const result = await window.electron.auth.login(options?.switchAccount
        ? appendLoginParams(loginUrl, { loginIntent: EnterpriseAccountMode.Enterprise })
        : loginUrl);
      // A newer click owns the session; this result only matters to its caller.
      const isLatestAttempt = attemptId === this.loginAttemptSequence;
      if (result.success) {
        writeAuthRendererLog('info', `login attempt ${attemptId} handed off to the system browser`);
        if (isLatestAttempt && browserLoginSession.getSnapshot()?.status === BrowserLoginStatus.Opening) {
          browserLoginSession.handOff(result.redirectUrl ?? null);
          // During a switch the previous identity stays signed in until the callback succeeds.
          if (!options?.switchAccount) this.clearBrowserLoginSessionOnLogin();
        }
      } else {
        writeAuthRendererLog(
          'warn',
          `login attempt ${attemptId} could not open the system browser reason=${result.reason ?? 'unknown'}`,
        );
        if (isLatestAttempt && browserLoginSession.getSnapshot()?.status === BrowserLoginStatus.Opening) {
          browserLoginSession.fail(result.redirectUrl ?? null);
        }
      }
      return result;
    } catch (error) {
      writeAuthRendererLog('warn', `login attempt ${attemptId} failed before browser handoff`, error);
      if (attemptId === this.loginAttemptSequence) browserLoginSession.fail(null);
      throw error;
    }
  }

  cancelPendingSwitchLogin(): void {
    if (this.switchLoginAttempt === this.loginAttemptSequence
        && browserLoginSession.getSnapshot()?.status !== BrowserLoginStatus.Verifying) {
      void this.cancelLogin();
    }
  }

  async cancelLogin(): Promise<void> {
    const switching = this.switchLoginAttempt === this.loginAttemptSequence;
    this.switchLoginAttempt = null;
    this.loginAttemptSequence += 1;
    if (!switching) {
      this.cancelAuthRecovery();
      store.dispatch(invalidateAuthAccountContext());
    }
    this.unsubBrowserLoginCompletion?.();
    this.unsubBrowserLoginCompletion = null;
    browserLoginSession.cancel();
    try {
      await window.electron.auth.cancelLogin();
    } catch (error) {
      writeAuthRendererLog('warn', 'failed to cancel browser login in the main process', error);
    }
  }

  /** Ends the visible login wait once the account is signed in, by any path. */
  private clearBrowserLoginSessionOnLogin(): void {
    this.unsubBrowserLoginCompletion?.();
    if (store.getState().auth.isLoggedIn) {
      this.unsubBrowserLoginCompletion = null;
      browserLoginSession.clear();
      return;
    }
    const unsubscribe = store.subscribe(() => {
      if (!store.getState().auth.isLoggedIn) return;
      unsubscribe();
      if (this.unsubBrowserLoginCompletion === unsubscribe) this.unsubBrowserLoginCompletion = null;
      browserLoginSession.clear();
    });
    this.unsubBrowserLoginCompletion = unsubscribe;
  }

  /**
   * Fetch login URL from overmind, fallback to Portal login page.
   *
   * The lookup is capped: the browser cannot open until it settles, and on a
   * flaky network it can take many seconds while the login button shows no
   * progress at all.
   */
  private async fetchLoginUrl(): Promise<string> {
    const { getLoginOvermindUrl, getPortalLoginUrl } = await import('./endpoints');
    const lookupUrl = getLoginOvermindUrl();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resolved = await Promise.race([
      this.lookupLoginUrl(lookupUrl),
      new Promise<typeof LOGIN_URL_LOOKUP_TIMED_OUT>(resolve => {
        timer = setTimeout(() => resolve(LOGIN_URL_LOOKUP_TIMED_OUT), LOGIN_URL_LOOKUP_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);

    if (typeof resolved === 'string') return resolved;
    if (resolved === LOGIN_URL_LOOKUP_TIMED_OUT) {
      writeAuthRendererLog('warn', `login URL lookup did not finish within ${LOGIN_URL_LOOKUP_TIMEOUT_MS}ms`);
    }
    if (this.lastResolvedLoginUrl?.lookupUrl === lookupUrl) {
      writeAuthRendererLog('info', 'using the last resolved login URL');
      return this.lastResolvedLoginUrl.value;
    }
    // Fallback: use Portal login page directly
    writeAuthRendererLog('info', 'using fallback portal login URL');
    return getPortalLoginUrl();
  }

  private async lookupLoginUrl(lookupUrl: string): Promise<string | null> {
    try {
      const response = await window.electron.api.fetch({
        url: lookupUrl,
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (response.ok && typeof response.data === 'object' && response.data !== null) {
        const value = (response.data as any)?.data?.value;
        if (typeof value === 'string' && value.trim()) {
          writeAuthRendererLog('debug', 'resolved login URL from overmind');
          // Kept for later attempts whose lookup times out.
          this.lastResolvedLoginUrl = { lookupUrl, value: value.trim() };
          return value.trim();
        }
      }
    } catch (e) {
      writeAuthRendererLog('warn', 'failed to resolve login URL from overmind', e);
    }
    return null;
  }

  async exchangeSwitchTicket(code: string, enterpriseId: number | null): Promise<boolean> {
    this.loginAttemptSequence += 1;
    this.switchLoginAttempt = null;
    browserLoginSession.clear();
    return this.handleCallback(code, { browser: false, enterpriseId });
  }

  async handleCallback(code: string, target?: AccountSwitchRequest): Promise<boolean> {
    if (browserLoginSession.isCancelled()) return false;
    const attemptId = this.loginAttemptSequence;
    browserLoginSession.verify();
    writeAuthRendererLog('info', 'received login callback; starting token exchange');
    try {
      const switchTarget = target ?? (this.switchLoginAttempt === attemptId ? { browser: true } as const : undefined);
      const result = switchTarget
        ? await window.electron.auth.exchange(code, switchTarget)
        : await window.electron.auth.exchange(code);
      if (attemptId !== this.loginAttemptSequence || browserLoginSession.isCancelled()) return false;
      if (result.success && result.user) {
        writeAuthRendererLog('info', 'login callback exchange succeeded');
        this.cancelAuthRecovery();
        // The first login advances the generation in setLoggedIn. Reauthorizing an
        // already-signed-in account also invalidates responses from before the callback.
        if (store.getState().auth.ownerAccountKey !== null) store.dispatch(invalidateAuthAccountContext());
        store.dispatch(clearMediaAccountState());
        this.applyAuthenticatedState(
          result.user,
          result.quota,
          result.purchaseOffer,
          result.enterpriseContext,
        );
        this.switchLoginAttempt = null;
        browserLoginSession.clear();
        if (switchTarget) {
          writeAuthRendererLog('info', 'account switch applied');
          try {
            const name = result.enterpriseContext?.enterpriseName ?? i18nService.t('accountSwitchPersonal');
            window.dispatchEvent(new CustomEvent('app:showToast', {
              detail: i18nService.t('accountSwitchSuccess').replace('{name}', () => name),
            }));
          } catch {
            writeAuthRendererLog('warn', 'account switch notification unavailable');
          }
        }
        await this.loadServerModels();
        void this.refreshQuota({ refreshProfileSummary: true });
        return true;
      }
      writeAuthRendererLog('warn', 'login callback exchange was rejected');
    } catch (e) {
      writeAuthRendererLog('warn', 'login callback exchange failed', e);
    }
    if (attemptId === this.loginAttemptSequence && !browserLoginSession.isCancelled()) {
      if (target) browserLoginSession.clear();
      else browserLoginSession.verificationFailed();
    }
    return false;
  }

  /**
   * Refresh the full auth snapshot from persisted tokens.
   */
  async refreshAuthState(
    options: {
      clearOnFailure?: boolean;
      reportLifecycle?: boolean;
    } = {},
  ): Promise<AuthStateRefreshResult> {
    const authStateAtStart = store.getState().auth;
    if (
      this.pendingAuthRestore
      && isAuthAccountRequestCurrent(this.pendingAuthRestore.requestSnapshot, authStateAtStart)
    ) {
      return this.pendingAuthRestore.promise;
    }
    const generation = this.authRestoreGeneration;
    const isCurrent = () => generation === this.authRestoreGeneration
      && isAuthAccountRequestCurrent(authStateAtStart, store.getState().auth);
    const promise = this.performAuthStateRefresh(options, isCurrent).finally(() => {
      if (this.pendingAuthRestore?.promise === promise) this.pendingAuthRestore = null;
      if (generation === this.authRestoreGeneration) this.recovery.schedule();
    });
    this.pendingAuthRestore = { requestSnapshot: authStateAtStart, promise };
    return promise;
  }

  private async performAuthStateRefresh(
    options: { clearOnFailure?: boolean; reportLifecycle?: boolean },
    isCurrent: () => boolean,
  ): Promise<AuthStateRefreshResult> {
    try {
      const result = await window.electron.auth.getUser();
      if (!isCurrent()) {
        writeAuthRendererLog(
          'debug',
          'discarded stale auth restoration response after auth state changed',
        );
        const current = store.getState().auth;
        return {
          isLoggedIn: current.isLoggedIn,
          user: current.user,
          quota: current.quota,
          enterpriseContext: store.getState().enterpriseAccount.context,
        };
      }
      if (result.success && result.user) {
        const enterpriseContext = result.enterpriseContext === undefined
          ? await refreshEnterpriseAccountContext({
            shouldApply: isCurrent,
          })
          : result.enterpriseContext;
        if (!isCurrent()) {
          writeAuthRendererLog(
            'debug',
            'discarded stale auth restoration response after enterprise context refresh',
          );
          const current = store.getState().auth;
          return {
            isLoggedIn: current.isLoggedIn,
            user: current.user,
            quota: current.quota,
            enterpriseContext: store.getState().enterpriseAccount.context,
          };
        }
        this.applyAuthenticatedState(result.user, result.quota, result.purchaseOffer, enterpriseContext);
        await this.loadServerModels();
        void this.fetchProfileSummary();
        if (options.reportLifecycle) {
          reportAuthLifecycleEvent({
            eventType: AuthLifecycleEventType.Restore,
            outcome: AuthSessionStatus.Authenticated,
          });
        }
        return {
          isLoggedIn: true,
          user: result.user,
          quota: result.quota ?? null,
          enterpriseContext: enterpriseContext ?? null,
        };
      }

      const status = result.status ?? (
        result.hasCredentials
          ? AuthSessionStatus.TemporarilyUnavailable
          : AuthSessionStatus.Unauthenticated
      );
      if (options.reportLifecycle) {
        reportAuthLifecycleEvent({
          eventType: AuthLifecycleEventType.Restore,
          outcome: status,
        });
      }

      if (status === AuthSessionStatus.TemporarilyUnavailable) {
        store.dispatch(setAuthTemporarilyUnavailable({
          hasCredentials: result.hasCredentials === true,
          cachedUser: result.cachedUser ?? null,
        }));
      } else if (status === AuthSessionStatus.Expired) {
        await this.applyLoggedOutState(true);
      } else if (options.clearOnFailure) {
        await this.applyLoggedOutState(false);
      }
    } catch {
      if (isCurrent()) {
        store.dispatch(setAuthTemporarilyUnavailable({
          hasCredentials: store.getState().auth.isLoggedIn,
        }));
        void this.loadPublicPricingCatalogModels();
        if (options.reportLifecycle) {
          reportAuthLifecycleEvent({
            eventType: AuthLifecycleEventType.Restore,
            outcome: AuthSessionStatus.TemporarilyUnavailable,
          });
        }
      }
    }

    const current = store.getState().auth;
    return {
      isLoggedIn: current.isLoggedIn,
      user: current.user,
      quota: current.quota,
      enterpriseContext: store.getState().enterpriseAccount.context,
    };
  }

  /**
   * Logout.
   */
  async logout() {
    this.cancelAuthRecovery();
    clearPendingPublishingConversionAttribution();
    await window.electron.auth.logout();
    await this.applyLoggedOutState(false);
  }

  /**
   * Refresh quota information.
   */
  async refreshQuota(options: RefreshQuotaOptions = {}): Promise<boolean> {
    const authStateAtStart = store.getState().auth;
    if (
      !authStateAtStart.isLoggedIn
      || !authStateAtStart.user
      || !authStateAtStart.ownerAccountKey
    ) {
      return false;
    }
    const refreshSequence = ++this.quotaRefreshSequence;
    const isCurrentRefresh = () => (
      refreshSequence === this.quotaRefreshSequence
      && isAuthAccountRequestCurrent(authStateAtStart, store.getState().auth)
    );
    try {
      const result = await window.electron.auth.getQuota();
      if (!isCurrentRefresh()) {
        writeAuthRendererLog('debug', 'discarded stale quota response after auth state changed');
        return false;
      }
      if (result.success) {
        let profileSummary: ProfileSummary | null = null;
        const isEnterpriseAccount = (
          result.enterpriseContext
          || result.quota?.accountMode === EnterpriseAccountMode.Enterprise
          || result.quota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
          || authStateAtStart.user.accountMode === EnterpriseAccountMode.Enterprise
        );
        if (
          !isEnterpriseAccount
          && (options.refreshProfileSummary || !getCreditQuotaSnapshot(result.purchaseOffer))
        ) {
          try {
            const summaryResult = await window.electron.auth.getProfileSummary();
            if (summaryResult.success && summaryResult.data) profileSummary = summaryResult.data;
          } catch (error) {
            writeAuthRendererLog('warn', 'credit balance fallback refresh failed', error);
          }
        }
        if (!isCurrentRefresh()) {
          writeAuthRendererLog('debug', 'discarded stale quota response after balance refresh');
          return false;
        }
        const currentAuthState = store.getState().auth;
        if (result.quota) {
          store.dispatch(updateQuota(result.quota));
          const publishingRecoveryAuthSnapshot = {
            ownerAccountKey: currentAuthState.ownerAccountKey,
            accountMode: result.quota.accountMode
              ?? currentAuthState.user?.accountMode
              ?? EnterpriseAccountMode.Personal,
            subscriptionStatus: result.quota.subscriptionStatus,
          };
          void reportPendingPublishingSubscriptionObserved(publishingRecoveryAuthSnapshot);
          observePublishingSubscriptionRecoveryAuthSnapshot(publishingRecoveryAuthSnapshot);
        }
        store.dispatch(updatePurchaseOffer({
          purchaseOffer: result.purchaseOffer ?? null,
          profileSummary,
        }));
        if (result.enterpriseContext !== undefined) {
          const context = applyEnterpriseAccountContext(result.enterpriseContext);
          this.scheduleEnterpriseQuotaBoundary(context);
        }
        if (profileSummary || result.enterpriseContext) {
          this.creditsRefreshScheduler.markSynced();
        }
        return true;
      }
      return false;
    } catch (error) {
      writeAuthRendererLog('warn', 'quota refresh failed', error);
      return false;
    }
  }

  async checkQuota(): Promise<AuthQuotaCheckResult> {
    const requestSnapshot = store.getState().auth;
    if (
      this.pendingQuotaCheck
      && isAuthAccountRequestCurrent(
        this.pendingQuotaCheck.requestSnapshot,
        requestSnapshot,
      )
    ) {
      writeAuthRendererLog('debug', 'joining the in-flight quota check');
      return this.pendingQuotaCheck.promise;
    }

    const check = this.performQuotaCheck(requestSnapshot);
    this.pendingQuotaCheck = { requestSnapshot, promise: check };
    try {
      return await check;
    } finally {
      if (this.pendingQuotaCheck?.promise === check) {
        this.pendingQuotaCheck = null;
      }
    }
  }

  private async performQuotaCheck(
    requestSnapshot: AuthAccountRequestSnapshot,
  ): Promise<AuthQuotaCheckResult> {
    writeAuthRendererLog('debug', 'quota check started');
    try {
      // The model list and the quota come from independent endpoints, so a
      // failing quota refresh must not block a plan model recovery.
      const [refreshed] = await Promise.all([
        this.refreshQuota({ refreshProfileSummary: true }),
        this.loadServerModels(),
      ]);
      if (!refreshed) {
        writeAuthRendererLog('warn', 'quota check could not refresh quota state');
        return {
          success: false,
          enterpriseQuotaAvailable: false,
        };
      }
      if (!isAuthAccountRequestCurrent(requestSnapshot, store.getState().auth)) {
        writeAuthRendererLog('debug', 'discarded quota check result after auth state changed');
        return {
          success: false,
          enterpriseQuotaAvailable: false,
        };
      }
      const enterpriseContext = store.getState().enterpriseAccount.context;
      const enterpriseQuotaAvailable = (
        !enterpriseContext
        || enterpriseContext.quotaStatus.available !== false
      );
      writeAuthRendererLog(
        'debug',
        `quota check completed (enterprise quota available: ${enterpriseQuotaAvailable})`,
      );
      return {
        success: true,
        enterpriseQuotaAvailable,
      };
    } catch (error) {
      writeAuthRendererLog('warn', 'quota check failed unexpectedly', error);
      return {
        success: false,
        enterpriseQuotaAvailable: false,
      };
    }
  }

  /**
   * Fetch profile summary (credits breakdown).
   */
  async fetchProfileSummary(): Promise<void> {
    const succeeded = await this.performProfileSummaryFetch();
    if (succeeded) {
      this.creditsRefreshScheduler.markSynced();
    }
  }

  private async performProfileSummaryFetch(): Promise<boolean> {
    if (store.getState().enterpriseAccount.context) {
      store.dispatch(clearProfileSummary());
      return false;
    }
    const authStateAtStart = store.getState().auth;
    if (
      !authStateAtStart.isLoggedIn
      || !authStateAtStart.ownerAccountKey
    ) {
      return false;
    }
    try {
      const result = await window.electron.auth.getProfileSummary();
      const currentAuthState = store.getState().auth;
      if (
        !isAuthAccountRequestCurrent(authStateAtStart, currentAuthState)
        || store.getState().enterpriseAccount.context
      ) {
        writeAuthRendererLog('debug', 'discarded stale profile summary response after auth state changed');
        return false;
      }
      if (result.success && result.data) {
        store.dispatch(setProfileSummary(result.data));
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Lightweight balance-only refresh used during active tasks and header hover,
   * avoiding the heavier quota + purchase-offer + server-models reload chain.
   */
  async refreshCreditsBalance(): Promise<boolean> {
    const authStateAtStart = store.getState().auth;
    if (
      !authStateAtStart.isLoggedIn
      || !authStateAtStart.ownerAccountKey
    ) {
      return false;
    }
    const isEnterpriseAccount = (
      store.getState().enterpriseAccount.context !== null
      || authStateAtStart.user?.accountMode === EnterpriseAccountMode.Enterprise
      || authStateAtStart.quota?.accountMode === EnterpriseAccountMode.Enterprise
      || authStateAtStart.quota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
    );
    if (isEnterpriseAccount) {
      const context = await refreshEnterpriseAccountContext({
        shouldApply: () => isAuthAccountRequestCurrent(authStateAtStart, store.getState().auth),
      });
      if (!isAuthAccountRequestCurrent(authStateAtStart, store.getState().auth)) {
        return false;
      }
      if (context) {
        this.scheduleEnterpriseQuotaBoundary(context);
        return true;
      }
      return false;
    }
    return this.performProfileSummaryFetch();
  }

  acquireCreditsDisplaySurface(options?: { needsInitialLoad?: boolean }): () => void {
    return this.creditsRefreshScheduler.acquireSurface(options);
  }

  requestCreditsRefresh(
    reason: CreditsRefreshReason = CreditsRefreshReason.Manual,
  ): Promise<boolean> {
    return this.creditsRefreshScheduler.requestRefresh(reason);
  }

  isCreditsRefreshing(): boolean {
    return this.creditsRefreshScheduler.isRefreshing();
  }

  subscribeCreditsRefreshing(listener: (refreshing: boolean) => void): () => void {
    return this.creditsRefreshScheduler.subscribeRefreshing(listener);
  }

  async claimCreditsFinalReward(campaignCode: string) {
    const result = await window.electron.auth.claimCreditsFinalReward(campaignCode);
    if (!result.success || !result.data) {
      throw new Error(result.error || 'Claim failed');
    }
    await this.refreshQuota({ refreshProfileSummary: true });
    return result.data;
  }

  /**
   * Get current access token (for proxy API calls).
   */
  async getAccessToken(): Promise<string | null> {
    try {
      return await window.electron.auth.getAccessToken();
    } catch {
      return null;
    }
  }

  destroy() {
    this.cancelAuthRecovery();
    this.creditsRefreshScheduler.reset();
    this.pendingQuotaCheck = null;
    this.pendingServerModelLoad = null;
    this.serverModelLoadSequence += 1;
    this.clearEnterpriseQuotaBoundaryTimer();
    this.unsubCallback?.();
    this.unsubCallback = null;
    this.unsubAccessStateChanged?.();
    this.unsubAccessStateChanged = null;
    this.unsubLifecycleEvent?.();
    this.unsubLifecycleEvent = null;
    this.unsubQuotaChanged?.();
    this.unsubQuotaChanged = null;
    this.unsubCreditsActivity?.();
    this.unsubCreditsActivity = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleDocumentVisibilityChange);
    }
    this.unsubSessionChanged?.();
    this.unsubSessionChanged = null;
    this.unsubEnterpriseContextInvalidated?.();
    this.unsubEnterpriseContextInvalidated = null;
    this.unsubWindowState?.();
    this.unsubWindowState = null;
    this.lastResolvedLoginUrl = null;
    // The browser login session and its completion watch outlive a re-init:
    // init() calls destroy(), and the login page in the browser stays valid.
  }

  /** Sync secondary windows without registering another OAuth callback consumer. */
  async handleSessionChanged(event: AuthSessionChangedEvent): Promise<void> {
    if (event.status === AuthSessionStatus.TemporarilyUnavailable) return;
    this.cancelAuthRecovery();
    // Invalidate pending reads even when this window still appears signed out.
    store.dispatch(invalidateAuthAccountContext());
    if (event.status === AuthSessionStatus.Authenticated) {
      await this.refreshAuthState({ clearOnFailure: true });
      return;
    }
    if (event.status === AuthSessionStatus.Unauthenticated) {
      await this.applyLoggedOutState(false);
      return;
    }
    writeAuthRendererLog('warn', `login session expired (${event.reason})`);
    const cleanup = this.applyLoggedOutState(true);
    const toastKey = event.reason === AuthSessionChangeReason.EnterpriseMembershipRevoked
      ? 'coworkErrorEnterpriseMembershipRevoked'
      : 'coworkErrorLobsterAILoginExpired';
    window.dispatchEvent(new CustomEvent('app:showToast', {
      detail: i18nService.t(toastKey),
    }));
    await cleanup;
  }

  private async applyLoggedOutState(expired: boolean): Promise<void> {
    this.cancelAuthRecovery();
    this.creditsRefreshScheduler.reset();
    clearPendingPublishingConversionAttribution();
    observePublishingSubscriptionRecoveryAuthSnapshot({
      ownerAccountKey: null,
      accountMode: null,
      subscriptionStatus: null,
    });
    const targetStatus = expired
      ? AuthSessionStatus.Expired
      : AuthSessionStatus.Unauthenticated;
    const current = store.getState().auth;
    if (
      !current.isLoggedIn
      && !current.isLoading
      && current.sessionStatus === targetStatus
      && !store.getState().enterpriseAccount.context
    ) {
      return;
    }

    this.clearEnterpriseQuotaBoundaryTimer();
    store.dispatch(expired ? setAuthExpired() : setLoggedOut());
    applyEnterpriseAccountContext(null);
    store.dispatch(clearServerModels());
    store.dispatch(clearMediaAccountState());
    await this.loadPublicPricingCatalogModels();
  }

  private clearEnterpriseQuotaBoundaryTimer(): void {
    if (this.enterpriseQuotaBoundaryTimer !== null) {
      clearTimeout(this.enterpriseQuotaBoundaryTimer);
      this.enterpriseQuotaBoundaryTimer = null;
    }
  }

  private scheduleEnterpriseQuotaBoundary(
    context: EnterpriseAccountContext | null | undefined,
  ): void {
    this.clearEnterpriseQuotaBoundaryTimer();
    const endExclusive = context?.memberQuota.periodEndExclusive;
    const ownerAccountKey = store.getState().auth.ownerAccountKey;
    if (!context || !endExclusive || !ownerAccountKey) return;

    const boundary = Date.parse(endExclusive);
    if (!Number.isFinite(boundary)) return;
    const boundaryKey = `${ownerAccountKey}:${context.enterpriseId}:${endExclusive}`;
    const maxTimerDelay = 2_147_000_000;

    const fire = () => {
      this.enterpriseQuotaBoundaryTimer = null;
      const currentAuth = store.getState().auth;
      const currentContext = store.getState().enterpriseAccount.context;
      if (currentAuth.ownerAccountKey !== ownerAccountKey
        || currentContext?.enterpriseId !== context.enterpriseId) {
        return;
      }
      if (this.lastTriggeredEnterpriseQuotaBoundary === boundaryKey) return;
      this.lastTriggeredEnterpriseQuotaBoundary = boundaryKey;
      this.lastRefreshTime = Date.now();
      void this.checkQuota();
    };

    const arm = () => {
      const remaining = boundary - Date.now() + 1_000;
      if (remaining <= 0) {
        if (this.lastTriggeredEnterpriseQuotaBoundary !== boundaryKey) {
          this.enterpriseQuotaBoundaryTimer = setTimeout(fire, 0);
        }
        return;
      }
      if (remaining > maxTimerDelay) {
        this.enterpriseQuotaBoundaryTimer = setTimeout(arm, maxTimerDelay);
        return;
      }
      this.enterpriseQuotaBoundaryTimer = setTimeout(fire, remaining);
    };
    arm();
  }

  /**
   * Recover account data after connectivity changes or an explicit retry.
   */
  recoverAccount(): Promise<void> {
    return this.recovery.request();
  }

  private needsAuthRestore(): boolean {
    const auth = store.getState().auth;
    return auth.sessionStatus === AuthSessionStatus.TemporarilyUnavailable
      || (auth.isLoggedIn && (!auth.ownerAccountKey || !auth.user));
  }

  private cancelAuthRecovery(): void {
    this.authRestoreGeneration += 1;
    this.pendingAuthRestore = null;
    this.recovery.cancel();
  }

  /**
   * Re-fetch the plan model list after a recoverable outage (network restored,
   * manual refresh). When logged out it reloads the public catalog instead, so a
   * failed startup load does not leave the plan models missing for the session.
   */
  async refreshServerModels(): Promise<boolean> {
    return store.getState().auth.isLoggedIn
      ? this.loadServerModels()
      : this.loadPublicPricingCatalogModels();
  }

  /**
   * Load available models from server and dispatch to store.
   *
   * Resolves as soon as the first attempt settles so startup never waits on the
   * backoff, while remaining attempts continue in the background. Without those
   * retries a single failed attempt leaves the plan model group empty for the
   * whole app session, because nothing else re-runs this until the next launch.
   */
  private loadServerModels(): Promise<boolean> {
    const requestSnapshot = store.getState().auth;
    if (
      !requestSnapshot.isLoggedIn
      || !requestSnapshot.ownerAccountKey
    ) {
      return Promise.resolve(false);
    }
    return this.startServerModelLoad(requestSnapshot);
  }

  /**
   * Load the public pricing catalog so a logged-out user still sees the plan
   * models, locked until login, instead of an empty model selector. Same
   * first-attempt/background-retry contract as loadServerModels.
   */
  private loadPublicPricingCatalogModels(): Promise<boolean> {
    const requestSnapshot = store.getState().auth;
    if (requestSnapshot.isLoggedIn || requestSnapshot.ownerAccountKey) {
      return Promise.resolve(false);
    }
    return this.startServerModelLoad(requestSnapshot);
  }

  /**
   * Starts, or joins, the plan model load for one auth snapshot. A logged-in
   * snapshot loads the account's models and a logged-out one the public catalog;
   * the two never join each other because their snapshots differ.
   */
  private startServerModelLoad(requestSnapshot: AuthAccountRequestSnapshot): Promise<boolean> {
    if (
      this.pendingServerModelLoad
      && isAuthAccountRequestCurrent(
        this.pendingServerModelLoad.requestSnapshot,
        requestSnapshot,
      )
    ) {
      writeAuthRendererLog('debug', 'joining the in-flight server model load');
      return this.pendingServerModelLoad.promise;
    }

    let settleFirstAttempt!: (loaded: boolean) => void;
    const firstAttempt = new Promise<boolean>(resolve => {
      settleFirstAttempt = resolve;
    });
    this.pendingServerModelLoad = { requestSnapshot, promise: firstAttempt };
    void this.runServerModelLoad(requestSnapshot, settleFirstAttempt)
      .catch((error) => {
        writeAuthRendererLog('warn', 'server model load chain failed unexpectedly', error);
        settleFirstAttempt(false);
      })
      .finally(() => {
        if (this.pendingServerModelLoad?.promise === firstAttempt) {
          this.pendingServerModelLoad = null;
        }
      });
    return firstAttempt;
  }

  private async runServerModelLoad(
    requestSnapshot: AuthAccountRequestSnapshot,
    settleFirstAttempt: (loaded: boolean) => void,
  ): Promise<void> {
    const loadSequence = this.serverModelLoadSequence;
    const totalAttempts = SERVER_MODEL_LOAD_RETRY_DELAYS_MS.length + 1;
    const loadName = requestSnapshot.isLoggedIn ? 'server model load' : 'public catalog model load';
    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      store.dispatch(setServerModelLoadStatus(ServerModelLoadStatus.Loading));
      const outcome = requestSnapshot.isLoggedIn
        ? await this.requestServerModels(requestSnapshot)
        : await this.requestPublicPricingCatalogModels(requestSnapshot);
      // A failed request from a previous account must not overwrite the new
      // account's loading state (including failures thrown before a response).
      if (
        this.serverModelLoadSequence !== loadSequence
        || !isAuthAccountRequestCurrent(requestSnapshot, store.getState().auth)
      ) {
        settleFirstAttempt(false);
        return;
      }
      if (outcome === ServerModelLoadOutcome.Retryable) {
        store.dispatch(setServerModelLoadStatus(ServerModelLoadStatus.Error));
      }
      if (attempt === 1) {
        settleFirstAttempt(outcome === ServerModelLoadOutcome.Loaded);
      }
      if (outcome !== ServerModelLoadOutcome.Retryable) return;
      if (attempt === totalAttempts) break;

      const delayMs = SERVER_MODEL_LOAD_RETRY_DELAYS_MS[attempt - 1];
      writeAuthRendererLog(
        'debug',
        `retrying the ${loadName} in ${delayMs}ms (attempt ${attempt + 1}/${totalAttempts})`,
      );
      await new Promise<void>(resolve => { setTimeout(resolve, delayMs); });
      if (this.serverModelLoadSequence !== loadSequence) {
        writeAuthRendererLog('debug', 'abandoned the server model retry after the service restarted');
        return;
      }
      if (!isAuthAccountRequestCurrent(requestSnapshot, store.getState().auth)) {
        writeAuthRendererLog('debug', 'abandoned the server model retry after auth state changed');
        return;
      }
    }
    writeAuthRendererLog(
      'warn',
      `${loadName} failed after ${totalAttempts} attempts; `
      + 'plan models stay unavailable until the next refresh',
    );
  }

  private async applyLoadedServerModels(
    rawModels: Parameters<typeof mapAvailableServerModelsToModels>[0],
    account: AuthAccountRequestSnapshot,
  ): Promise<number | null> {
    // A pick made while the catalog was loading may already have cleared a legacy preset.
    const selectionsBeforeRead = store.getState().model.selectedModelByAgent;
    const preferences = await window.electron.modelPresets?.getPreferences().catch(() => null);
    const current = store.getState();
    if (!isAuthAccountRequestCurrent(account, current.auth)) return null;
    const serverModels = mapAvailableServerModelsToModels(rawModels);
    const presetModels = serverModels.filter(model => model.presetId);
    store.dispatch(setServerModels(serverModels));
    if (preferences?.success) {
      for (const [agentId, rawPreference] of Object.entries(preferences.data ?? {})) {
        // A more recent local selection also wins if it finished during the preference IPC.
        if (selectionsBeforeRead[agentId] !== current.model.selectedModelByAgent[agentId]) continue;
        const preference = parseModelPresetPreference(rawPreference);
        if (!preference) continue;
        const model = presetModels.find(item => item.presetId === preference.presetId && item.accessible !== false);
        if (model) {
          store.dispatch(setSelectedModel({
            agentId,
            model: { ...model, presetThinkingLevel: preference.thinkingLevel },
          }));
        }
      }
    }
    return serverModels.length;
  }

  /**
   * Hydrate a secondary renderer window (such as the desktop companion composer)
   * from the locally cached auth and server-model snapshot without emitting
   * startup lifecycle analytics or waiting on remote network requests.
   */
  async hydrateCachedSnapshot(): Promise<void> {
    if (store.getState().auth.ownerAccountKey !== null) return;
    await this.tryHydrateFromCachedSnapshot({
      reportLifecycle: false,
      applyUnauthenticated: false,
    });
  }

  /**
   * Stale-While-Revalidate startup hydration: reads locally persisted user,
   * quota, and server models in a few milliseconds so App can render the main
   * shell immediately without waiting on remote HTTPS round trips.
   */
  private async tryHydrateFromCachedSnapshot(options: {
    reportLifecycle?: boolean;
    applyUnauthenticated?: boolean;
  } = {}): Promise<CachedAuthHydrationResult> {
    const { reportLifecycle = true, applyUnauthenticated = true } = options;
    if (typeof window.electron?.auth?.getCachedSnapshot !== 'function') {
      return CachedAuthHydrationResult.FallbackBlocking;
    }
    const generationAtStart = this.authRestoreGeneration;
    const authStateAtStart = store.getState().auth;
    try {
      const snapshot = await window.electron.auth.getCachedSnapshot();
      if (
        this.authRestoreGeneration !== generationAtStart
        || !isAuthAccountRequestCurrent(authStateAtStart, store.getState().auth)
      ) {
        return CachedAuthHydrationResult.Aborted;
      }
      if (!snapshot?.success) {
        return CachedAuthHydrationResult.FallbackBlocking;
      }
      if (!snapshot.hasCredentials) {
        if (applyUnauthenticated) {
          await this.applyLoggedOutState(false);
        }
        if (reportLifecycle) {
          reportAuthLifecycleEvent({
            eventType: AuthLifecycleEventType.Restore,
            outcome: AuthSessionStatus.Unauthenticated,
          });
        }
        return CachedAuthHydrationResult.Unauthenticated;
      }
      const cachedUser = snapshot.cachedUser ?? null;
      const cachedQuota = snapshot.cachedQuota ?? null;
      const cachedEnterpriseContext = snapshot.cachedEnterpriseContext ?? null;
      if (cachedUser) {
        const isEnterpriseAccount = (
          cachedUser.accountMode === EnterpriseAccountMode.Enterprise
          || cachedQuota?.accountMode === EnterpriseAccountMode.Enterprise
          || cachedQuota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
        );
        const canHydrate = !isEnterpriseAccount || Boolean(cachedEnterpriseContext);
        if (canHydrate) {
          try {
            this.applyAuthenticatedState(
              cachedUser,
              cachedQuota,
              null,
              cachedEnterpriseContext,
            );
            if (Array.isArray(snapshot.cachedModels) && snapshot.cachedModels.length > 0) {
              const count = await this.applyLoadedServerModels(snapshot.cachedModels, store.getState().auth);
              if (count !== null) writeAuthRendererLog('debug', `hydrated ${count} cached server model(s) into renderer state`);
            }
          } catch (error) {
            writeAuthRendererLog('debug', 'skipped cached auth hydration due to incomplete context', error);
          }
        }
      }
      return CachedAuthHydrationResult.AuthenticatedPendingRefresh;
    } catch (error) {
      writeAuthRendererLog('debug', 'failed to read cached auth snapshot, falling back to live refresh', error);
      return CachedAuthHydrationResult.FallbackBlocking;
    }
  }

  private async requestServerModels(
    requestSnapshot: AuthAccountRequestSnapshot,
  ): Promise<ServerModelLoadOutcome> {
    try {
      const modelsResult = await window.electron.auth.getModels();
      if (!isAuthAccountRequestCurrent(requestSnapshot, store.getState().auth)) {
        writeAuthRendererLog('debug', 'discarded stale server model response after auth state changed');
        return ServerModelLoadOutcome.Abandoned;
      }
      if (modelsResult.success && Array.isArray(modelsResult.models)) {
        const count = await this.applyLoadedServerModels(modelsResult.models, requestSnapshot);
        if (count === null) return ServerModelLoadOutcome.Abandoned;
        writeAuthRendererLog(
          'debug',
          `loaded ${count} server model(s) into renderer state`,
        );
        return ServerModelLoadOutcome.Loaded;
      }
      writeAuthRendererLog('debug', 'server model load returned no models');
      return ServerModelLoadOutcome.Retryable;
    } catch (error) {
      writeAuthRendererLog('warn', 'failed to load server models', error);
      return ServerModelLoadOutcome.Retryable;
    }
  }

  private async requestPublicPricingCatalogModels(
    requestSnapshot: AuthAccountRequestSnapshot,
  ): Promise<ServerModelLoadOutcome> {
    try {
      const catalogResult = await window.electron.auth.getPricingCatalog();
      if (!isAuthAccountRequestCurrent(requestSnapshot, store.getState().auth)) {
        writeAuthRendererLog('debug', 'discarded stale public pricing catalog after auth state changed');
        return ServerModelLoadOutcome.Abandoned;
      }
      if (catalogResult.success && catalogResult.textModels) {
        const serverModels = mapPricingCatalogToPublicServerModels({
          textModels: catalogResult.textModels,
        });
        store.dispatch(setServerModels(serverModels));
        writeAuthRendererLog(
          'debug',
          `loaded ${serverModels.length} public catalog model(s) into renderer state`,
        );
        return ServerModelLoadOutcome.Loaded;
      }
      writeAuthRendererLog('debug', 'public pricing catalog load returned no models');
      return ServerModelLoadOutcome.Retryable;
    } catch (error) {
      // The main process already logs the request failure; the chain warns once
      // if every attempt fails.
      writeAuthRendererLog('debug', 'failed to load the public pricing catalog', error);
      return ServerModelLoadOutcome.Retryable;
    }
  }
}

export const authService = new AuthService();
