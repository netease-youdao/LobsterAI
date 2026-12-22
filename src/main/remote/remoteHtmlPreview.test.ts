import { unzipSync } from 'fflate';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it } from 'vitest';

import type { RemoteFilePolicy } from '../../shared/remote/files';
import { captureRemoteFileSnapshot } from './remoteFileSnapshots';
import { captureHtmlPreview, htmlWatchSignature } from './remoteHtmlPreview';

const policy: RemoteFilePolicy = {
  policyVersion: '1', features: { htmlPreviewBundle: true, artifactPublish: true, artifactDownload: true, inputUpload: true, desktopInputSync: true },
  types: [{ category: 'html', extensions: ['html'], maxFileBytes: '5242880', inputAllowed: false, artifactAutoSync: true }],
  limits: { partBytes: '4096', maxInputCount: 4, maxInputBytes: '8192', maxImageBytes: '1024', maxTaskArtifactCount: 20, maxTaskArtifactBytes: '10485760' },
};
const dirs: string[] = [];
afterEach(() => Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true }))));
async function fixture(html: string, files: Record<string, string>) {
  const dir = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'remote-html-')));
  dirs.push(dir);
  const workspace = path.join(dir, 'documents'), entry = path.join(workspace, 'sample.html');
  const context = { cacheRoot: path.join(dir, 'cache'), owner: { userId: 'test', scopeKey: 'user' }, assert: () => {}, access: () => ({ assertAllowed: () => {} }) };
  async function write(name: string, data: string) {
    const file = path.join(workspace, name);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, data);
  }
  await write('sample.html', html);
  for (const [name, data] of Object.entries(files)) await write(name, data);
  const original = await captureRemoteFileSnapshot(entry, context.cacheRoot, context.owner, 5242880, context.assert);
  return { dir, entry, write, workspace, context, original,
    capture: (deployed = policy) => captureHtmlPreview(entry, 'sample.html', original, deployed, context) };
}

it('resolves HTML base, nested modules, document fetch and stylesheet URLs without navigation or project files', async () => {
  const f = await fixture('<base href="./app/"><script src="js/app.mjs"></script><link rel="stylesheet" href="css/page.css">'
    + '<link rel="canonical" href="private.json"><a href="private.json">private</a>', {
    'app/js/app.mjs': 'import "./helper.mjs"; fetch("data/state.json")',
    'app/js/helper.mjs': 'export default 1;', 'app/data/state.json': '{}', 'app/css/page.css': '@import "extra.css";', 'app/css/extra.css': 'hr{}',
    'app/js/data/state.json': 'unrelated', 'app/private.json': 'private',
  });
  const legacy = await f.capture();
  expect(legacy.bundle).toBeUndefined();
  expect(legacy.watch.names).toEqual(['app/css/extra.css', 'app/css/page.css']);
  const extended = { ...policy, artifactPreview: { version: '1', types: [] } };
  const capture = await f.capture(extended);
  const archive = unzipSync(await fs.promises.readFile(capture.bundle!.path));
  expect(Object.keys(archive).sort()).toEqual(['app/css/extra.css', 'app/css/page.css', 'app/data/state.json', 'app/js/app.mjs', 'app/js/helper.mjs', 'sample.html']);
  expect((await f.capture(extended)).bundle?.sha256).toBe(capture.bundle?.sha256);
});

it('admits a 100 MiB negotiated ZIP and omits packages above the ZIP or expanded budget', async () => {
  const limit = 100 * 1024 * 1024;
  const legacy = { ...policy, types: [{ ...policy.types[0], maxFileBytes: String(2 * limit) }] };
  const negotiated = { ...legacy, artifactPreview: { version: '1', types: [] } };
  const f = await fixture('<img src="asset.png">', { 'asset.png': 'x' });
  const asset = path.join(f.workspace, 'asset.png');
  const seed = (await f.capture(negotiated)).bundle!;
  // Stored ZIP members grow by one archive byte per source byte, with deterministic headers.
  const assetAtLimit = limit - Number(seed.sizeBytes) + 1;
  await fs.promises.unlink(seed.path);
  await fs.promises.truncate(asset, assetAtLimit);
  expect((await f.capture(legacy)).bundle).toBeUndefined();
  const atLimit = (await f.capture(negotiated)).bundle!;
  expect(atLimit.sizeBytes).toBe(String(limit));
  await fs.promises.unlink(atLimit.path);

  await fs.promises.truncate(asset, assetAtLimit + 1);
  expect((await f.capture(negotiated)).bundle).toBeUndefined();
  await fs.promises.truncate(asset, limit + 1 - Number(f.original.sizeBytes));
  expect((await f.capture(negotiated)).bundle).toBeUndefined();
});

