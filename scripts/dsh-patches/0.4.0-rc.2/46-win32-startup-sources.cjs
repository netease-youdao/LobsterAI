'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { zstdCompressSync } = require('node:zlib');

// The loose Windows runtime spends most of its first boot opening small
// modules. Snapshot only the installation packages on the startup path, after
// the versioned transforms. No profile, native addon, pnpm or lazy UI chunks.
const startupPatterns = [
  '@deepseek-ai/*/lib/*.{js,mjs}',
  '@deepseek-ai/dsh-{session,llm,plugin-manager,plugin-market,compaction-image-offload}/lib/types/*.js',
  '@deepseek-ai/dsh-session-format-catalog/lib/types/message-projections.js',
  '@deepseek-ai/dsh-token-meter/lib/types/estimate.js',
  '@deepseek-ai/dsh-file-reference/lib/types/grammar.js',
  '@deepseek-ai/dsh-typert-protocol/lib/types/remote-info.js',
  '@deepseek-ai/dsh-plugin-market-index/lib/types/source.js',
  '@earendil-works/pi-{ai,telemetry}/dist/**/*.js',
  '@earendil-works/pi-ai/dist/providers/data/*.json',
  '@earendil-works/pi-ai/dist/providers/data/.manifest.json',
  '@modelcontextprotocol/{client,core}/dist/**/*.mjs',
  '{acorn/dist/acorn.mjs,@js-temporal/polyfill/dist/index.esm.js,jsbi/dist/jsbi-cjs.js,rrule/dist/es5/rrule.js}',
  '{hosted-git-info/lib,chokidar,debug/src,@babel/*/lib,mime-types,which,isexe}/**/*.js',
  '{zod/v4,yaml/dist,undici/lib,semver,ws/lib,@mixmark-io/domino/lib,diff/libesm,commander,picomatch,cross-spawn,negotiator,compression}/**/*.js',
  // Additional entry points actually opened while resolving and mounting the tree.
  '{undici,readdirp,zod,p-limit,yocto-queue,yauzl,safe-buffer,bytes,compressible,mime-db,ms}/index.js',
  '{destroy,on-headers,vary,js-tokens,pend,path-key,shebang-command,shebang-regex}/index.js',
  '{resolve.exports/dist/index,ws/wrapper,unicode-case-folding/index,birpc/dist/index,fflate/esm/index}.mjs',
  '{eventsource-parser/dist/{stream,index},eventsource/dist/index,fuzzysort/fuzzysort,ipaddr.js/lib/ipaddr}.js',
  '{pkce-challenge/dist/index.node,yauzl/fd-slicer,content-type/dist/index,lru-cache/dist/esm/node/index.min,picocolors/picocolors}.js',
  'turndown/lib/turndown.cjs.js',
  '@joplin/turndown-plugin-gfm/lib/turndown-plugin-gfm.cjs.js',
];
// The SDK is normally first imported on the first prompt. Keep its bytes out
// of the boot archive so an idle host pays no SDK loading or retention cost.
const openaiPatterns = [
  'openai/**/*.mjs', 'openai/internal/auth/x509-transport-state.js',
  'partial-json/dist/**/*.js', '@earendil-works/pi-ai/dist/{api,utils}/*.js',
];
const helper = 'lobsterai-startup.mjs';

// The broad DSH source glob also covers unrelated profiles (ACP, SDK, etc.).
// Only warm manifests reachable from the two web bundles. Look up dependencies
// in the physical inventory, never turn manifest keys into filesystem paths.
function inactiveDshPackages(manifests) {
  const packages = new Map(manifests.filter(item => item.name.startsWith('@deepseek-ai/dsh-'))
    .map(item => [path.posix.dirname(item.name), item.bytes]));
  const active = new Set(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
  for (const name of active) {
    const bytes = packages.get(name);
    if (!bytes) return new Set(); // Incomplete installation: keep the source-based selection.
    const pkg = JSON.parse(bytes);
    for (const deps of [pkg.dependencies, pkg.peerDependencies, pkg.optionalDependencies]) {
      for (const dep of Object.keys(deps ?? {})) if (packages.has(dep)) active.add(dep);
    }
  }
  return new Set([...packages.keys()].filter(name => !active.has(name)));
}

// Only the installation's own direct package roots. Never traverse a linked
// package, a profile, pnpm's store, or a package's nested node_modules.
async function installationManifests(cwd, sources) {
  // The loader will open the active modules' manifests again. Reading these
  // in the bounded installation walk keeps those later serial opens warm.
  const activePackages = new Set(sources.map(file => {
    const parts = file.split(path.sep);
    return parts.slice(0, file.startsWith('@') ? 2 : 1).join('/');
  }));
  const dirs = parent => fs.readdirSync(path.join(cwd, parent), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => path.posix.join(parent, entry.name));
  const names = dirs('').flatMap(name => name.startsWith('@') ? dirs(name) : [name])
    .filter(name => !activePackages.has(name) || name.startsWith('@deepseek-ai/dsh-'))
    .map(name => path.join(name, 'package.json'))
    .filter(name => fs.existsSync(path.join(cwd, name)));
  const manifests = await readSources(cwd, names);
  const inactive = inactiveDshPackages(manifests);
  return manifests.filter(item => {
    const name = path.posix.dirname(item.name);
    return !activePackages.has(name) || inactive.has(name);
  });
}

async function readSources(cwd, names) {
  const files = [];
  for (let start = 0; start < names.length; start += 32) {
    const batch = await Promise.all(names.slice(start, start + 32).map(async name => {
      const file = path.join(cwd, name);
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile()) return;
      const bytes = await fs.promises.readFile(file);
      return { name: name.split(path.sep).join('/'), mtimeMs: stat.mtimeMs, bytes };
    }));
    files.push(...batch.filter(Boolean));
  }
  return files;
}

