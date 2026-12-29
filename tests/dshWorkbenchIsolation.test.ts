import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

import { expect, test, vi } from 'vitest';

const require = createRequire(import.meta.url);
const script = readFileSync(require.resolve('../scripts/dsh-workbench/isolate.cjs'), 'utf8');
const endpoint = 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/';
const target = 'http://127.0.0.1:5010/workbench-fixtures/update';

function fixture(origin = target) {
  const onBeforeRequest = vi.fn();
  const app = { on: vi.fn(), isPackaged: false };
  const fs = { writeFileSync: vi.fn() };
  const https = { get: vi.fn(), request: vi.fn() };
  const http = { get: vi.fn(), request: vi.fn() };
  const fetch = vi.fn();
  const modules = new Map<string, unknown>([
    ['electron', { app }], ['node:https', https], ['node:http', http], ['node:fs', fs],
  ]);
  const context = {
    URL, fetch, require: (name: string) => modules.get(name) ?? require(name),
    process: { env: {
      LOBSTERAI_WORKBENCH_E2E: '1', LOBSTERAI_DEV_USER_DATA_DIR: '/tmp/workbench',
      WORKBENCH_LOCAL_ROUTES: JSON.stringify({ [endpoint + 'test/update']: origin }),
    } },
  };
  runInNewContext(script, context);
  expect(app.on.mock.calls[0][0]).toBe('session-created');
  app.on.mock.calls[0][1]({ webRequest: { onBeforeRequest } });
  const route = onBeforeRequest.mock.calls[0][1];
  return { context, route, fs, https, http, fetch };
}

test('redirects known fixtures before startup and never forwards device parameters', () => {
  const { route, context, https, http, fetch } = fixture();
  const url = endpoint + 'test/update?uuid=disposable';
  context.fetch(url);
  https.get(new URL(url));
  const done = vi.fn();
  route({ url }, done);
  expect(done).toHaveBeenCalledWith({ redirectURL: target });
  expect(http.get).toHaveBeenCalledWith(target);
  expect(fetch).toHaveBeenCalledWith(target, undefined);
});

test('blocks unexpected Overmind access and persists a failure even if the app catches it', () => {
  const { route, context, https, http, fetch, fs } = fixture();
  const url = endpoint + 'prod/update?uuid=private';
  const done = vi.fn();
  route({ url }, done);
  expect(done).toHaveBeenCalledWith({ cancel: true });
  expect(() => context.fetch(url)).toThrow(/Unexpected Workbench/);
  expect(() => https.request({ hostname: new URL(url).hostname, path: '/prod/update' })).toThrow();
  expect(() => https.get(endpoint + 'test/unknown')).toThrow();
  expect(fs.writeFileSync).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(fs.writeFileSync.mock.calls)).not.toContain('private');
  expect(fetch).not.toHaveBeenCalled();
  expect(http.get).not.toHaveBeenCalled();
});

test('rejects a remote fixture origin', () => {
  expect(() => fixture('https://example.org/fixture')).toThrow();
});
