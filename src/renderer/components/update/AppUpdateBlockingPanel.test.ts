import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import { type AppUpdateRuntimeState, AppUpdateStatus } from '../../../shared/appUpdate/constants';
import AppUpdateBlockingPanel from './AppUpdateBlockingPanel';

const createState = (status: AppUpdateRuntimeState['status']): AppUpdateRuntimeState => ({
  status,
  source: null,
  info: {
    latestVersion: '2026.7.16',
    date: '2026-07-16',
    changeLog: {
      zh: {
        title: '本次更新',
        content: ['第一项更新', '支持 `/stop` 与 `/new` 指令', '第三项更新'],
      },
      en: {
        title: 'This release',
        content: ['First change', 'Supports `/stop` and `/new` commands', 'Third change'],
      },
    },
    url: 'https://updates.example.com/lobsterai-2026.7.16.dmg',
  },
  progress: null,
  readyFilePath: '/tmp/lobsterai-update.dmg',
  readyFileHash: 'hash',
  errorMessage: null,
});

const render = (state: AppUpdateRuntimeState): string => renderToStaticMarkup(
  React.createElement(AppUpdateBlockingPanel, { updateState: state }),
);

describe('AppUpdateBlockingPanel', () => {
  test('renders a neutral split focus card with inline code formatting and no actions while installing', () => {
    const html = render(createState(AppUpdateStatus.Installing));

    expect(html).toContain('正在安装更新');
    expect(html).toContain('应用即将退出并在后台完成更新');
    expect(html).toContain('v2026.7.16');
    expect(html).toContain('2026-07-16');
    expect(html).toContain('正在安装…');
    expect(html).toContain('本次更新');
    expect(html).toContain('3 项更新');
    expect(html).toContain('第一项更新');
    expect(html).toContain('<code');
    expect(html).toContain('>/stop</code>');
    expect(html).toContain('>/new</code>');
    expect(html).toContain('第三项更新');
    expect(html).toContain('logo.png');
    expect(html).toContain('app-update-progress');
    expect(html).toContain('app-update-notes-surface');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('motion-reduce:animate-none');
    expect(html).toContain('overflow-y-auto');
    expect(html).toContain('max-h-full');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).not.toContain('blur-xl');
    expect(html).not.toContain('bg-primary');
    expect(html).not.toContain('text-primary');
    expect(html).not.toContain('更新内容');
    expect(html).not.toContain('<button');
  });

  test('covers the moment between confirming and the installer taking over', () => {
    const html = render(createState(AppUpdateStatus.Ready));

    expect(html).toContain('更新已就绪');
    expect(html).toContain('应用即将退出并在后台完成更新');
    expect(html).toContain('app-update-progress');
    expect(html).not.toContain('取消');
    expect(html).not.toContain('<button');
  });

  test('falls back to a compact status card when update metadata is unavailable', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info = null;

    const html = render(state);

    expect(html).toContain('正在安装更新');
    expect(html).not.toContain('v2026.7.16');
    expect(html).not.toContain('本次更新');
    expect(html).not.toContain('app-update-notes-surface');
  });

  test('labels the release notes generically when the changelog has no title', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info!.changeLog.zh.title = '  ';

    const html = render(state);

    expect(html).toContain('更新内容');
    expect(html).toContain('第一项更新');
  });

  test('omits the lower notes drawer when changelog has neither title nor items', () => {
    const state = createState(AppUpdateStatus.Installing);
    state.info!.changeLog.zh = { title: '   ', content: ['   '] };

    const html = render(state);

    expect(html).toContain('v2026.7.16');
    expect(html).not.toContain('app-update-notes-surface');
    expect(html).not.toContain('更新内容');
  });
});
