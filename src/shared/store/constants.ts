export const StoreIpc = {
  Get: 'store:get',
  Set: 'store:set',
  Remove: 'store:remove',
} as const;
export type StoreIpc = typeof StoreIpc[keyof typeof StoreIpc];

/** Existing preference keys shared by UI consumers and the main-process access policy. */
export const RendererPreferenceKey = {
  PrivacyAgreed: 'privacy_agreed',
  ProvidersExportKey: 'providers_export_key',
  PluginOrder: 'dsh.plugins.displayOrder',
  PluginInstallRegistry: 'dsh.plugins.installRegistry',
  AgentPresetSettings: 'dsh.plugins.agentPresetSettings',
  PluginDismissedRecoveryId: 'dsh.plugins.dismissedRecoveryId',
  UpdateCardCollapsedVersion: 'app_update_card.collapsed_version',
  LaunchAdState: 'client_launch_ad.state.v1',
  AgentSidebar: 'myAgentSidebar.state',
  ExpertsBadge: 'sidebar.expertsNewFeatureBadge.dismissedVersion',
  RemoteControlBadge: 'sidebar.remoteControlNewFeatureBadge.dismissedVersion',
} as const;

export const RendererPreferencePrefix = {
  LowCredit: 'low_credit_composer_float.v1.',
  PurchaseGuide: 'sidebar_purchase_guide.v1.',
  DailyCheckIn: 'daily_check_in_sidebar_dismissed.',
} as const;

export const bannerPreferencePrefix = (placement: string) => `client_sidebar_banner.${placement}.`;
export const bannerDismissKey = (placement: string) => `${bannerPreferencePrefix(placement)}dismissed_versions_v2`;
export const bannerScheduleKey = (placement: string) => `client_sidebar_banner.schedule.${placement}.v2`;
