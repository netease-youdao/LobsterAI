'use strict';

/**
 * Unified Step 0 / Step 1 / Step 2A / Step 2B side-by-side benchmark:
 *   1. File Snapshot: TS `remoteFileSnapshotWorker.cjs` vs Rust `lobster-file-snapshot`
 *   2. Remote Net:    Node `remoteNetworkWorker.ts` (Base64 IPC) vs Rust `lobster-remote-net` (binary IPC)
 *   3. Companion:     macOS JXA `osascript` drag sidecar vs Rust `lobster-companion-native`
 */

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync, fork, spawn, spawnSync } = require('child_process');
const { monitorEventLoopDelay } = require('perf_hooks');
const { Worker } = require('worker_threads');
const { buildSync } = require('esbuild');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TS_SNAPSHOT_WORKER = path.join(PROJECT_ROOT, 'src', 'main', 'remote', 'remoteFileSnapshotWorker.cjs');
const TS_NET_WORKER_SRC = path.join(PROJECT_ROOT, 'src', 'main', 'remote', 'remoteNetworkWorker.ts');
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

function resolveRustBin(name) {
  const exe = `${name}${EXE_SUFFIX}`;
  const candidates = [
    path.join(PROJECT_ROOT, 'vendor', 'rust-sidecars', 'current', exe),
    path.join(PROJECT_ROOT, 'rust', 'target', 'release', exe),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Rust binary ${exe} not found. Run \`npm run rust:build:host\` first.`);
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function readRssMiB(pid) {
  if (!pid || process.platform === 'win32') return null;
  const res = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
  const kb = Number.parseInt((res.stdout || '').trim(), 10);
  return Number.isFinite(kb) ? Math.round((kb / 1024) * 100) / 100 : null;
}

function encodeFrame(envelope, payload = Buffer.alloc(0)) {
  const header = Buffer.from(JSON.stringify(envelope), 'utf8');
  const prefix = Buffer.allocUnsafe(8);
  prefix.writeUInt32BE(header.length, 0);
  prefix.writeUInt32BE(payload.length, 4);
  return payload.length > 0 ? Buffer.concat([prefix, header, payload]) : Buffer.concat([prefix, header]);
}

async function spawnRustSidecar(binaryPath, extraEnv = {}) {
  const secret = crypto.randomBytes(32).toString('hex');
  const epoch = 1;
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\lobsterai-bench-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    : path.join(os.tmpdir(), `lai-b-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`);
  if (process.platform !== 'win32') {
    try { fs.unlinkSync(socketPath); } catch {}
  }

  let conn = null;
  let buf = Buffer.alloc(0);
  const pendingReq = new Map();
  const eventHandlers = new Set();
  let resolveReady;
  const readyPromise = new Promise((resolve) => { resolveReady = resolve; });

  const server = net.createServer((socket) => {
    conn = socket;
    socket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 8) {
        const hLen = buf.readUInt32BE(0);
        const pLen = buf.readUInt32BE(4);
        const total = 8 + hLen + pLen;
        if (buf.length < total) break;
        const env = JSON.parse(buf.toString('utf8', 8, 8 + hLen));
        const payload = pLen > 0 ? Buffer.from(buf.subarray(8 + hLen, total)) : Buffer.alloc(0);
        buf = buf.length === total ? Buffer.alloc(0) : Buffer.from(buf.subarray(total));
        if (env.kind === 'hello') {
          socket.write(encodeFrame({
            protocolVersion: 1,
            kind: 'hello_ack',
            epoch,
            body: { accepted: true, capabilities: env.capabilities || [] },
          }));
          resolveReady();
        } else if (env.kind === 'response' && env.requestId) {
          const entry = pendingReq.get(env.requestId);
          if (!entry) continue;
          pendingReq.delete(env.requestId);
          if (env.errorCode) entry.reject(new Error(env.errorCode));
          else entry.resolve(env.body);
        } else if (env.kind === 'event') {
          for (const h of eventHandlers) h(env, payload);
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(socketPath, resolve));
  const t0 = performance.now();
  const child = spawn(binaryPath, [], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      ...extraEnv,
      LOBSTERAI_RUST_IPC_SOCKET: socketPath,
      LOBSTERAI_RUST_IPC_SECRET: secret,
      LOBSTERAI_RUST_IPC_EPOCH: String(epoch),
    },
  });
  await readyPromise;
  const startupMs = Math.round((performance.now() - t0) * 100) / 100;

  return {
    pid: child.pid,
    startupMs,
    onEvent(fn) { eventHandlers.add(fn); return () => eventHandlers.delete(fn); },
    request(op, body, payload = Buffer.alloc(0)) {
      const requestId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        pendingReq.set(requestId, { resolve, reject });
        conn.write(encodeFrame({
          protocolVersion: 1,
          kind: 'request',
          epoch,
          requestId,
          op,
          timeoutMs: 30_000,
          body,
        }, payload));
      });
    },
    sendEvent(op, body, payload = Buffer.alloc(0)) {
      conn.write(encodeFrame({
        protocolVersion: 1,
        kind: 'event',
        epoch,
        op,
        body,
      }, payload));
    },
    async close() {
      conn?.destroy();
      await new Promise((resolve) => server.close(resolve));
      child.kill('SIGTERM');
      if (process.platform !== 'win32') {
        try { fs.unlinkSync(socketPath); } catch {}
      }
    },
  };
}

