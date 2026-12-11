import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { TooltipAlign, TooltipPosition } from '../ui/tooltipPosition';
import SidebarRemoteControlButton from './SidebarRemoteControlButton';

interface CapturedTooltipProps {
  content: React.ReactNode;
  position?: TooltipPosition;
  align?: TooltipAlign;
  portal?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}

const tooltipCapture = vi.hoisted(() => ({
  lastProps: null as CapturedTooltipProps | null,
}));

vi.mock('../ui/Tooltip', async () => {
  const positionModule = await import('../ui/tooltipPosition');
  return {
    TooltipAlign: positionModule.TooltipAlign,
    TooltipPosition: positionModule.TooltipPosition,
    default: (props: CapturedTooltipProps) => {
      tooltipCapture.lastProps = props;
      return React.createElement(React.Fragment, null, props.children);
    },
  };
});

beforeEach(() => {
  tooltipCapture.lastProps = null;
});

describe('SidebarRemoteControlButton', () => {
  test('renders the red dot and mobile download guide tooltip when the badge is unseen', () => {
    const html = renderToStaticMarkup(React.createElement(SidebarRemoteControlButton, {
      isOpen: false,
      showNewBadge: true,
      title: '连接手机',
      guideHint: '扫码下载手机端',
      className: 'h-8 w-8',
      onClick: vi.fn(),
    }));

    expect(html).toContain('data-remote-control-badge="true"');
    expect(html).toContain('bg-red-500');
    expect(html).toContain('aria-label="连接手机 · 扫码下载手机端"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(' title="');

    expect(tooltipCapture.lastProps?.position).toBe(TooltipPosition.Top);
    expect(tooltipCapture.lastProps?.align).toBe(TooltipAlign.Center);
    expect(tooltipCapture.lastProps?.portal).toBe(true);
    expect(tooltipCapture.lastProps?.disabled).toBe(false);

    const tooltipHtml = renderToStaticMarkup(
      React.createElement(React.Fragment, null, tooltipCapture.lastProps?.content),
    );
    expect(tooltipHtml).toContain('连接手机');
    expect(tooltipHtml).toContain('扫码下载手机端');
  });

  test('hides the red dot and falls back to the concise title tooltip after dismissal', () => {
    const html = renderToStaticMarkup(React.createElement(SidebarRemoteControlButton, {
      isOpen: false,
      showNewBadge: false,
      title: 'Connect your phone',
      className: 'h-8 w-8',
      onClick: vi.fn(),
    }));

    expect(html).not.toContain('data-remote-control-badge');
    expect(html).not.toContain('bg-red-500');
    expect(html).toContain('aria-label="Connect your phone"');

    const tooltipHtml = renderToStaticMarkup(
      React.createElement(React.Fragment, null, tooltipCapture.lastProps?.content),
    );
    expect(tooltipHtml).toContain('Connect your phone');
    expect(tooltipHtml).not.toContain('·');
  });

  test('disables the tooltip and applies active styling while the popover is open', () => {
    const html = renderToStaticMarkup(React.createElement(SidebarRemoteControlButton, {
      isOpen: true,
      showNewBadge: false,
      title: '连接手机',
      className: 'h-8 w-8',
      onClick: vi.fn(),
    }));

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('bg-primary-muted text-primary');
    expect(tooltipCapture.lastProps?.disabled).toBe(true);
  });
});
