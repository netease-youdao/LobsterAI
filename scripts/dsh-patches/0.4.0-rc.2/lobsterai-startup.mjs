import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

let active;
let openaiHash;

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

function supportsSource({ format, importAttributes }) {
  const attributes = importAttributes ? Object.keys(importAttributes).length : 0;
  if (format === 'json') return attributes === 1 && importAttributes.type === 'json';
  // Node can leave format unset for require() in a package without "type".
  return !attributes && (format === 'module' || format === 'commonjs' || format === undefined);
}

// Keep the original resolver, module identities and on-disk paths. The CLI
// releases this synchronous load hook when runProfile finishes booting.
export function enableStartupSources(hash, providerHash) {
  if (!process.env.LOBSTERAI_DSH_BRIDGE_URL || import.meta.url.includes('/app.asar/')) return;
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
    for (const [name, mtimeMs, size] of JSON.parse(buffer.toString('utf8', 0, end))) {
      files.set(base + name, { mtimeMs, size, source: buffer.subarray(offset, offset + size) });
      offset += size;
    }
    if (offset !== buffer.length) return;
    const prepareMs = Math.round(performance.now() - start);
    let hits = 0;
    const hooks = registerHooks({
      load(url, context, nextLoad) {
        const row = files.get(url);
        if (!row || !supportsSource(context)) return nextLoad(url, context);
        let stat;
        try {
          stat = statSync(new URL(url));
        } catch {
          return nextLoad(url, context);
        }
        if (stat.mtimeMs !== row.mtimeMs || stat.size !== row.size) return nextLoad(url, context);
        hits++;
        return { format: context.format, source: row.source.toString('utf8'), shortCircuit: true };
      },
    });
    active = { files, clients: 0 };
    return {
      deregister() {
        hooks.deregister();
        files.clear();
        const { clients } = active;
        active = undefined;
        process.stderr.write(`[dsh-logger][info][dsh-startup] [DshStartup] pid=${process.pid} stage=${stage} hits=${hits} clients=${clients} prepareMs=${prepareMs}\n`);
      },
    };
  } catch {
    // Missing, truncated or incompatible optional cache: load from disk.
    return undefined;
  }
}
