import { EventEmitter } from 'node:events';

import { expect, test, vi } from 'vitest';

import { BrowserDisplayMode, defaultBrowserWebAccessConfig } from '../../shared/browserWebAccess/constants';
import { XLoginSession } from '../browserXLogin/xLoginSession';
import { BrowserMcpTool } from './agentBrowserHost';
import { ExternalBrowserHost } from './externalBrowserHost';

const mocks = vi.hoisted(() => ({ loaded: vi.fn(), connect: vi.fn() }));
vi.mock('electron', () => ({ app: {}, dialog: {} }));
vi.mock('playwright-core', () => {
  mocks.loaded();
  return { chromium: { connectOverCDP: mocks.connect } };
});

test('loading desktop browser services leaves Playwright unloaded until the first external connection', async () => {
  const page = Object.assign(new EventEmitter(), {
    url: () => 'https://example.test/', title: async () => 'Page',
  });
  const context = Object.assign(new EventEmitter(), {
    route: vi.fn(), unroute: vi.fn().mockResolvedValue(undefined), pages: () => [page], setDefaultTimeout: vi.fn(),
  });
  const close = vi.fn().mockResolvedValue(undefined);
  mocks.connect.mockResolvedValue({ contexts: () => [context], close });
  const config = { ...defaultBrowserWebAccessConfig, displayMode: BrowserDisplayMode.External, cdpUrl: 'http://localhost:9222' };
  const host = new ExternalBrowserHost({
    getConfig: () => config, useSystemProxy: () => false, profilePath: '/fixture/external',
  });
  expect(XLoginSession).toBeDefined();
  const request = { tool: BrowserMcpTool.ListPages, args: {} };
  const skipped = await host.handleToolRequest({ ...request, signal: AbortSignal.abort() });
  expect(skipped.isError).toBe(true);
  expect(mocks.loaded).not.toHaveBeenCalled();

  const responses = await Promise.all([host.handleToolRequest(request), host.handleToolRequest(request)]);
  expect(mocks.loaded).toHaveBeenCalledTimes(1);
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(config.cdpUrl, { timeout: 15_000 });
  for (const response of responses) {
    expect(response.structuredContent).toMatchObject({ pages: [{ url: page.url() }] });
  }
  await host.dispose();
  expect(close).toHaveBeenCalledTimes(1);
});
