import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import type { AppUpdateInfo } from '../../../shared/appUpdate/constants';
import AppUpdateWhatsNewDialog from './AppUpdateWhatsNewDialog';

const info: AppUpdateInfo = {
  latestVersion: '2026.12.10',
  date: '2026-12-10',
  changeLog: {
    zh: { title: '全新上线手机 APP 并开源', content: ['上线云端同步', '支持 `/stop` 指令'] },
    en: { title: 'Mobile app launched', content: ['Cloud sync', 'Supports `/stop`'] },
  },
  url: 'https://updates.example.com/lobsterai-2026.12.10.dmg',
};

describe('AppUpdateWhatsNewDialog', () => {
  test('renders the post-restart notes with a single get-started action and no version transition', () => {
    const html = renderToStaticMarkup(
      React.createElement(AppUpdateWhatsNewDialog, { updateInfo: info, onClose: vi.fn() }),
    );

    expect(html).toContain('app-update-dialog');
    expect(html).toContain('已更新完成');
    expect(html).toContain('欢迎使用 2026.12.10');
    expect(html).toContain('发布于 2026-12-10');
    expect(html).toContain('全新上线手机 APP 并开源');
    expect(html).toContain('上线云端同步');
    expect(html).toContain('>/stop</code>');
    expect(html).toContain('新功能现在就可以使用');
    expect(html).toContain('开始使用');
    expect(html).toContain('aria-label="关闭"');
    expect(html).not.toContain('→');
    expect(html).not.toContain('稍后');
  });
});