async function buildSources(root, payload, patterns) {
  const cwd = path.join(root, 'node_modules');
  const names = fs.globSync(patterns, { cwd })
    .filter(name => !name.startsWith('@deepseek-ai') ||
      !/^(client\.(?!js$|browser\.js$)|typert\.remote-client)/.test(path.basename(name)));
  const files = await readSources(cwd, names);
  if (patterns === startupPatterns) files.push(...await installationManifests(cwd, names));
  files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const index = files.map(item => [item.name, item.mtimeMs, item.bytes.length]);
  const sources = files.map(item => item.bytes);
  if (!index.length) throw new Error('No Windows startup sources found');
  // A single JSON line followed by raw bytes avoids decoding every dependency
  // into a JS string, including modules the current profile never imports.
  const data = zstdCompressSync(Buffer.concat([Buffer.from(JSON.stringify(index) + '\n'), ...sources]));
  fs.writeFileSync(path.join(root, 'lib', payload), data);
  return createHash('sha256').update(data).digest('hex');
}

if (require.main === module) {
  const root = process.argv[2];
  (async () => {
    const startup = await buildSources(root, 'lobsterai-startup.zst', startupPatterns);
    const openai = await buildSources(root, 'lobsterai-openai.zst', openaiPatterns);
    process.stdout.write(startup + ' ' + openai);
  })();
}

function patchOpenAI(root) {
  for (const name of ['openai-completions', 'openai-responses', 'azure-openai-responses']) {
    const file = path.join(root, 'node_modules/@earendil-works/pi-ai/dist/api', name + '.lazy.js');
    const source = fs.readFileSync(file, 'utf8');
    const load = '() => import("./' + name + '.js")';
    const wrapped = '() => loadOpenAI(' + load + ')';
    if (source.includes(wrapped)) continue;
    if (source.split(load).length !== 2) throw new Error('Unexpected lazy API entry: ' + name);
    const header = 'import { loadOpenAI } from "../../../../../lib/' + helper + '";\n';
    fs.writeFileSync(file, header + source.replace(load, wrapped));
  }
}

function patchInstallationReads(root) {
  // Match the bounded installation walk from patch 26, leaving profile
  // dependencies, skipped bundles and the resolver's live paths alone.
  const file = path.join(root, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const source = fs.readFileSync(file, 'utf8');
  const read = 'JSON.parse(await readFile(item.anchor, "utf8"))';
  const cached = 'JSON.parse(readStartupManifest(item.anchor) ?? await readFile(item.anchor, "utf8"))';
  if (source.includes(cached)) return;
  if (source.split(read).length !== 2) throw new Error('Unexpected DSH installation manifest read');
  const header = 'import { readStartupManifest } from "../../../../lib/' + helper + '";\n';
  fs.writeFileSync(file, header + source.replace(read, cached));
}

module.exports = {
  platform: 'win32',
  description: 'coalesce Windows loose runtime source reads during the initial plugin load',
  apply(root) {
    const file = path.join(root, 'lib', 'bin.js');
    const source = fs.readFileSync(file, 'utf8');
    const signature = /^async function runCli\(options\) \{/m;
    const anchor = 'await (await import("./bin-BZbjGkn1.js")).runCli(options);';
    if (source.split(signature).length !== 2 || source.split(anchor).length !== 2 ||
      source.search(signature) > source.indexOf(anchor)) throw new Error('Unexpected DSH CLI entry');
    const clientFile = path.join(root, 'node_modules/@deepseek-ai/dsh-client-modules/lib/index.js');
    const client = fs.readFileSync(clientFile, 'utf8');
    const read = '() => readFileSync(clientPath)';
    const cached = '() => readStartupClient(baseline) ?? readFileSync(clientPath)';
    if (!client.includes(cached)) {
      if (client.split(read).length !== 2) throw new Error('Unexpected DSH client bundle read');
      const header = 'import { readStartupClient } from "../../../../lib/' + helper + '";\n';
      fs.writeFileSync(clientFile, header + client.replace(read, cached));
    }
    patchInstallationReads(root);
    patchOpenAI(root);
    // Keep the synchronous patch contract and the extra I/O workers local
    // to this one build step. No files are scanned on a cached dev launch.
    const hashes = execFileSync(process.execPath, [__filename, root], {
      encoding: 'utf8', env: { ...process.env, UV_THREADPOOL_SIZE: '16' },
    });
    if (!/^[a-f0-9]{64} [a-f0-9]{64}$/.test(hashes)) throw new Error('Missing Windows runtime sources');
    const [hash, openai] = hashes.split(' ');
    fs.copyFileSync(path.join(__dirname, helper), path.join(root, 'lib', helper));
    const install = 'const startup = enableStartupSources("' + hash + '", "' + openai + '");';
    const previous = /const startup = enableStartupSources\("[a-f0-9]{64}"(?:, "[a-f0-9]{64}")?\);/;
    const patched = previous.test(source) ? source.replace(previous, install) : source
      .replace(signature, 'import { enableStartupSources } from "./' + helper + '";\n$&')
      .replace(anchor, [install, 'try {', '\t' + anchor, '} finally {', '\tstartup?.deregister();', '}'].join('\n\t'));
    fs.writeFileSync(file, patched);
  },
};