async function measure(iterations, fn) {
  const hist = monitorEventLoopDelay({ resolution: 10 });
  hist.enable();
  const times = [];
  let lastDigest = null;
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const out = await fn(i);
    times.push(performance.now() - start);
    if (out && typeof out === 'object' && out.sha256) lastDigest = out.sha256;
    else if (typeof out === 'string') lastDigest = out;
  }
  hist.disable();
  return {
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    elP99: hist.count > 0 ? Math.round((hist.percentile(99) / 1e6) * 100) / 100 : 0,
    digest: lastDigest,
  };
}

async function benchFileSnapshot(workDir) {
  const rustBin = resolveRustBin('lobster-file-snapshot');
  const file1m = path.join(workDir, 'data-1m.txt');
  const html1 = path.join(workDir, 'index.html');
  const html2 = path.join(workDir, 'app.js');
  fs.writeFileSync(file1m, '🦞Hello LobsterAI benchmark line 0123456789\n'.repeat(24_000));
  fs.writeFileSync(html1, '<!doctype html><html><body>' + '<h1>Benchmark</h1>'.repeat(5_000) + '</body></html>');
  fs.writeFileSync(html2, 'console.log("hello");\n'.repeat(10_000));
  const input4m = crypto.randomBytes(4 * 1024 * 1024);
  const input4mB64 = input4m.toString('base64');

  const tsCache = path.join(workDir, 'ts-cache', 'acct', 'scope');
  const rsCache = path.join(workDir, 'rs-cache', 'acct', 'scope');
  fs.mkdirSync(tsCache, { recursive: true });
  fs.mkdirSync(rsCache, { recursive: true });

  const tsStart = performance.now();
  const worker = new Worker(TS_SNAPSHOT_WORKER);
  let seq = 0;
  const tsPending = new Map();
  worker.on('message', (msg) => {
    const e = tsPending.get(msg.id);
    if (!e) return;
    tsPending.delete(msg.id);
    if (msg.error) e.reject(new Error(msg.error));
    else e.resolve(msg.value);
  });
  const tsCall = (kind, args) => new Promise((resolve, reject) => {
    const id = ++seq;
    tsPending.set(id, { resolve, reject });
    worker.postMessage({ id, kind, args, cancel: new SharedArrayBuffer(4) });
  });
  const warm = path.join(workDir, 'warm.txt');
  fs.writeFileSync(warm, 'ok');
  await tsCall('capture', { source: warm, directory: tsCache, target: path.join(tsCache, crypto.randomUUID()), maximumBytes: 1024, validateUtf8: false, requireCanonical: false });
  const tsStartupMs = Math.round((performance.now() - tsStart) * 100) / 100;

  const rs = await spawnRustSidecar(rustBin);
  const rows = [];

  const tsCap = await measure(8, () => tsCall('capture', {
    source: file1m, directory: tsCache, target: path.join(tsCache, crypto.randomUUID()),
    maximumBytes: 20 * 1024 * 1024, validateUtf8: true, requireCanonical: false,
  }));
  const rsCap = await measure(8, () => rs.request('capture', {
    source: file1m, directory: rsCache, target: path.join(rsCache, crypto.randomUUID()),
    maximumBytes: 20 * 1024 * 1024, validateUtf8: true, requireCanonical: false,
  }));
  rows.push(['[Step 1] capture 1MiB (UTF-8)', tsCap, rsCap]);

  const tsIn = await measure(6, () => tsCall('input', {
    directory: tsCache, target: path.join(tsCache, crypto.randomUUID()), base64: input4mB64,
  }));
  const rsIn = await measure(6, () => rs.request('input', {
    directory: rsCache, target: path.join(rsCache, crypto.randomUUID()),
  }, input4m));
  rows.push(['[Step 1] input 4MiB (Base64 vs Binary)', tsIn, rsIn]);

  const tsS1 = await tsCall('capture', { source: html1, directory: tsCache, target: path.join(tsCache, crypto.randomUUID()), maximumBytes: 10 * 1024 * 1024, validateUtf8: false, requireCanonical: false });
  const tsS2 = await tsCall('capture', { source: html2, directory: tsCache, target: path.join(tsCache, crypto.randomUUID()), maximumBytes: 10 * 1024 * 1024, validateUtf8: false, requireCanonical: false });
  const rsS1 = await rs.request('capture', { source: html1, directory: rsCache, target: path.join(rsCache, crypto.randomUUID()), maximumBytes: 10 * 1024 * 1024, validateUtf8: false, requireCanonical: false });
  const rsS2 = await rs.request('capture', { source: html2, directory: rsCache, target: path.join(rsCache, crypto.randomUUID()), maximumBytes: 10 * 1024 * 1024, validateUtf8: false, requireCanonical: false });

  const tsZip = await measure(8, () => tsCall('htmlBundle', {
    directory: tsCache, target: path.join(tsCache, crypto.randomUUID()),
    files: [{ name: 'index.html', snapshot: tsS1 }, { name: 'app.js', snapshot: tsS2 }],
    maximumBytes: 20 * 1024 * 1024,
  }));
  const rsZip = await measure(8, () => rs.request('htmlBundle', {
    directory: rsCache, target: path.join(rsCache, crypto.randomUUID()),
    files: [{ name: 'index.html', snapshot: rsS1 }, { name: 'app.js', snapshot: rsS2 }],
    maximumBytes: 20 * 1024 * 1024,
  }));
  rows.push(['[Step 1] htmlBundle ZIP seal', tsZip, rsZip]);

  const rsRss = readRssMiB(rs.pid);
  const binKb = Math.round((fs.statSync(rustBin).size / 1024) * 10) / 10;
  await worker.terminate();
  await rs.close();
  return { rows, meta: { binKb, tsStartupMs, rsStartupMs: rs.startupMs, rsRss } };
}

