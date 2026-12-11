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

const render = (state: AppUpdateRuntimeState): string => renderToStaticMarkup(
  React.createElement(AppUpdateBlockingPanel, { updateState: state }),
);

describe('AppUpdateBlockingPanel', () => {
  test('renders a focused install scene with live steps and only the release highlight', () => {
    const html = render(createState(AppUpdateStatus.Installing));

    expect(html).toContain('data-app-update-install-scene="true"');
    expect(html).toContain('正在升级到 2026.7.16');
    expect(html).toContain('LobsterAI 会短暂退出，完成后自动重新打开');
    expect(html).toContain('已验证安装包完整性');
    expect(html).toContain('正在替换应用文件…');
    expect(html).toContain('完成后自动重启');
    expect(html).toContain('本次重点：');
    expect(html).toContain('全新上线手机 APP 并开源');
    expect(html).toContain('logo.png');
    expect(html).toContain('app-update-logo-aura');
    expect(html).toContain('app-update-progress');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-busy="true"');
    // The changelog moves to the post-restart dialog.
    expect(html).not.toContain('第一项更新');
    expect(html).not.toContain('<ul class="app-update-notes-scroll');
    expect(html).not.toContain('<button');
  });

  test('advances the step rail into relaunching when main process reports Relaunching stage', () => {
    const html = render(
      createState(AppUpdateStatus.Installing, {
        installStage: AppUpdateInstallStage.Relaunching,
      }),
    );

    expect(html).toContain('应用文件替换完成');
    expect(html).toContain('正在自动重启 LobsterAI…');
  });

  test('shows verification as active between confirming and the installer taking over', () => {
    const html = render(createState(AppUpdateStatus.Ready));

    expect(html).toContain('正在升级到 2026.7.16');
    expect(html).toContain('正在校验安装包完整性…');
    expect(html).not.toContain('<button');
  });

  test('falls back to a generic title without update metadata', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info = null;

    const html = render(state);

    expect(html).toContain('正在安装更新');
    expect(html).not.toContain('本次重点：');
  });

  test('omits the highlight line when the changelog has no title', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info!.changeLog.zh.title = '  ';

    const html = render(state);

    expect(html).not.toContain('本次重点：');
  });
});
