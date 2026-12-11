import { describe, expect, test } from 'vitest';

import {
  AppUpdateInstallStage,
  AppUpdateStatus,
} from '../../../shared/appUpdate/constants';
import {
  formatVersionTransition,
  InstallStepId,
  InstallStepState,
  resolveInstallSteps,
  resolveWhatsNewInfo,
  splitReleaseNotes,
} from './appUpdateStageModel';

describe('formatVersionTransition', () => {
  test('returns from -> to when current and latest versions differ', () => {
    expect(formatVersionTransition('2026.12.01', '2026.12.10')).toEqual({
      from: 'v2026.12.01',
      to: 'v2026.12.10',
    });
  });

  test('normalizes leading v prefixes and omits from when versions match or current is missing', () => {
    expect(formatVersionTransition('v2026.12.10', 'V2026.12.10')).toEqual({
      from: null,
      to: 'v2026.12.10',
    });
    expect(formatVersionTransition(null, '2026.12.10')).toEqual({
      from: null,
      to: 'v2026.12.10',
    });
    expect(formatVersionTransition('2026.12.01', '   ')).toBeNull();
  });
});

describe('splitReleaseNotes', () => {
  test('extracts trimmed headline and filters blank items while preserving total count', () => {
    expect(
      splitReleaseNotes({
        title: '  全新上线手机 APP 并开源  ',
        content: ['  第一项更新 ', '', '   ', '第二项更新'],
      }),
    ).toEqual({
      headline: '全新上线手机 APP 并开源',
      items: ['第一项更新', '第二项更新'],
      totalCount: 2,
      hasReleaseNotes: true,
    });
  });

  test('deduplicates the first list item only when it matches the headline verbatim', () => {
    expect(
      splitReleaseNotes({
        title: '全新上线手机 APP 并开源',
        content: ['全新上线手机 APP 并开源', '上线云端同步'],
      }),
    ).toEqual({
      headline: '全新上线手机 APP 并开源',
      items: ['上线云端同步'],
      totalCount: 2,
      hasReleaseNotes: true,
    });
  });

  test('reports no release notes when both title and content are blank', () => {
    expect(splitReleaseNotes({ title: '  ', content: [' ', ''] })).toEqual({
      headline: null,
      items: [],
      totalCount: 0,
      hasReleaseNotes: false,
    });
    expect(splitReleaseNotes(undefined)).toEqual({
      headline: null,
      items: [],
      totalCount: 0,
      hasReleaseNotes: false,
    });
  });
});

describe('resolveInstallSteps', () => {
  test('marks verification active while waiting for installer launch or explicitly verifying', () => {
    expect(resolveInstallSteps(AppUpdateStatus.Ready, null)).toEqual([
      { id: InstallStepId.Verify, state: InstallStepState.Active, labelKey: 'updateInstallStepVerifying' },
      { id: InstallStepId.Replace, state: InstallStepState.Idle, labelKey: 'updateInstallStepReplacingIdle' },
      { id: InstallStepId.Relaunch, state: InstallStepState.Idle, labelKey: 'updateInstallStepRelaunchingIdle' },
    ]);

    expect(
      resolveInstallSteps(AppUpdateStatus.Installing, AppUpdateInstallStage.Verifying)[0].state,
    ).toBe(InstallStepState.Active);
  });

  test('marks replacing active during default installing stage', () => {
    expect(
      resolveInstallSteps(AppUpdateStatus.Installing, AppUpdateInstallStage.Installing),
    ).toEqual([
      { id: InstallStepId.Verify, state: InstallStepState.Done, labelKey: 'updateInstallStepVerified' },
      { id: InstallStepId.Replace, state: InstallStepState.Active, labelKey: 'updateInstallStepReplacing' },
      { id: InstallStepId.Relaunch, state: InstallStepState.Idle, labelKey: 'updateInstallStepRelaunchingIdle' },
    ]);

    expect(
      resolveInstallSteps(AppUpdateStatus.Installing, null)[1].state,
    ).toBe(InstallStepState.Active);
  });

  test('marks relaunching active once files are replaced', () => {
    expect(
      resolveInstallSteps(AppUpdateStatus.Installing, AppUpdateInstallStage.Relaunching),
    ).toEqual([
      { id: InstallStepId.Verify, state: InstallStepState.Done, labelKey: 'updateInstallStepVerified' },
      { id: InstallStepId.Replace, state: InstallStepState.Done, labelKey: 'updateInstallStepReplaced' },
      { id: InstallStepId.Relaunch, state: InstallStepState.Active, labelKey: 'updateInstallStepRelaunching' },
    ]);
  });
});

describe('resolveWhatsNewInfo', () => {
  const info = {
    latestVersion: '2026.12.10',
    date: '2026-12-10',
    changeLog: {
      zh: { title: '全新上线手机 APP 并开源', content: ['上线云端同步'] },
      en: { title: '', content: [] },
    },
    url: 'https://updates.example.com/lobsterai-2026.12.10.dmg',
  };

  test('returns the stored notes when the completed version matches and has notes in the language', () => {
    expect(resolveWhatsNewInfo({ version: '2026.12.10', info }, 'zh')).toBe(info);
  });

  test('returns null without a completed version, without notes in the language, or on version mismatch', () => {
    expect(resolveWhatsNewInfo(null, 'zh')).toBeNull();
    expect(resolveWhatsNewInfo({ version: null, info }, 'zh')).toBeNull();
    expect(resolveWhatsNewInfo({ version: '2026.12.10', info: null }, 'zh')).toBeNull();
    expect(resolveWhatsNewInfo({ version: '2026.12.10', info }, 'en')).toBeNull();
    expect(resolveWhatsNewInfo({ version: '2026.12.11', info }, 'zh')).toBeNull();
  });
});
