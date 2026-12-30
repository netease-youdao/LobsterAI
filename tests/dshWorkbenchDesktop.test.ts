import { createRequire } from 'node:module';

import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { findWorkbenchPage } = require('../scripts/dsh-workbench/desktop.cjs');
const page = (href: string) => ({ url: () => href });
const loopback = 'http://127.0.0.1:';

test.each([5175, 5196])('distinguishes Vite on %i from a workbench sharing its port prefix', port => {
  const origin = loopback + port;
  const primary = page(origin + '/');
  const panel = page(origin + '/word-panel.html');
  for (let digit = 0; digit <= 9; digit++) {
    const client = page(origin + digit + '/?lang=zh#conversation');
    expect(findWorkbenchPage([primary, panel, client], origin)).toBe(client);
  }
});

test('skips windows outside the loopback Host and detects release of the workbench', () => {
  const origin = loopback + 5196;
  const unrelated = [
    page('about:blank'), page(''), page('file:///tmp/view.html'), page('https://example.org/'),
    page(origin + '/?lang=en'), page('http://127.0.0.1:51750@example.org/'),
    page(loopback + '53021/#lobster-embed=1&panelKind=session-view&view=context'),
    page(loopback + '53021/#view=trajectory&lobster-embed=1&panelKind=session-view'),
  ];
  const client = page(loopback + '53021/');
  expect(findWorkbenchPage([...unrelated, client], origin)).toBe(client);
  expect(findWorkbenchPage(unrelated, origin)).toBeUndefined();
});
