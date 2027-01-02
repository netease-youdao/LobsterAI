import { createHash } from 'node:crypto';
import { close, lstatSync, open, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

let active;
let openaiHash;

// DSH passes the real installation path after resolving the declaring
// package. A changed, linked or missing file must use the ordinary read,
// including its normal parse and permission errors.
export function readStartupManifest(anchor) {
  if (!active?.manifests.size) return;
  const row = active.manifests.get(pathToFileURL(anchor).href);
  if (!row) return;
  let stat;
  try {
    stat = lstatSync(anchor);
  } catch {
    return;
  }
  if (!stat.isFile() || stat.mtimeMs !== row.mtimeMs || stat.size !== row.size) return;
  active.manifestHits++;
  return row.source.toString('utf8');
}

// The UI scripts are raw bytes, not imports. Use DSH's own pre-read baseline
// and detach the retained bundle so it cannot keep the entire archive alive.
export function readStartupClient(baseline) {
  if (!active) return;
  const row = active.files.get(pathToFileURL(baseline.path).href);
  if (row && baseline.mtimeMs === row.mtimeMs && baseline.size === row.size) {
    active.clients++;
    return Buffer.from(row.source);
  }
}

// ESM imports of untyped .js dependencies can arrive with a null format.
// Only supply a format for these pinned CommonJS entries. Other ambiguous
// modules must still go through Node's own format detection.
const commonJsImports = new Set([
  'semver/index.js', 'undici/index.js', 'hosted-git-info/lib/index.js', 'picomatch/index.js',
  'ws/lib/stream.js', 'ws/lib/extension.js', 'ws/lib/permessage-deflate.js', 'ws/lib/receiver.js',
  'ws/lib/sender.js', 'ws/lib/subprotocol.js', 'ws/lib/websocket.js', 'ws/lib/websocket-server.js',
  'jsbi/dist/jsbi-cjs.js', 'rrule/dist/es5/rrule.js', 'compression/index.js', 'negotiator/index.js',
  'mime-types/index.js', 'cross-spawn/index.js', 'yauzl/index.js',
  'turndown/lib/turndown.cjs.js', '@joplin/turndown-plugin-gfm/lib/turndown-plugin-gfm.cjs.js',
]);

function supportsSource(format, importAttributes) {
  const attributes = importAttributes ? Object.keys(importAttributes).length : 0;
  if (format === 'json') return attributes === 1 && importAttributes.type === 'json';
  // Node can leave format unset for require() in a package without "type".
  return !attributes && (format === 'module' || format === 'commonjs' || format === undefined);
}

// These manifests are read synchronously by Node before DSH starts walking
// installation dependencies. Overlap their first open with archive decoding.
// Node still resolves every import and reads the real files.
const bootstrapPackages = [
  '@deepseek-ai/dsh-app-boot', '@deepseek-ai/cordis', '@deepseek-ai/cosmokit',
  '@deepseek-ai/cordis-plugin-loader', 'yaml', '@deepseek-ai/cordis-plugin-group',
  '@deepseek-ai/dsh-home-paths', '@deepseek-ai/dsh-launch-environment',
  '@deepseek-ai/dsh-official-bundles', '@deepseek-ai/dsh-native-command',
  'semver', '@deepseek-ai/dsh-atomic-write', '@deepseek-ai/dsh-error',
  'resolve.exports', 'commander', '@deepseek-ai/dsh-http-proxy',
  '@deepseek-ai/dsh-cmdline', 'undici', '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
];

function primeBootstrap() {
  for (const name of bootstrapPackages) {
    const file = new URL('../node_modules/' + name + '/package.json', import.meta.url);
    open(file, 'r', (error, fd) => {
      if (!error) close(fd, () => {});
    });
  }
}

// The standalone web command and the upgrade gate's app-owned profile both
// launch a web server without a desktop bridge. Only match the leading profile,
// so plugin arguments and option values cannot trigger startup work.
function isWebLaunch(args) {
  const [first, second] = args;
  const profile = first === '--profile' ? second : first?.replace(/^--profile=/, '');
  if (profile !== 'web' && profile !== 'lobsterai') return false;
  const skip = ['--dump-config', '--dump-config-schema', '--dump-default-config', '--version', '-V', '--help', '-h'];
  return !args.some(arg => skip.includes(arg));
}

// Keep the original resolver, module identities and on-disk paths. The CLI
// releases this synchronous load hook when runProfile finishes booting.
export function enableStartupSources(hash, providerHash) {
  if (import.meta.url.includes('/app.asar/')) return;
  if (!process.env.LOBSTERAI_DSH_BRIDGE_URL && !isWebLaunch(process.argv.slice(2))) return;
  primeBootstrap();
  openaiHash = providerHash;
  return installSources('./lobsterai-startup.zst', hash, 'startup-sources');
}

// All three OpenAI-compatible lazy entrypoints use the same SDK graph. Keep
// the hook scoped to the first import, never the request or its result stream.
export async function loadOpenAI(load) {
  if (!openaiHash) return load();
  const hash = openaiHash;
  openaiHash = undefined;
  const sources = installSources('./lobsterai-openai.zst', hash, 'openai-sources');
  try {
    return await load();
  } finally {
    sources?.deregister();
  }
}

function installSources(file, hash, stage) {
  if (active) return;
  const start = performance.now();
  const base = new URL('../node_modules/', import.meta.url).href;
  try {
    const data = readFileSync(new URL(file, import.meta.url));
    if (createHash('sha256').update(data).digest('hex') !== hash) return;
    const buffer = zstdDecompressSync(data, { maxOutputLength: 96 * 1024 * 1024 });
    const end = buffer.indexOf(10);
    let offset = end + 1;
    const files = new Map();
    // Keep package manifests out of the module loader's JSON imports.
    const manifests = new Map();
    for (const [name, mtimeMs, size] of JSON.parse(buffer.toString('utf8', 0, end))) {
      const table = name.endsWith('/package.json') ? manifests : files;
      table.set(base + name, { mtimeMs, size, source: buffer.subarray(offset, offset + size) });
      offset += size;
    }
    if (offset !== buffer.length) return;
    const prepareMs = Math.round(performance.now() - start);
    let hits = 0;
    const hooks = registerHooks({
      load(url, context, nextLoad) {
        const row = files.get(url);
        if (!row) return nextLoad(url, context);
        const format = context.format === null && commonJsImports.has(url.slice(base.length))
          ? 'commonjs' : context.format;
        if (!supportsSource(format, context.importAttributes)) return nextLoad(url, context);
        let stat;
        try {
          stat = statSync(new URL(url));
        } catch {
          return nextLoad(url, context);
        }
        if (stat.mtimeMs !== row.mtimeMs || stat.size !== row.size) return nextLoad(url, context);
        hits++;
        return { format, source: row.source.toString('utf8'), shortCircuit: true };
      },
    });
    active = { files, manifests, clients: 0, manifestHits: 0 };
    return {
      deregister() {
        hooks.deregister();
        files.clear();
        manifests.clear();
        const { clients, manifestHits } = active;
        active = undefined;
        if (process.env.LOBSTERAI_DSH_BRIDGE_URL) {
          process.stderr.write(`[dsh-logger][info][dsh-startup] [DshStartup] pid=${process.pid} stage=${stage} hits=${hits} clients=${clients} prepareMs=${prepareMs} manifestHits=${manifestHits}\n`);
        }
      },
    };
  } catch {
    // Missing, truncated or incompatible optional cache: load from disk.
    return undefined;
  }
}