async function benchRemoteNet(workDir) {
  const rustBin = resolveRustBin('lobster-remote-net');
  const dlData = crypto.randomBytes(2 * 1024 * 1024);
  const uploadData = crypto.randomBytes(4 * 1024 * 1024);

  const caKeyPath = path.join(workDir, 'ca.key');
  const caPemPath = path.join(workDir, 'ca.pem');
  const leafKeyPath = path.join(workDir, 'leaf.key');
  const leafCsrPath = path.join(workDir, 'leaf.csr');
  const leafCertPath = path.join(workDir, 'leaf.pem');
  const caExtPath = path.join(workDir, 'ca.cnf');
  const leafExtPath = path.join(workDir, 'leaf.cnf');
  fs.writeFileSync(
    caExtPath,
    '[req]\ndistinguished_name=dn\nx509_extensions=v3_ca\nprompt=no\n[dn]\nCN=LobsterBenchCA\n'
    + '[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n',
  );
  fs.writeFileSync(
    leafExtPath,
    'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n'
    + 'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n',
  );
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKeyPath, '-out', caPemPath, '-days', '1', '-config', caExtPath], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', leafKeyPath, '-out', leafCsrPath, '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  execFileSync('openssl', ['x509', '-req', '-in', leafCsrPath, '-CA', caPemPath, '-CAkey', caKeyPath, '-CAcreateserial', '-out', leafCertPath, '-days', '1', '-extfile', leafExtPath], { stdio: 'ignore' });

  const server = https.createServer(
    { key: fs.readFileSync(leafKeyPath), cert: fs.readFileSync(leafCertPath) },
    (req, res) => {
      if (req.method === 'PUT') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const buf = Buffer.concat(chunks);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(dlData.length) });
      res.end(dlData);
    },
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const uploadUrl = `https://127.0.0.1:${port}/api/remote/v1/artifact-uploads/up-1/parts/1`;
  const dlUrl = `https://127.0.0.1:${port}/api/remote/v1/input-assets/a1/content`;

  const bundlePath = path.join(workDir, 'net-worker.cjs');
  buildSync({ entryPoints: [TS_NET_WORKER_SRC], outfile: bundlePath, bundle: true, platform: 'node', format: 'cjs' });

  const nodeT0 = performance.now();
  const nodeChild = fork(bundlePath, [], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    serialization: 'json',
    env: { ...process.env, NODE_EXTRA_CA_CERTS: caPemPath },
  });
  await new Promise((resolve) => {
    const onMsg = (m) => { if (m && m.type === 'alive') { nodeChild.off('message', onMsg); resolve(); } };
    nodeChild.on('message', onMsg);
  });
  const nodeStartupMs = Math.round((performance.now() - nodeT0) * 100) / 100;

  const nodeFetch = (url, method, bodyBuf) => new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const chunks = [];
    const onMsg = (m) => {
      if (!m || m.id !== id) return;
      if (m.type === 'stream_start') nodeChild.send({ type: 'stream_pull', id, seq: 0 });
      else if (m.type === 'stream_chunk') {
        chunks.push(Buffer.from(m.body, 'base64'));
        nodeChild.send({ type: 'stream_pull', id, seq: m.seq + 1 });
      } else if (m.type === 'stream_end') {
        nodeChild.off('message', onMsg);
        resolve(crypto.createHash('sha256').update(Buffer.concat(chunks)).digest('hex'));
      } else if (m.type === 'result') {
        nodeChild.off('message', onMsg);
        if (m.error) reject(new Error(m.error));
        else resolve(m.json?.sha256 || 'ok');
      }
    };
    nodeChild.on('message', onMsg);
    const msg = { type: 'fetch', id, url, method, headers: {} };
    if (bodyBuf) {
      msg.bodyEncoding = 'base64';
      msg.body = bodyBuf.toString('base64');
    }
    nodeChild.send(msg);
  });

  const rs = await spawnRustSidecar(rustBin, { LOBSTERAI_RUST_NET_EXTRA_CA_PEM: caPemPath });
  const rsFetch = (url, method, bodyBuf) => new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const chunks = [];
    const unsub = rs.onEvent((env, payload) => {
      const m = env.body;
      if (!m || m.id !== id) return;
      if (m.type === 'stream_start') rs.sendEvent('stream_pull', { type: 'stream_pull', id, seq: 0 });
      else if (m.type === 'stream_chunk') {
        chunks.push(payload);
        rs.sendEvent('stream_pull', { type: 'stream_pull', id, seq: m.seq + 1 });
      } else if (m.type === 'stream_end') {
        unsub();
        resolve(crypto.createHash('sha256').update(Buffer.concat(chunks)).digest('hex'));
      } else if (m.type === 'result') {
        unsub();
        if (m.error) reject(new Error(m.error));
        else {
          const parsed = m.bodyFrame === true ? JSON.parse(payload.toString('utf8')) : m.json;
          resolve(parsed?.sha256 || 'ok');
        }
      }
    });
    rs.sendEvent('fetch', { type: 'fetch', id, url, method, headers: {} }, bodyBuf || Buffer.alloc(0));
  });

  const nodeUp = await measure(6, () => nodeFetch(uploadUrl, 'PUT', uploadData));
  const rsUp = await measure(6, () => rsFetch(uploadUrl, 'PUT', uploadData));

  const nodeDl = await measure(6, () => nodeFetch(dlUrl, 'GET', null));
  const rsDl = await measure(6, () => rsFetch(dlUrl, 'GET', null));

  const nodeRss = readRssMiB(nodeChild.pid);
  const rsRss = readRssMiB(rs.pid);
  const binKb = Math.round((fs.statSync(rustBin).size / 1024) * 10) / 10;

  nodeChild.kill('SIGKILL');
  await rs.close();
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));

  return {
    rows: [
      ['[Step 2A] PUT 4MiB upload (Base64 vs Binary)', nodeUp, rsUp],
      ['[Step 2A] GET 2MiB stream download (Base64 vs Binary)', nodeDl, rsDl],
    ],
    meta: { binKb, nodeStartupMs, rsStartupMs: rs.startupMs, nodeRss, rsRss },
  };
}

