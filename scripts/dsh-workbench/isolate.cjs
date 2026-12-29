// Electron loads this with -r, before the app can create its first session.
// A Playwright page route alone misses main-process fetch and Node HTTPS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { app } = require('electron');

assert(!app.isPackaged && process.env.LOBSTERAI_WORKBENCH_E2E === '1');
const dir = process.env.LOBSTERAI_DEV_USER_DATA_DIR;
const routes = new Map(Object.entries(JSON.parse(process.env.WORKBENCH_LOCAL_ROUTES)));
delete process.env.WORKBENCH_LOCAL_ROUTES;
for (const target of routes.values()) {
  const url = new URL(target);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port);
}

function localTarget(input) {
  const host = input?.hostname ?? input?.host;
  const value = typeof input === 'string' ? input : input?.url ?? input?.href
    ?? (host && 'https://' + host + (input.path || '/'));
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  const target = routes.get(url.origin + url.pathname);
  if (target) return target;
  if (url.hostname.replace(/\.$/, '') === 'api-overmind.youdao.com') {
    // Record even if the caller catches network failures or immediately quits.
    fs.writeFileSync(path.join(dir, 'blocked-overmind'), url.pathname);
    throw new Error('Unexpected Workbench Overmind request: ' + url.pathname);
  }
}

for (const method of ['get', 'request']) {
  const original = https[method];
  https[method] = (url, ...args) => {
    const target = localTarget(url);
    if (!target) return original(url, ...args);
    const callback = args.at(-1);
    return typeof callback === 'function' ? http[method](target, callback) : http[method](target);
  };
}
const webFetch = globalThis.fetch;
globalThis.fetch = (url, options) => webFetch(localTarget(url) ?? url, options);

app.on('session-created', session => {
  session.webRequest.onBeforeRequest({ urls: ['*://api-overmind.youdao.com/*'] }, (details, done) => {
    try {
      const redirectURL = localTarget(details.url);
      done(redirectURL ? { redirectURL } : { cancel: true });
    } catch {
      done({ cancel: true });
    }
  });
});
process.env.WORKBENCH_ISOLATION_READY = '1';