it('observes an unavailable resource and avoids following symlinks while keeping the original deliverable', async () => {
  const f = await fixture('<script src="app.js"></script><link rel="stylesheet" href="assets/a.css">', { 'app.js': 'x=1' });
  const missing = await f.capture();
  expect(missing.bundle).toBeUndefined();
  expect(missing.watch.names).toEqual(['app.js', 'assets/a.css']);
  const outside = path.join(f.dir, 'outside');
  await fs.promises.mkdir(outside);
  await fs.promises.writeFile(path.join(outside, 'a.css'), 'outside{}');
  await fs.promises.symlink(outside, path.join(f.workspace, 'assets'), 'dir');
  expect((await f.capture()).bundle).toBeUndefined();
  await fs.promises.unlink(path.join(f.workspace, 'assets'));
  await f.write('assets/a.css', 'inside{}');
  expect(await htmlWatchSignature(f.entry, missing.watch.names)).not.toBe(missing.watch.signature);
  const capture = await f.capture();
  expect(Buffer.from(unzipSync(await fs.promises.readFile(capture.bundle!.path))['assets/a.css']).toString()).toBe('inside{}');
});

it('keeps an inaccessible sibling and files outside the page directory out of an upload', async () => {
  const f = await fixture('<script src="sensitive.js"></script><link rel="stylesheet" href="../outside.css">', { 'sensitive.js': 'secret' });
  const leases: string[] = [];
  const capture = await captureHtmlPreview(f.entry, 'sample.html', f.original, policy, { ...f.context,
    access: name => { leases.push(name); throw new Error('unavailable'); },
  });
  expect(capture.bundle).toBeUndefined();
  expect(leases).toEqual([path.join(f.workspace, 'sensitive.js')]);
  expect(await fs.promises.readFile(f.original.path, 'utf8')).toContain('sensitive.js');
});

it.each(['../other.js', 'memory/private.js', 'module.wasm', 'https://elsewhere.invalid/fetch.js'])(
  'keeps an original-only publication when a companion would omit an embedded resource (%s)', async dependency => {
    const f = await fixture(`<script src="app.js"></script><script src="${dependency}"></script><a href="private.json">link</a>`, { 'app.js': 'ready()' });
    const result = await f.capture();
    expect(result.bundle).toBeUndefined();
    expect(result.watch.names).toEqual(['app.js']);
  });

it('keeps local styles, scripts and images when fonts are remote and a picture is missing', async () => {
  const html = '<link rel="stylesheet" href="css/site.css"><img src="missing.jpg"><img src="cake.png"><script src="cart.js"></script>';
  const f = await fixture(html, {
    'css/site.css': '@import "https://fonts.invalid/font.css"; body{color:red;background:url(../cake.png)}',
    'cake.png': 'cake', 'cart.js': 'cart()', 'private.json': 'private',
  });
  const result = await f.capture();
  const archive = unzipSync(await fs.promises.readFile(result.bundle!.path));
  expect(Object.keys(archive).sort()).toEqual(['cake.png', 'cart.js', 'css/site.css', 'sample.html']);
  expect(Buffer.from(archive['sample.html']).toString()).toBe(html);
  await f.write('missing.jpg', 'new');
  expect(await htmlWatchSignature(f.entry, result.watch.names)).not.toBe(result.watch.signature);
});

it.each([950, 750])('keeps styles when an image of %i bytes exceeds the expanded or ZIP budget', async size => {
  const f = await fixture('<img src="cake.png"><link rel="stylesheet" href="site.css">', {
    'cake.png': 'x'.repeat(size), 'site.css': 'body{color:red}'.repeat(10),
  });
  const result = await f.capture({ ...policy, types: [{ ...policy.types[0], maxFileBytes: '1050' }] });
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort()).toEqual(['sample.html', 'site.css']);
});

it.each(['missing.js', '../other.js', 'memory/private.js', 'https://elsewhere.invalid/app.js'])(
  'does not publish a partial application when a script is unavailable (%s)', async script => {
    const f = await fixture(`<link rel="stylesheet" href="site.css"><script src="${script}"></script>`, {
      'site.css': 'body{}', 'memory/private.js': 'private',
    });
    expect((await f.capture()).bundle).toBeUndefined();
  });

