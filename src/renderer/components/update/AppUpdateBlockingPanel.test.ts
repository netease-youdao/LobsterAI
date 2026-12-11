import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import {
  AppUpdateInstallStage,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
} from '../../../shared/appUpdate/constants';
import AppUpdateBlockingPanel from './AppUpdateBlockingPanel';

const createState = (
  status: AppUpdateRuntimeState['status'],
  overrides: Partial<AppUpdateRuntimeState> = {},
): AppUpdateRuntimeState => ({
  status,
  source: null,
  info: {
    latestVersion: '2026.7.16',
    date: '2026-07-16',
    changeLog: {
      zh: {
        title: '全新上线手机 APP 并开源',
        content: ['第一项更新', '支持 `/stop` 与 `/new` 指令', '第三项更新'],
      },
      en: {
        title: 'Mobile app launched',
        content: ['First change', 'Supports `/stop` and `/new` commands', 'Third change'],
      },
    },
    url: 'https://updates.example.com/lobsterai-2026.7.16.dmg',
  },
  progress: null,
  readyFilePath: '/tmp/lobsterai-update.dmg',
  readyFileHash: 'hash',
  errorMessage: null,
  installStage: status === AppUpdateStatus.Installing ? AppUpdateInstallStage.Installing : null,
  ...overrides,
});

const render = (
  state: AppUpdateRuntimeState,
  currentVersion: string | null = '2026.7.10',
): string => renderToStaticMarkup(
  React.createElement(AppUpdateBlockingPanel, { updateState: state, currentVersion }),
);

describe('AppUpdateBlockingPanel', () => {
  test('renders a wide split stage card with live install steps, highlight card, and inline code while installing', () => {
    const html = render(createState(AppUpdateStatus.Installing));

    expect(html).toContain('正在升级 LobsterAI');
    expect(html).toContain('应用即将退出并在后台完成更新');
    expect(html).toContain('v2026.7.10');
    expect(html).toContain('v2026.7.16');
    expect(html).toContain('2026-07-16');
    expect(html).toContain('已验证安装包完整性');
    expect(html).toContain('正在替换应用文件…');
    expect(html).toContain('完成后自动重启');
    expect(html).toContain('更新亮点');
    expect(html).toContain('重点更新');
    expect(html).toContain('全新上线手机 APP 并开源');
    expect(html).toContain('3 项更新');
    expect(html).toContain('第一项更新');
    expect(html).toContain('<code');
    expect(html).toContain('>/stop</code>');
    expect(html).toContain('>/new</code>');
    expect(html).toContain('第三项更新');
    expect(html).toContain('logo.png');
    expect(html).toContain('app-update-stage-card');
    expect(html).toContain('app-update-editorial-title');
    expect(html).toContain('app-update-progress');
    expect(html).toContain('app-update-notes-surface');
    expect(html).toContain('app-update-notes-scroll');
    expect(html).toContain('app-update-highlight-card');
    expect(html).toContain('max-w-[752px]');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('motion-reduce:animate-none');
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('animate-spin');
    expect(html).not.toContain('<button');
  });

  test('advances the step rail into relaunching when main process reports Relaunching stage', () => {
    const html = render(
      createState(AppUpdateStatus.Installing, {
        installStage: AppUpdateInstallStage.Relaunching,
      }),
    );

    expect(html).toContain('已验证安装包完整性');
    expect(html).toContain('应用文件替换完成');
    expect(html).toContain('正在自动重启 LobsterAI…');
  });

  test('covers the verification handoff before the installer takes over', () => {
    const html = render(createState(AppUpdateStatus.Ready));

    expect(html).toContain('准备升级 LobsterAI');
    expect(html).toContain('正在校验安装包完整性…');
    expect(html).toContain('app-update-progress');
    expect(html).not.toContain('取消');
    expect(html).not.toContain('<button');
  });

  test('falls back to a compact status card when update metadata is unavailable', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info = null;

    const html = render(state);

    expect(html).toContain('正在升级 LobsterAI');
    expect(html).toContain('max-w-[440px]');
    expect(html).not.toContain('v2026.7.16');
    expect(html).not.toContain('app-update-notes-surface');
  });

  test('omits the highlight banner when the changelog has no title but still shows items', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info!.changeLog.zh.title = '  ';

    const html = render(state);

    expect(html).toContain('更新亮点');
    expect(html).toContain('第一项更新');
    expect(html).not.toContain('app-update-highlight-card');
  });

  test('omits the right notes column when changelog has neither title nor items', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info!.changeLog.zh = { title: '   ', content: ['   '] };

    const html = render(state);

    expect(html).toContain('v2026.7.16');
    expect(html).toContain('max-w-[440px]');
    expect(html).not.toContain('app-update-notes-surface');
  });
});
