import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { bundledPreviewAsset } from './previewReact';

const plugin = '@deepseek-ai/dsh-client-ui-react';
const asset = (name: string) => new URL('http://127.0.0.1:8123/plugins/' + plugin + '/' + name);

test('only exact GET requests for bundled React chunks use the packaged bytes', async () => {
  const runtime = mkdtempSync(path.join(os.tmpdir(), 'dsh-react-'));
  try {
    const folder = path.join(runtime, 'node_modules', plugin, 'lib');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'client.react.js'), 'window.demo = 2;');
    const response = await bundledPreviewAsset(runtime, asset('client.react.js'), 'GET');
    expect(response?.headers.get('content-type')).toContain('javascript');
    expect(await response?.text()).toBe('window.demo = 2;');
    for (const name of ['client.js', 'client.react.js.map', 'client.react.js/other', 'nested/client.react.js',
      '..%2fclient.react.js', '../client.react.js']) {
      expect(bundledPreviewAsset(runtime, asset(name), 'GET')).toBeUndefined();
    }
    expect(bundledPreviewAsset(runtime, asset('client.react.js'), 'POST')).toBeUndefined();
    expect(bundledPreviewAsset(undefined, asset('client.react.js'), 'GET')).toBeUndefined();
  } finally {
    rmSync(runtime, { recursive: true, force: true });
  }
});

test('serves only the hashed web entry assets, never the authorized document, plugins or arbitrary files', async () => {
  const runtime = mkdtempSync(path.join(os.tmpdir(), 'dsh-web-'));
  const file = (name: string, method = 'GET') =>
    bundledPreviewAsset(runtime, new URL('http://127.0.0.1:8123/' + name), method);
  try {
    const folder = path.join(runtime, 'node_modules/@deepseek-ai/dsh-web-frontend/dist/assets');
    mkdirSync(folder, { recursive: true });
    for (const [name, type] of [['index-a0_Ab2-D.js', 'text/javascript'], ['index-B0_abcD2.css', 'text/css']]) {
      writeFileSync(path.join(folder, name), 'bundled ' + name);
      const response = await file('assets/' + name);
      expect(response?.headers.get('content-type')).toBe(type + '; charset=utf-8');
      expect(response?.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await response?.text()).toBe('bundled ' + name);
      expect(file('assets/' + name, 'POST')).toBeUndefined();
    }
    for (const path of ['', '?token=example', 'index.html', 'assets/index.js', 'assets/index-abcd1234.js.map',
      'assets/other-abcd1234.js', 'assets/sub/index-abcd1234.js', 'assets/index-..%2F..%2F.js',
      'api/assets/index-abcd1234.js', 'plugins/??client.js', 'assets/index-abcd1234.png']) {
      expect(file(path)).toBeUndefined();
    }
    // Missing bytes reject the local attempt so the gated Host fetch can take over.
    await expect(file('assets/index-12345678.js')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    rmSync(runtime, { recursive: true, force: true });
  }
});