it.each([850, 600])('preserves imports and scripts before a %i byte image under tight limits', async size => {
  const f = await fixture('<img src="big.jpg"><link rel="stylesheet" href="site.css"><script src="cart.js"></script>', {
    'site.css': '@import "base.css";', 'base.css': 'body{color:red}'.repeat(8), 'cart.js': 'cart()', 'big.jpg': 'x'.repeat(size),
  });
  const result = await f.capture({ ...policy, types: [{ ...policy.types[0], maxFileBytes: '1050' }] });
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort())
    .toEqual(['base.css', 'cart.js', 'sample.html', 'site.css']);
});

it('does not follow a linked image or bypass a disabled bundle policy', async () => {
  const f = await fixture('<link rel="stylesheet" href="site.css"><img src="logo.png">', { 'site.css': 'body{}' });
  const outside = path.join(f.dir, 'outside.png');
  await fs.promises.writeFile(outside, 'private');
  await fs.promises.symlink(outside, path.join(f.workspace, 'logo.png'));
  const result = await f.capture();
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort()).toEqual(['sample.html', 'site.css']);
  const disabled = await f.capture({ ...policy, features: { ...policy.features, htmlPreviewBundle: false } });
  expect(disabled.bundle).toBeUndefined();
  expect(disabled.watch.names).toEqual([]);
});

it('retains the original-only fallback for a missing image without a local stylesheet', async () => {
  const f = await fixture('<script src="app.js"></script><img src="missing.png">', { 'app.js': 'ready()' });
  expect((await f.capture()).bundle).toBeUndefined();
});

it('keeps CSS and JS with extensionless external stylesheets, fonts and images', async () => {
  const html = '<link rel="stylesheet" href="site.css"><link rel="stylesheet" href="https://fonts.invalid/css2?family=Inter">'
    + '<img src="//images.invalid/photo?id=1"><script src="cart.js"></script>';
  const f = await fixture(html, {
    'site.css': '@import "https://fonts.invalid/css?family=Title"; body{background:url(https://images.invalid/cover)}',
    'cart.js': 'document.title="JS PASS"',
  });
  const result = await f.capture();
  expect(result.watch.names).toEqual(['cart.js', 'site.css']);
  const archive = unzipSync(await fs.promises.readFile(result.bundle!.path));
  expect(Object.keys(archive).sort()).toEqual(['cart.js', 'sample.html', 'site.css']);
  expect(Buffer.from(archive['sample.html']).toString()).toBe(html);
});

it('does not treat an external script as a stylesheet based on its suffix', async () => {
  const f = await fixture('<link rel="stylesheet" href="site.css"><script src="https://cdn.invalid/app.css"></script>', {
    'site.css': 'body{}',
  });
  expect((await f.capture()).bundle).toBeUndefined();
});

it('keeps srcset URL commas inside data and CDN URLs without collecting unrelated files', async () => {
  const f = await fixture('<link rel="stylesheet" href="site.css">'
    + '<picture><source srcset="data:image/png;base64,AAAA 1x, large.png 2x">'
    + '<img srcset="https://images.invalid/resize,private.json 1x, small.png 2x"></picture>', {
    'site.css': 'body{}', 'large.png': 'large', 'small.png': 'small', 'private.json': 'unrelated',
  });
  const result = await f.capture();
  expect(result.watch.names).toEqual(['large.png', 'site.css', 'small.png']);
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort())
    .toEqual(['large.png', 'sample.html', 'site.css', 'small.png']);
});

it('resolves quoted CSS filenames with parentheses and ignores commented-out imports', async () => {
  const f = await fixture('<link rel="stylesheet" href="styles/site.css?v=2">', {
    'styles/site.css': '/* @import "old.css"; */ body{background:url("../cake (1).png?v=1#photo")}',
    'cake (1).png': 'picture', 'styles/old.css': 'unused',
  });
  const result = await f.capture();
  expect(result.watch.names).toEqual(['cake (1).png', 'styles/site.css']);
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort())
    .toEqual(['cake (1).png', 'sample.html', 'styles/site.css']);
});

it('keeps local images and scripts for inline-styled pages with a hosted font', async () => {
  const f = await fixture('<style>@import "https://fonts.invalid/css2?family=Display";body{color:red}</style>'
    + '<img src="logo.png"><script src="app.js"></script>', { 'logo.png': 'logo', 'app.js': 'ready()' });
  const result = await f.capture();
  expect(Object.keys(unzipSync(await fs.promises.readFile(result.bundle!.path))).sort())
    .toEqual(['app.js', 'logo.png', 'sample.html']);
});
