'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.join(__dirname, '..');
const OUTPUT_ROOT = path.join(PROJECT_ROOT, 'resources', 'darkline-web');
const BASE_URL = (process.env.DARKLINE_WEB_URL || 'https://anoma.ly/darkline/app/').replace(/\/$/, '') + '/';
const USER_AGENT = 'LobsterAI-Darkline-Web-Setup/1.0';

function isLocalAsset(value) {
  return value && (value.startsWith('./') || value.startsWith('../'));
}

function extractReferences(text, extension) {
  const references = new Set();
  const patterns = extension === '.html'
    ? [/(?:src|href)=["']([^"']+)["']/g]
    : [/(?:from|import\(|url\()[\s'"`]*([^\s'"`)]+)[\s'"`)]+/g, /(?:src|href)=["']([^"']+)["']/g];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (isLocalAsset(match[1])) references.add(match[1]);
    }
  }
  return references;
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error(`Darkline Web download failed with HTTP ${response.status}: ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

function outputPathFor(relativePath) {
  const normalized = path.posix.normalize(relativePath).replace(/^\.\//, '');
  if (!normalized || normalized === '..' || /[\\:]/.test(relativePath)
    || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Darkline Web asset escapes the app root: ${relativePath}`);
  }
  return path.join(OUTPUT_ROOT, ...normalized.split('/'));
}

function validCache() {
  try {
    const { source, files } = JSON.parse(fs.readFileSync(path.join(OUTPUT_ROOT, 'version.json'), 'utf8'));
    return source === BASE_URL && files.some(file => file.path === 'index.html')
      && files.some(file => file.path.endsWith('.wasm'))
      && files.every(file => {
        const target = outputPathFor(file.path);
        return fs.statSync(target).size === file.bytes
          && crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') === file.sha256;
      });
  } catch {
    return false;
  }
}

async function main() {
  if (process.env.DARKLINE_SKIP_WEB === '1') {
    console.log('[Darkline] Web viewer setup skipped by DARKLINE_SKIP_WEB=1');
    return;
  }
  if (process.env.DARKLINE_WEB_FORCE !== '1' && validCache()) {
    console.log('[Darkline] Reusing Web viewer assets');
    return;
  }
  const queue = ['index.html'];
  const seen = new Set();
  const files = [];
  while (queue.length > 0) {
    const relativePath = queue.shift();
    if (seen.has(relativePath)) continue;
    outputPathFor(relativePath);
    seen.add(relativePath);
    const bytes = await download(new URL(relativePath, BASE_URL).href);
    files.push({ relativePath, bytes });
    const extension = path.posix.extname(relativePath).toLowerCase();
    if (!['.html', '.js', '.css', '.webmanifest'].includes(extension)) continue;
    const text = bytes.toString('utf8');
    for (const reference of extractReferences(text, extension)) {
      let resolved;
      try {
        resolved = new URL(reference, new URL(relativePath, BASE_URL));
      } catch {
        console.warn(`[Darkline] Skipping invalid asset reference ${reference} from ${relativePath}`);
        continue;
      }
      const base = new URL(BASE_URL);
      if (resolved.origin !== base.origin || !resolved.href.startsWith(BASE_URL)) continue;
      const next = decodeURIComponent(resolved.href.slice(BASE_URL.length).split('#')[0].split('?')[0]);
      if (next && !seen.has(next)) queue.push(next);
    }
  }

  if (!files.some(file => file.relativePath.endsWith('.wasm') && file.bytes.readUInt32LE(0) === 0x6d736100)) {
    throw new Error('Darkline Web assets are missing the WASM module');
  }
  fs.rmSync(OUTPUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT_ROOT, { recursive: true });
  const manifest = [];
  for (const file of files) {
    const target = outputPathFor(file.relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.bytes);
    manifest.push({ path: file.relativePath, bytes: file.bytes.length, sha256: crypto.createHash('sha256').update(file.bytes).digest('hex') });
  }
  fs.writeFileSync(path.join(OUTPUT_ROOT, 'version.json'), JSON.stringify({ source: BASE_URL, files: manifest }, null, 2) + '\n');
  console.log(`[Darkline] Installed Web viewer with ${files.length} assets (${manifest.reduce((sum, file) => sum + file.bytes, 0)} bytes)`);
}

main().catch(error => {
  console.error(`[Darkline] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
