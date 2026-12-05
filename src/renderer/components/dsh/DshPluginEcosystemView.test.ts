// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';

import { DSH_OPEN_EMBEDDED_PLUGIN_EVENT, dshHostService, type DshPluginEntry } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { DshPluginSurface } from '../../../shared/dshEngine/hostConstants';
import { DshPluginEcosystemView } from './DshPluginEcosystemView';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const webPlugin: DshPluginEntry = {
  name: 'example', specifier: 'file:example', enabled: true, managed: false, surface: DshPluginSurface.WebOnly,
};

test.each([
  { label: 'web-only plugin', plugin: webPlugin, view: 'full' },
  { label: 'web theme', plugin: { ...webPlugin, isThemePlugin: true }, view: 'full' },
  { label: 'plugin with an embedded panel', plugin: { ...webPlugin, panelId: 'board' }, view: 'embedded' },
  { label: 'disabled web plugin', plugin: { ...webPlugin, enabled: false }, view: 'none' },
  { label: 'host-only plugin', plugin: { ...webPlugin, surface: DshPluginSurface.Native }, view: 'none' },
])('offers the appropriate view for a $label', async ({ plugin, view }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(dshHostService, 'getStatus').mockResolvedValue(null);
  vi.spyOn(dshHostService, 'listPlugins').mockResolvedValue({ ok: true, plugins: [plugin] });
  const openFullView = vi.spyOn(dshHostService, 'openEcosystemView').mockResolvedValue({ ok: true });
  const openEmbedded = vi.fn();
  window.addEventListener(DSH_OPEN_EMBEDDED_PLUGIN_EVENT, openEmbedded);
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () => root.render(React.createElement(DshPluginEcosystemView)));
    expect(container.textContent).toContain(plugin.name);
    const buttons = Array.from(container.querySelectorAll('button'));
    const full = buttons.find(button => button.textContent === i18nService.t('dshPluginsEmbeddedOpenFullView'));
    const embedded = buttons.find(button => button.textContent === i18nService.t('dshPluginsOpenPluginPanel'));
    expect(Boolean(full)).toBe(view === 'full');
    expect(Boolean(embedded)).toBe(view === 'embedded');
    await act(async () => (full ?? embedded)?.click());
    expect(openFullView).toHaveBeenCalledTimes(view === 'full' ? 1 : 0);
    expect(openEmbedded).toHaveBeenCalledTimes(view === 'embedded' ? 1 : 0);
  } finally {
    await act(async () => root.unmount());
    window.removeEventListener(DSH_OPEN_EMBEDDED_PLUGIN_EVENT, openEmbedded);
  }
});
