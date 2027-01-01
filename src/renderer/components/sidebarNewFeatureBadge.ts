import { RendererPreferenceKey } from '../../shared/store/constants';

export const SidebarNewFeatureBadge = {
  ExpertsDismissedVersionKey: RendererPreferenceKey.ExpertsBadge,
  // Bump this value in a release when the experts entry should show the badge again.
  ExpertsVersion: '2026-10-12',
  RemoteControlDismissedVersionKey: RendererPreferenceKey.RemoteControlBadge,
  // Bump this value in a release when the mobile connection entry should show the red dot again.
  RemoteControlVersion: '2026-12-10',
} as const;

export const isSidebarFeatureBadgeUnseen = (
  dismissedVersion: unknown,
  currentVersion: string,
): boolean => dismissedVersion !== currentVersion;

export const shouldShowRemoteControlNewBadge = ({
  featureEnabled,
  hideLogin,
  hasUnseenBadge,
}: {
  featureEnabled: boolean;
  hideLogin?: boolean;
  hasUnseenBadge: boolean;
}): boolean => featureEnabled && !hideLogin && hasUnseenBadge;

export const resolveRemoteControlTooltipKeys = (
  showGuideBadge: boolean,
): { titleKey: string; hintKey: string | null } => ({
  titleKey: 'remoteTitle',
  hintKey: showGuideBadge ? 'remoteDownloadGuideHint' : null,
});