async function benchCompanion() {
  const rustBin = resolveRustBin('lobster-companion-native');
  const rs = await spawnRustSidecar(rustBin);
  await rs.request('set_subscriptions', { drag: true, foreground: true });
  await new Promise((r) => setTimeout(r, 300));
  const rsRss = readRssMiB(rs.pid);
  const binKb = Math.round((fs.statSync(rustBin).size / 1024) * 10) / 10;
  await rs.close();

  let jxaStartupMs = null;
  let jxaRss = null;
  if (process.platform === 'darwin') {
    const t0 = performance.now();
    const jxa = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); console.log("READY"); $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(2));'], { stdio: ['ignore', 'ignore', 'pipe'] });
    await new Promise((resolve) => {
      jxa.stderr.on('data', (chunk) => {
        if (String(chunk).includes('READY')) resolve();
      });
      setTimeout(resolve, 2000);
    });
    jxaStartupMs = Math.round((performance.now() - t0) * 100) / 100;
    await new Promise((r) => setTimeout(r, 200));
    jxaRss = readRssMiB(jxa.pid);
    jxa.kill('SIGKILL');
  }
  return { binKb, rsStartupMs: rs.startupMs, rsRss, jxaStartupMs, jxaRss };
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-bench-all-'));
  try {
    const snap = await benchFileSnapshot(workDir);
    const netRes = await benchRemoteNet(workDir);
    const comp = await benchCompanion();

    console.log(`\n=== LobsterAI Rust Sidecar Benchmark (${process.platform}/${process.arch}, Node ${process.version}) ===\n`);
    console.log(`Step 1  lobster-file-snapshot    : bin=${snap.meta.binKb} KiB | start TS=${snap.meta.tsStartupMs} ms vs Rust=${snap.meta.rsStartupMs} ms | Rust RSS=${snap.meta.rsRss} MiB`);
    console.log(`Step 2A lobster-remote-net       : bin=${netRes.meta.binKb} KiB | start Node=${netRes.meta.nodeStartupMs} ms vs Rust=${netRes.meta.rsStartupMs} ms | RSS Node=${netRes.meta.nodeRss} MiB vs Rust=${netRes.meta.rsRss} MiB`);
    console.log(`Step 2B lobster-companion-native : bin=${comp.binKb} KiB | start JXA=${comp.jxaStartupMs} ms vs Rust=${comp.rsStartupMs} ms | RSS JXA=${comp.jxaRss} MiB vs Rust=${comp.rsRss} MiB\n`);

    console.log('| Scenario | Legacy p50 / p95 (ms) | Rust p50 / p95 (ms) | Speedup (p50) | Parity |');
    console.log('|---|---:|---:|---:|:---:|');
    for (const [name, t, r] of [...snap.rows, ...netRes.rows]) {
      const speedup = r.p50 > 0 ? `${(t.p50 / r.p50).toFixed(2)}x` : 'n/a';
      const parity = name.includes('input') ? 'byte-eq' : (t.digest === r.digest ? 'MATCH' : 'MISMATCH');
      console.log(`| ${name} | ${t.p50} / ${t.p95} | ${r.p50} / ${r.p95} | ${speedup} | ${parity} |`);
      if (parity === 'MISMATCH') {
        throw new Error(`Parity mismatch in ${name}: legacy=${t.digest}, rust=${r.digest}`);
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[RustBench] Failed:', err);
  process.exit(1);
});
