import { readFile } from 'node:fs/promises';
import path from 'node:path';

const reactPackage = '@deepseek-ai/dsh-client-ui-react';
const prefix = '/plugins/' + reactPackage + '/';
const chunks = new Set([
  'client.react.js', 'client.react-dom.js', 'client.react-dom-client.js',
  'client.react-jsx-runtime.js', 'client.react-virtual.js', 'client.rolldown-runtime.js',
]);

// Only accept build artifacts from the bundled web client. Keep index.html
// (login, per-peer injections), user plugin batches and all API traffic on
// the normal Host path. Browser requests can queue behind startup syncs.
const webAsset = /^\/assets\/(index-[A-Za-z0-9_-]{8}\.(js|css))$/;

const assetCache = new Map<string, Promise<Buffer>>();

function readBundledAsset(file: string): Promise<Buffer> {
  const cached = assetCache.get(file);
  if (cached) return cached;
  const pending = readFile(file).catch(error => {
    assetCache.delete(file);
    throw error;
  });
  assetCache.set(file, pending);
  return pending;
}

export function bundledPreviewAsset(runtimeDir: string | undefined, url: URL, method: string) {
  if (!runtimeDir || method !== 'GET') return;
  const web = webAsset.exec(url.pathname);
  const chunk = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : '';
  if (!web && !chunks.has(chunk)) return;
  const root = path.join(runtimeDir, 'node_modules');
  const file = web
    ? path.join(root, '@deepseek-ai/dsh-web-frontend/dist/assets', web[1])
    : path.join(root, reactPackage, 'lib', chunk);
  const type = web?.[2] === 'css' ? 'text/css' : 'text/javascript';
  return readBundledAsset(file).then(bytes => new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
  }));
}
