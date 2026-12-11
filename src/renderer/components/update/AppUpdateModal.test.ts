import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import {
  APP_UPDATE_FILE_INVALID_ERROR,
  AppUpdateInstallStage,
  type AppUpdateRuntimeState,
  AppUpdateStatus,
} from '../../../shared/appUpdate/constants';
import AppUpdateModal from './AppUpdateModal';

const createState = (
  status: AppUpdateRuntimeState['status'],
  overrides: Partial<AppUpdateRuntimeState> = {},
): AppUpdateRuntimeState => ({
  status,
  source: null,
  info: {
    latestVersion: '2026.11.25',
    date: '2026-11-25',
    changeLog: {
      zh: { title: '本次更新', content: ['优化卡片视觉体系', '修复皮肤悬停样式'] },
      en: { title: 'This release', content: ['Refined update card UI', 'Fixed skin hover styles'] },
    },
    url: 'https://updates.example.com/lobsterai-2026.11.25.dmg',
  },
  progress: null,
  readyFilePath: status === AppUpdateStatus.Ready || status === AppUpdateStatus.Installing
    ? '/tmp/lobsterai-update.dmg'
    : null,
  readyFileHash: null,
  errorMessage: null,
  ...overrides,
});

const renderModal = (
  state: AppUpdateRuntimeState,
  currentVersion: string | null = '2026.11.18',
): string => renderToStaticMarkup(
  React.createElement(AppUpdateModal, {
    updateState: state,
    currentVersion,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    onRetry: vi.fn(),
  }),
);

describe('AppUpdateModal', () => {
  test('renders a single-column dialog with header meta, highlight, notes, and a sticky footer when ready', () => {
    const html = renderModal(createState(AppUpdateStatus.Ready));

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('app-update-frosted-overlay');
    expect(html).toContain('app-update-dialog');
    expect(html).toContain('data-has-notes="true"');
    expect(html).toContain('更新已就绪');
    expect(html).toContain('LobsterAI 2026.11.25');
    expect(html).toContain('v2026.11.18');
    expect(html).toContain('v2026.11.25');
    expect(html).toContain('发布于 2026-11-25');
    expect(html).toContain('2 项更新');
    expect(html).toContain('重点更新');
    expect(html).toContain('本次更新');
    expect(html).toContain('全部更新');
    expect(html).toContain('优化卡片视觉体系');
    expect(html).toContain('<footer');
    expect(html).toContain('安装包已下载并校验，重启后生效');
    expect(html).toContain('稍后');
    expect(html).toContain('重启完成更新');
    expect(html).toContain('bg-action');
    expect(html).toContain('aria-label="关闭"');
    expect(html).not.toContain('data-stage-layout');
  });

  test('shows the active install step in the footer and hides the close button while installing', () => {
    const html = renderModal(
      createState(AppUpdateStatus.Installing, {
        installStage: AppUpdateInstallStage.Installing,
      }),
    );

    expect(html).toContain('正在安装更新');
    expect(html).toContain('正在替换应用文件…');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('aria-label="关闭"');
    expect(html).not.toContain('重启完成更新');
  });

  test('renders an error tone, formatted error callout, and retry on download failure', () => {
    const html = renderModal(createState(AppUpdateStatus.Error, {
      errorMessage: APP_UPDATE_FILE_INVALID_ERROR,
    }));

    expect(html).toContain('下载失败');
    expect(html).toContain('data-dialog-tone="error"');
    expect(html).toContain('更新包文件校验失败');
    expect(html).toContain('重试');
  });

  test('renders inline download progress and a dismiss action while downloading', () => {
    const html = renderModal(createState(AppUpdateStatus.Downloading, {
      progress: {
        received: 40 * 1024 * 1024,
        total: 100 * 1024 * 1024,
        percent: 0.4,
        speed: 4 * 1024 * 1024,
      },
    }));

    expect(html).toContain('正在后台下载更新');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('40%');
    expect(html).toContain('知道了');
  });

  test('offers background download from the available state', () => {
    const html = renderModal(createState(AppUpdateStatus.Available));

    expect(html).toContain('检测到新版本');
    expect(html).toContain('确认后在后台下载，完成后提醒你重启');
    expect(html).toContain('立即更新');
  });

  test('collapses to a compact dialog when there are no release notes', () => {
    const state = createState(AppUpdateStatus.Ready);
    state.info!.changeLog.zh = { title: ' ', content: [' '] };

    const html = renderModal(state);

    expect(html).toContain('data-has-notes="false"');
    expect(html).not.toContain('全部更新');
    expect(html).toContain('重启完成更新');
  });

  test('renders inline backtick code snippets inside release notes', () => {
    const state = createState(AppUpdateStatus.Ready);
    state.info!.changeLog.zh.content = ['IM 渠道全面支持 `/stop` 与 `/model` 指令'];

    const html = renderModal(state);

    expect(html).toContain('<code');
    expect(html).toContain('>/stop</code>');
    expect(html).toContain('>/model</code>');
  });
});
