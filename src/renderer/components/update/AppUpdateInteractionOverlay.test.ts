import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import AppUpdateInteractionOverlay from './AppUpdateInteractionOverlay';

describe('AppUpdateInteractionOverlay', () => {
  test('renders a neutral full-screen canvas with draggable top safe area and viewport-safe bounds', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppUpdateInteractionOverlay,
        null,
        React.createElement('span', null, 'Update progress'),
      ),
    );

    expect(html).toContain('fixed');
    expect(html).toContain('inset-0');
    expect(html).toContain('z-[100]');
    expect(html).toContain('data-skin-update-overlay="true"');
    expect(html).toContain('bg-[var(--lobster-sidebar-bg)]');
    expect(html).toContain('dark:bg-background');
    expect(html).toContain('draggable h-9');
    expect(html).toContain('non-draggable');
    expect(html).toContain('items-center');
    expect(html).toContain('justify-center');
    expect(html).toContain('min-h-0');
    expect(html).toContain('tabindex="-1"');
    expect(html).not.toContain('rgba(255, 0, 77');
    expect(html).not.toContain('linear-gradient(360deg');
    expect(html).not.toContain('bg-white/75');
    expect(html).not.toContain('overflow-y-auto');
    expect(html).toContain('Update progress');
  });
});
