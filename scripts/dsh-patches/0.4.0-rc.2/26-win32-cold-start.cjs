'use strict';

const fs = require('node:fs');
const path = require('node:path');

function replace(source, before, after, count = 1) {
  if (source.split(before).length !== count + 1) {
    throw new Error('Unexpected DSH cold-start patch site: ' + before);
  }
  return source.replaceAll(before, after);
}

// First opens on Windows can take tens of milliseconds even for tiny files.
// Batch only the immutable installation manifests. Reserve links on discovery
// and expand in FIFO order, so completion order cannot change the winning parent.
function patchBoot(source) {
  if (source.includes('async function collectInstallationScopePackages(')) return source;
  const start = source.indexOf('function collectInstallationScopePackages(');
  const end = source.indexOf('\treturn {\n\t\tpackageNames: new Set(links.keys()),', start);
  if (start < 0 || end < 0 || !source.includes('readFile, realpath')) throw new Error('Unexpected DSH installation resolver');
  // libuv has initialized by the time this ESM module runs. Consume both
  // injected defaults before loadLayeredEnv snapshots inherited variables
  // or reads .env for tools spawned later in the session.
  const poolSetup = [
    'let lobsteraiStartupPool = process.platform === "win32" && ["16", "32"].includes(process.env.DSH_LOBSTERAI_STARTUP_POOL);',
    'if (lobsteraiStartupPool) {',
    '\tif (process.env.UV_THREADPOOL_SIZE === process.env.DSH_LOBSTERAI_STARTUP_POOL) delete process.env.UV_THREADPOOL_SIZE;',
    '\tdelete process.env.DSH_LOBSTERAI_STARTUP_POOL;',
    '}',
    '',
  ].join('\n');
  let walk = source.slice(start, end);
  // Refill after each eight ordered entries. A slow read in a later group
  // need not block the next reads. A synchronous archive hit (patch 46)
  // consumes no I/O slot. Bound the total lookahead even for a fully cached
  // queue, releasing slots in order rather than on out-of-order completion.
  // Observe rejections immediately in case an earlier group aborts the
  // walk, but await the original promises below.
  walk = replace(walk, 'for (let next = queue.shift(); next !== void 0; next = queue.shift())',
    'const wideBatch = lobsteraiStartupPool;\n' +
    '\tlobsteraiStartupPool = false;\n' +
    '\tconst readAhead = wideBatch ? 48 : 8;\n' +
    '\tlet reserved = 0;\n' +
    '\tconst pending = [];\n' +
    '\tconst readItem = async (item) => {\n' +
    '\t\tif (item.manifest === void 0) item.manifest = JSON.parse(await readFile(item.anchor, "utf8"));\n' +
    '\t};\n' +
    '\twhile (queue.length) {\n' +
    '\t\twhile (reserved < readAhead && pending.length < Math.min(queue.length, wideBatch ? 96 : 8)) {\n' +
    '\t\t\tconst item = queue[pending.length];\n' +
    '\t\t\tconst reading = readItem(item);\n' +
    '\t\t\titem.reserved = item.manifest === void 0;\n' +
    '\t\t\tif (item.reserved) reserved++;\n' +
    '\t\t\tif (wideBatch) void reading.catch(() => {});\n' +
    '\t\t\tpending.push(reading);\n' +
    '\t\t}\n' +
    '\t\tconst batch = queue.splice(0, 8);\n' +
    '\t\tawait Promise.all(pending.splice(0, batch.length));\n' +
    '\t\tfor (const next of batch) {\n' +
    '\t\t\tif (next.reserved) reserved--;\n' +
    '\t\t\tif (next.name !== void 0) versions.set(next.name, next.manifest.version);');
  walk = replace(walk, ' : readPackageManifest(manifestPath);', ' : void 0;');
  walk = replace(walk, 'versions.set(dep, manifest.version);\n\t\tqueue.push({', 'queue.push({\n\t\t\tname: dep,');
  const result = source.slice(0, start) + poolSetup + 'async ' + walk + '\t\t}\n\t}\n' + source.slice(end);
  return replace(result, '= collectInstallationScopePackages(installAnchor,', '= await collectInstallationScopePackages(installAnchor,');
}

// Keep the Cordis service and execution environment probes eager. Only the two
// synchronous reporter factories need the OTLP exporters and HTTP client.
function splitReporters(source, reporterFile) {
  if (source.includes('requireReporter("./lobsterai-reporters.mjs")')) {
    if (!fs.existsSync(reporterFile)) throw new Error('Missing DSH reporter module');
    return { service: source };
  }
  const [imports, probes, session, service] = [
    'import { addAbortListener } from "node:events";',
    '//#region lib/types/probe.js',
    '//#region lib/types/session-log.js',
    '//#region lib/types/index.js',
  ].map(anchor => source.indexOf(anchor));
  if (!(imports > 0 && imports < probes && probes < session && session < service)) {
    throw new Error('Unexpected DSH OTel module layout');
  }
  const reporters = source.slice(imports, probes) + source.slice(session, service) +
    'export { EventLogReporter, SessionLogReporter };\n';
  let main = source.slice(0, imports) + 'import { createRequire } from "node:module";\n' +
    'const requireReporter = createRequire(import.meta.url);\n' + source.slice(probes, session) + source.slice(service);
  for (const name of ['EventLogReporter', 'SessionLogReporter']) {
    const construct = 'return new ' + name + '(options);';
    main = replace(main, construct, 'const { ' + name + ' } = requireReporter("./lobsterai-reporters.mjs");\n\t\t' + construct);
  }
  return { service: main, reporters };
}

function patchPluginManager(source) {
  const lazy = '(await import("execa")).execa(';
  if (source.includes(lazy)) return source;
  // Await the import, not the child. Some callers attach listeners before awaiting exit.
  return replace(replace(source, 'import { execa } from "execa";\n', ''), 'execa(', lazy, 7);
}

module.exports = {
  platform: 'win32',
  description: 'batch installation reads and defer unused OTel exporters and plugin subprocess dependencies',
  apply(runtimeRoot) {
    const entry = name => path.join(runtimeRoot, 'node_modules/@deepseek-ai', name, 'lib/index.js');
    const boot = entry('dsh-app-boot');
    const otel = entry('dsh-otel');
    const plugins = entry('dsh-plugin-manager');
    const reporterFile = path.join(path.dirname(otel), 'lobsterai-reporters.mjs');
    const { service, reporters } = splitReporters(fs.readFileSync(otel, 'utf8'), reporterFile);
    const edits = [
      [boot, patchBoot(fs.readFileSync(boot, 'utf8'))],
      [plugins, patchPluginManager(fs.readFileSync(plugins, 'utf8'))],
      [otel, service],
    ];
    if (reporters) fs.writeFileSync(reporterFile, reporters);
    for (const [file, content] of edits) {
      if (content !== fs.readFileSync(file, 'utf8')) fs.writeFileSync(file, content);
    }
  },
};
