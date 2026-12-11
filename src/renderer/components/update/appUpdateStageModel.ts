import {
  type AppUpdateCompletedUpdate,
  type AppUpdateInfo,
  AppUpdateInstallStage,
  AppUpdateStatus,
  type ChangeLogEntry,
} from '../../../shared/appUpdate/constants';

export const InstallStepId = {
  Verify: 'verify',
  Replace: 'replace',
  Relaunch: 'relaunch',
} as const;

export type InstallStepId = typeof InstallStepId[keyof typeof InstallStepId];

export const InstallStepState = {
  Done: 'done',
  Active: 'active',
  Idle: 'idle',
} as const;

export type InstallStepState = typeof InstallStepState[keyof typeof InstallStepState];

export interface InstallStepDescriptor {
  id: InstallStepId;
  state: InstallStepState;
  labelKey: string;
}

export interface SplitReleaseNotesResult {
  headline: string | null;
  items: string[];
  totalCount: number;
  hasReleaseNotes: boolean;
}

export interface VersionTransition {
  from: string | null;
  to: string;
}

const normalizeVersion = (raw: string | null | undefined): string => {
  if (!raw) return '';
  return raw.trim().replace(/^v/i, '');
};

export const formatVersionTransition = (
  currentVersion: string | null | undefined,
  latestVersion: string | null | undefined,
): VersionTransition | null => {
  const latest = normalizeVersion(latestVersion);
  if (!latest) return null;

  const current = normalizeVersion(currentVersion);
  if (current && current !== latest) {
    return {
      from: `v${current}`,
      to: `v${latest}`,
    };
  }

  return {
    from: null,
    to: `v${latest}`,
  };
};

export const splitReleaseNotes = (
  entry: ChangeLogEntry | null | undefined,
): SplitReleaseNotesResult => {
  const rawHeadline = entry?.title?.trim() ?? '';
  const headline = rawHeadline.length > 0 ? rawHeadline : null;
  const cleanedItems = (entry?.content ?? [])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const totalCount = cleanedItems.length;
  const items = headline && cleanedItems[0] === headline
    ? cleanedItems.slice(1)
    : cleanedItems;

  return {
    headline,
    items,
    totalCount,
    hasReleaseNotes: headline !== null || items.length > 0,
  };
};

export const resolveInstallSteps = (
  status: AppUpdateStatus,
  installStage: AppUpdateInstallStage | null | undefined,
): InstallStepDescriptor[] => {
  if (
    status !== AppUpdateStatus.Installing
    || installStage === AppUpdateInstallStage.Verifying
  ) {
    return [
      {
        id: InstallStepId.Verify,
        state: InstallStepState.Active,
        labelKey: 'updateInstallStepVerifying',
      },
      {
        id: InstallStepId.Replace,
        state: InstallStepState.Idle,
        labelKey: 'updateInstallStepReplacingIdle',
      },
      {
        id: InstallStepId.Relaunch,
        state: InstallStepState.Idle,
        labelKey: 'updateInstallStepRelaunchingIdle',
      },
    ];
  }

  if (installStage === AppUpdateInstallStage.Relaunching) {
    return [
      {
        id: InstallStepId.Verify,
        state: InstallStepState.Done,
        labelKey: 'updateInstallStepVerified',
      },
      {
        id: InstallStepId.Replace,
        state: InstallStepState.Done,
        labelKey: 'updateInstallStepReplaced',
      },
      {
        id: InstallStepId.Relaunch,
        state: InstallStepState.Active,
        labelKey: 'updateInstallStepRelaunching',
      },
    ];
  }

  return [
    {
      id: InstallStepId.Verify,
      state: InstallStepState.Done,
      labelKey: 'updateInstallStepVerified',
    },
    {
      id: InstallStepId.Replace,
      state: InstallStepState.Active,
      labelKey: 'updateInstallStepReplacing',
    },
    {
      id: InstallStepId.Relaunch,
      state: InstallStepState.Idle,
      labelKey: 'updateInstallStepRelaunchingIdle',
    },
  ];
};

/**
 * Release notes worth showing in the post-restart "what's new" dialog, or null
 * when the completed update carried no notes for the given language (the app
 * then falls back to a plain "updated" toast).
 */
export const resolveWhatsNewInfo = (
  completed: AppUpdateCompletedUpdate | null | undefined,
  language: keyof AppUpdateInfo['changeLog'],
): AppUpdateInfo | null => {
  if (!completed?.version || !completed.info) return null;
  if (normalizeVersion(completed.info.latestVersion) !== normalizeVersion(completed.version)) {
    return null;
  }
  return splitReleaseNotes(completed.info.changeLog?.[language]).hasReleaseNotes
    ? completed.info
    : null;
};
