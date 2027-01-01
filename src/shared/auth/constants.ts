export const AuthIpcChannel = {
  AccessStateChanged: 'auth:accessStateChanged',
  Callback: 'auth:callback',
  CancelLogin: 'auth:cancelLogin',
  ClaimCreditsFinalReward: 'auth:claimCreditsFinalReward',
  CreditsActivity: 'auth:creditsActivity',
  Exchange: 'auth:exchange',
  GetAccessState: 'auth:getAccessState',
  GetActiveClientBanner: 'auth:getActiveClientBanner',
  GetActiveClientBanners: 'auth:getActiveClientBanners',
  GetCachedSnapshot: 'auth:getCachedSnapshot',
  GetClientBannerSnapshot: 'auth:getClientBannerSnapshot',
  GetModels: 'auth:getModels',
  GetPricingCatalog: 'auth:getPricingCatalog',
  GetProfileSummary: 'auth:getProfileSummary',
  GetPendingCallback: 'auth:getPendingCallback',
  GetQuota: 'auth:getQuota',
  GetUser: 'auth:getUser',
  HasAccessToken: 'auth:hasAccessToken',
  LifecycleEvent: 'auth:lifecycleEvent',
  Login: 'auth:login',
  Logout: 'auth:logout',
  QuotaChanged: 'auth:quotaChanged',
  RefreshToken: 'auth:refreshToken',
  SessionChanged: 'auth:sessionChanged',
} as const;

export type AuthIpcChannel = typeof AuthIpcChannel[keyof typeof AuthIpcChannel];

export const AuthLoginFailureReason = {
  Cancelled: 'cancelled',
  /** The OS rejected the request to open the default browser. */
  OpenFailed: 'open_failed',
  /** The OS request to open the browser did not return in time. */
  OpenTimedOut: 'open_timed_out',
} as const;

export type AuthLoginFailureReason = typeof AuthLoginFailureReason[keyof typeof AuthLoginFailureReason];

export interface AuthLoginResult {
  success: boolean;
  /**
   * The login page URL. On failure it is still set when one could be built,
   * so the user can open it in a browser by hand.
   */
  redirectUrl?: string;
  error?: string;
  reason?: AuthLoginFailureReason;
}

export const AuthSessionStatus = {
  Authenticated: 'authenticated',
  Expired: 'expired',
  TemporarilyUnavailable: 'temporarily_unavailable',
  Unauthenticated: 'unauthenticated',
} as const;

export type AuthSessionStatus = typeof AuthSessionStatus[keyof typeof AuthSessionStatus];

export const AuthSessionChangeReason = {
  EnterpriseMembershipRevoked: 'enterprise_membership_revoked',
  RefreshRejected: 'refresh_rejected',
  UserLogin: 'user_login',
  UserLogout: 'user_logout',
} as const;

export type AuthSessionChangeReason =
  typeof AuthSessionChangeReason[keyof typeof AuthSessionChangeReason];

export const AuthRefreshOutcome = {
  NoTokens: 'no_tokens',
  Success: 'success',
  TerminalFailure: 'terminal_failure',
  TransientFailure: 'transient_failure',
} as const;

export type AuthRefreshOutcome = typeof AuthRefreshOutcome[keyof typeof AuthRefreshOutcome];

export type AuthTokenRefreshResult = {
  outcome: AuthRefreshOutcome;
  accessToken?: string;
};

export type AuthRefreshResponse = {
  success: boolean;
  outcome?: AuthRefreshOutcome;
};

export const AuthRefreshFailureKind = {
  ContextChanged: 'context_changed',
  Http: 'http_error',
  InvalidResponse: 'invalid_response',
  Network: 'network',
  Rejected: 'rejected',
  Timeout: 'timeout',
} as const;

export type AuthRefreshFailureKind =
  typeof AuthRefreshFailureKind[keyof typeof AuthRefreshFailureKind];

export const AuthRefreshReason = {
  Manual: 'manual',
  OpenClawProxy: 'openclaw-proxy',
  Passive: 'passive',
  Proactive: 'proactive',
} as const;

export type AuthRefreshReason = typeof AuthRefreshReason[keyof typeof AuthRefreshReason];

export const AuthLifecycleEventType = {
  Restore: 'auth_restore',
  TerminalExpired: 'auth_terminal_expired',
  TokenRefresh: 'token_refresh',
} as const;

export type AuthLifecycleEventType =
  typeof AuthLifecycleEventType[keyof typeof AuthLifecycleEventType];

export type AuthLifecycleEvent =
  | {
      eventType: typeof AuthLifecycleEventType.TokenRefresh;
      outcome: AuthRefreshOutcome;
      reason: AuthRefreshReason;
      durationMs: number;
      failureKind?: AuthRefreshFailureKind;
      httpStatus?: number;
      errorCode?: number;
      joinedRequests: number;
    }
  | {
      eventType: typeof AuthLifecycleEventType.Restore;
      outcome: AuthSessionStatus;
    }
  | {
      eventType: typeof AuthLifecycleEventType.TerminalExpired;
      outcome: typeof AuthSessionStatus.Expired;
      reason: AuthSessionChangeReason;
    };

export type AuthSessionChangedEvent = {
  status: AuthSessionStatus;
  reason: AuthSessionChangeReason;
};

export const AuthSubscriptionStatus = {
  Unavailable: 'unavailable',
  Active: 'active',
  Enterprise: 'enterprise',
  Free: 'free',
} as const;

export type AuthSubscriptionStatus = typeof AuthSubscriptionStatus[keyof typeof AuthSubscriptionStatus];

export const AuthAccessPolicy = {
  LegacyOptional: 'legacy_optional',
  LoginRequired: 'login_required',
} as const;

export type AuthAccessPolicy = typeof AuthAccessPolicy[keyof typeof AuthAccessPolicy];

export const AuthAccessPolicyStoreKey = {
  Policy: 'auth_access_policy',
} as const;

export type AuthAccessPolicyStoreKey =
  typeof AuthAccessPolicyStoreKey[keyof typeof AuthAccessPolicyStoreKey];

export const AuthGateReason = {
  FirstRun: 'first_run',
  LoggedOut: 'logged_out',
  SessionExpired: 'session_expired',
} as const;

export type AuthGateReason = typeof AuthGateReason[keyof typeof AuthGateReason];

export const AuthGateErrorCode = {
  AuthRequired: 'AUTH_REQUIRED',
} as const;

export type AuthGateErrorCode = typeof AuthGateErrorCode[keyof typeof AuthGateErrorCode];

export interface AuthAccessState {
  policy: AuthAccessPolicy;
  loginRequired: boolean;
  blocked: boolean;
  reason: AuthGateReason | null;
}
