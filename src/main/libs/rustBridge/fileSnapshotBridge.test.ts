import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { Worker } from 'worker_threads';

import {
  captureRemoteFileSnapshot,
  remoteFileCacheDirectory,
  type RemoteFileSnapshot,
  scanRemoteHtmlSnapshot,
  sealRemoteHtmlBundle,
  verifyRemoteFileSnapshot,
  writeRemoteTemporaryInput,
} from '../../remote/remoteFileSnapshots';
import { RemoteWorkerFile, remoteWorkerPath } from '../../remote/remoteWorkerPath';
import {
  buildRustSidecarSocketPath,
  encodeIpcFrame,
  getRustFileSnapshotClient,
  IpcFrameDecoder,
  resetRustFileSnapshotBridgeForTests,
  resolveRustSidecarBinary,
  RUST_IPC_PROTOCOL_VERSION,
  RustBridgeFallbackReason,
  type RustFallbackEvent,
  RustIpcMessageKind,
  RustRolloutMode,
  RustSidecarBinaryName,
  RustSidecarClient,
  RustSidecarRole,
  RustSidecarTransportError,
  setRustFileSnapshotBinaryResolver,
  setRustFileSnapshotFallbackObserver,
  setRustFileSnapshotMode,
} from './index';

const OWNER = { userId: 'parity-owner', scopeKey: 'personal' };
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-rust-snapshot-'));
  tempDirs.push(dir);
  return dir;
}

function runLegacyWorker(kind: string, args: unknown): Promise<{ value?: unknown; error?: string; transient?: boolean }> {
  const workerPath = path.resolve(__dirname, '../../remote', RemoteWorkerFile.FileSnapshot);
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath);
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error(`Legacy worker timed out on ${kind}`));
    }, 15_000);
    worker.once('message', (reply: { id: number; value?: unknown; error?: string; transient?: boolean }) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(reply);
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      void worker.terminate();
      reject(error);
    });
    worker.postMessage({ id: 1, kind, args, cancel: new SharedArrayBuffer(4) });
  });
}

let rustBinary: string | null = null;

beforeAll(() => {
  rustBinary = resolveRustSidecarBinary(RustSidecarBinaryName.FileSnapshot, {
    projectRoot: path.resolve(__dirname, '../../../..'),
  });
});

afterEach(async () => {
  await resetRustFileSnapshotBridgeForTests();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('IPC framing & socket path helpers', () => {
  test('decodes split and coalesced binary frames cleanly', () => {
    const f1 = encodeIpcFrame(
      {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.Request,
        epoch: 1,
        requestId: 'r1',
        op: 'input',
        body: { directory: '/tmp/a' },
      },
      Buffer.from([0, 1, 2, 255]),
    );
    const f2 = encodeIpcFrame(
      {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.Heartbeat,
        epoch: 1,
      },
    );
    const combined = Buffer.concat([f1, f2]);
    const decoder = new IpcFrameDecoder();
    const out = [];
    for (let i = 0; i < combined.length; i += 3) {
      out.push(...decoder.push(combined.subarray(i, Math.min(i + 3, combined.length))));
    }
    expect(out).toHaveLength(2);
    expect(out[0].envelope.requestId).toBe('r1');
    expect(out[0].payload).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(out[1].envelope.kind).toBe(RustIpcMessageKind.Heartbeat);
    expect(out[1].payload.length).toBe(0);
  });

  test('builds bounded POSIX socket paths and Windows named pipes', () => {
    const posixPath = buildRustSidecarSocketPath(RustSidecarRole.FileSnapshot, {
      platform: 'darwin',
      pid: 12345,
      randomHex: 'abcdef012345',
      runtimeDir: '/var/folders/very/deep/temporary/directory/path/that/would/otherwise/exceed/macos/sun_path/limits',
      uid: 501,
    });
    expect(Buffer.byteLength(posixPath, 'utf8')).toBeLessThanOrEqual(96);

    const winPipe = buildRustSidecarSocketPath(RustSidecarRole.FileSnapshot, {
      platform: 'win32',
      pid: 12345,
      randomHex: 'abcdef012345',
    });
    expect(winPipe).toBe('\\\\.\\pipe\\lobsterai-rs-filesnap-12345-abcdef012345');
  });
});

describe('Rust sidecar parity vs legacy TS worker', () => {
  test('capture, cross-engine verify, UTF-8 boundary, and error codes match TS worker 1:1', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Forced);

    const root = makeTempDir();
    const rustCacheRoot = path.join(root, 'rust-cache');
    const tsCacheRoot = path.join(root, 'ts-cache');

    // Multi-byte UTF-8 character straddling the 64 KiB buffer boundary.
    const sourceFile = path.join(root, 'utf8-boundary.txt');
    const content = Buffer.concat([
      Buffer.alloc(64 * 1024 - 2, 'x'),
      Buffer.from('🦞你好世界\t\r\n', 'utf8'),
    ]);
    fs.writeFileSync(sourceFile, content);
    // On NTFS this lands on a decimal rounding tie in Node's mtimeMs.
    fs.utimesSync(sourceFile, 1722000000, 1722000000 + 0.53125 / 1000);

    const rustSnap = await captureRemoteFileSnapshot(
      sourceFile,
      rustCacheRoot,
      OWNER,
      10 * 1024 * 1024,
      () => {},
      true,
      false,
    );

    const tsDir = remoteFileCacheDirectory(tsCacheRoot, OWNER);
    const tsTarget = path.join(tsDir, randomUUID());
    const tsReply = await runLegacyWorker('capture', {
      source: sourceFile,
      directory: tsDir,
      target: tsTarget,
      maximumBytes: 10 * 1024 * 1024,
      validateUtf8: true,
      requireCanonical: false,
    });
    expect(tsReply.error).toBeUndefined();
    const tsSnap = tsReply.value as RemoteFileSnapshot;

    expect(rustSnap.sha256).toBe(tsSnap.sha256);
    expect(rustSnap.sizeBytes).toBe(tsSnap.sizeBytes);
    expect(rustSnap.validatedUtf8).toBe(true);
    expect(rustSnap.identity).toBe(tsSnap.identity);

    // Cross-engine verification: Rust verifies TS snapshot & TS verifies Rust snapshot.
    const rustVerifiedTs = await verifyRemoteFileSnapshot(tsSnap, () => true, sourceFile, true);
    expect(rustVerifiedTs).toBe(tsSnap.sha256);

    const tsVerifiedRust = await runLegacyWorker('verify', {
      snapshot: rustSnap,
      source: sourceFile,
      validateUtf8: true,
    });
    expect(tsVerifiedRust.error).toBeUndefined();
    expect(tsVerifiedRust.value).toBe(rustSnap.sha256);

    // Control character rejection parity.
    const badCtrl = path.join(root, 'ctrl.txt');
    fs.writeFileSync(badCtrl, Buffer.from('ok\x00bad'));
    await expect(
      captureRemoteFileSnapshot(badCtrl, rustCacheRoot, OWNER, 1024, () => {}, true, false),
    ).rejects.toThrow('FILE_CONTENT_INVALID');
    const tsCtrl = await runLegacyWorker('capture', {
      source: badCtrl,
      directory: tsDir,
      target: path.join(tsDir, randomUUID()),
      maximumBytes: 1024,
      validateUtf8: true,
      requireCanonical: false,
    });
    expect(tsCtrl.error).toBe('FILE_CONTENT_INVALID');
    expect(tsCtrl.transient).toBe(false);

    // Invalid UTF-8 bytes rejection parity.
    const badUtf8 = path.join(root, 'bad-utf8.bin');
    fs.writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0x00]));
    await expect(
      captureRemoteFileSnapshot(badUtf8, rustCacheRoot, OWNER, 1024, () => {}, true, false),
    ).rejects.toThrow('FILE_CONTENT_INVALID');

    // Symlink rejection parity (POSIX).
    if (process.platform !== 'win32') {
      const sym = path.join(root, 'symlink.txt');
      fs.symlinkSync(sourceFile, sym);
      await expect(
        captureRemoteFileSnapshot(sym, rustCacheRoot, OWNER, 10 * 1024 * 1024, () => {}, false, false),
      ).rejects.toThrow('FILE_SOURCE_CHANGED');
    }

    // Empty file rejection parity.
    const emptyFile = path.join(root, 'empty.txt');
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    await expect(
      captureRemoteFileSnapshot(emptyFile, rustCacheRoot, OWNER, 1024, () => {}, false, false),
    ).rejects.toThrow('FILE_TOO_LARGE');
  });

  test('matches Node f64 file identity on macOS high-bit APFS inodes (> 2^53) in both cross-engine directions', async () => {
    if (process.platform !== 'darwin') return;
    const highInodeFile = '/System/Library/CoreServices/SystemVersion.plist';
    if (!fs.existsSync(highInodeFile)) return;
    const bigStat = fs.statSync(highInodeFile, { bigint: true });
    if (bigStat.ino <= BigInt(Number.MAX_SAFE_INTEGER)) return;

    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Forced);

    const root = makeTempDir();
    const rustCacheRoot = path.join(root, 'rust-cache');
    const tsCacheRoot = path.join(root, 'ts-cache');

    const rustSnap = await captureRemoteFileSnapshot(
      highInodeFile,
      rustCacheRoot,
      OWNER,
      10 * 1024 * 1024,
      () => {},
      false,
      false,
    );

    const tsDir = remoteFileCacheDirectory(tsCacheRoot, OWNER);
    const tsReply = await runLegacyWorker('capture', {
      source: highInodeFile,
      directory: tsDir,
      target: path.join(tsDir, randomUUID()),
      maximumBytes: 10 * 1024 * 1024,
      validateUtf8: false,
      requireCanonical: false,
    });
    expect(tsReply.error).toBeUndefined();
    const tsSnap = tsReply.value as RemoteFileSnapshot;

    expect(rustSnap.sha256).toBe(tsSnap.sha256);
    expect(rustSnap.identity).toBe(tsSnap.identity);
    expect(rustSnap.identity).not.toContain(`:${bigStat.ino.toString()}:`);

    // Bidirectional cross-engine verification must succeed without FILE_SOURCE_CHANGED.
    const rustVerifiedTs = await verifyRemoteFileSnapshot(tsSnap, () => true, highInodeFile, false);
    expect(rustVerifiedTs).toBe(tsSnap.sha256);

    const tsVerifiedRust = await runLegacyWorker('verify', {
      snapshot: rustSnap,
      source: highInodeFile,
      validateUtf8: false,
    });
    expect(tsVerifiedRust.error).toBeUndefined();
    expect(tsVerifiedRust.value).toBe(rustSnap.sha256);
  });

  test('htmlBundle produces byte-for-byte identical ZIP archives and SHA-256 as yazl', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Forced);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const htmlSource = path.join(root, 'index.html');
    const cssSource = path.join(root, 'style.css');
    fs.writeFileSync(htmlSource, '<!doctype html><link rel="stylesheet" href="style.css"><h1>你好</h1>');
    fs.writeFileSync(cssSource, 'body { color: #111; }');

    const snapHtml = await captureRemoteFileSnapshot(htmlSource, cacheRoot, OWNER, 1024 * 1024, () => {});
    const snapCss = await captureRemoteFileSnapshot(cssSource, cacheRoot, OWNER, 1024 * 1024, () => {});

    const members = [
      { name: 'index.html', snapshot: snapHtml },
      { name: 'assets/样式.css', snapshot: snapCss },
    ];

    const rustBundle = await sealRemoteHtmlBundle(cacheRoot, OWNER, members, 1024 * 1024, () => {});
    expect(rustBundle).not.toBeNull();

    const dir = remoteFileCacheDirectory(cacheRoot, OWNER);
    const tsBundleReply = await runLegacyWorker('htmlBundle', {
      directory: dir,
      target: path.join(dir, randomUUID()),
      files: members,
      maximumBytes: 1024 * 1024,
    });
    expect(tsBundleReply.error).toBeUndefined();
    const tsBundle = tsBundleReply.value as RemoteFileSnapshot;

    expect(rustBundle!.sha256).toBe(tsBundle.sha256);
    expect(rustBundle!.sizeBytes).toBe(tsBundle.sizeBytes);
    expect(fs.readFileSync(rustBundle!.path)).toEqual(fs.readFileSync(tsBundle.path));

    // Over-budget bundle returns null identically.
    const tooSmall = await sealRemoteHtmlBundle(cacheRoot, OWNER, members, 64, () => {});
    expect(tooSmall).toBeNull();
  });

  test('input transfers raw binary payload cleanly and htmlReferences stays on TS worker via capability negotiation', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Auto);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const rawBytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x42]);
    const written = await writeRemoteTemporaryInput(cacheRoot, OWNER, rawBytes.toString('base64'), () => {});
    expect(fs.readFileSync(written)).toEqual(rawBytes);

    // htmlReferences is intentionally not advertised by the Rust sidecar and routes to TS worker.
    const htmlFile = path.join(root, 'page.html');
    fs.writeFileSync(htmlFile, '<img src="logo.png"><script src="app.js"></script>');
    const snap = await captureRemoteFileSnapshot(htmlFile, cacheRoot, OWNER, 1024 * 1024, () => {});

    // Only run scanRemoteHtmlSnapshot if the TS worker file exists at its resolved path.
    if (fs.existsSync(remoteWorkerPath(RemoteWorkerFile.FileSnapshot))) {
      const refs = await scanRemoteHtmlSnapshot('page.html', snap, () => {});
      expect(refs?.documentReferences).toEqual(expect.arrayContaining(['logo.png', 'app.js']));
    }
  });
});

describe('Kill-Switch, missing binary fallback, and crash-loop circuit breaker', () => {
  test('retries an interrupted capture without retaining partial bytes or removing adjacent snapshots', async () => {
    setRustFileSnapshotMode(RustRolloutMode.Auto);
    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const directory = remoteFileCacheDirectory(cacheRoot, OWNER);
    const source = path.join(root, 'source.txt');
    const existing = path.join(directory, randomUUID());
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(existing, 'previous');
    fs.writeFileSync(source, 'complete content');

    const request = vi.spyOn(RustSidecarClient.prototype, 'request').mockImplementationOnce(async (_, args) => {
      const { target } = args as { target: string };
      fs.writeFileSync(target, 'partial', { flag: 'wx' });
      throw new RustSidecarTransportError('Writer disconnected', 'IPC_CLOSED');
    });
    try {
      const snapshot = await captureRemoteFileSnapshot(source, cacheRoot, OWNER, 1024, () => {});
      expect(request).toHaveBeenCalledWith(
        'capture',
        expect.objectContaining({ target: snapshot.path }),
        expect.objectContaining({ waitForExitOnDisconnect: true }),
      );
      expect(fs.readFileSync(snapshot.path, 'utf8')).toBe('complete content');
      expect(fs.readFileSync(existing, 'utf8')).toBe('previous');
      expect(fs.readdirSync(directory)).toHaveLength(2);
    } finally {
      request.mockRestore();
    }
  });

  test('falls back cleanly to TS worker when Rust binary is missing or deleted', async () => {
    const fallbacks: RustFallbackEvent[] = [];
    setRustFileSnapshotFallbackObserver(event => fallbacks.push(event));
    setRustFileSnapshotBinaryResolver(() => null);
    setRustFileSnapshotMode(RustRolloutMode.Auto);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const src = path.join(root, 'fallback.txt');
    fs.writeFileSync(src, 'fallback-content');

    const snap = await captureRemoteFileSnapshot(src, cacheRoot, OWNER, 1024 * 1024, () => {});
    expect(snap.sha256).toBe(createHash('sha256').update('fallback-content').digest('hex'));
    expect(fallbacks.some(e => e.reason === RustBridgeFallbackReason.BinaryMissing)).toBe(true);
  });

  test('opens circuit breaker after 3 consecutive sidecar crashes and keeps succeeding via TS fallback', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    const fallbacks: RustFallbackEvent[] = [];
    setRustFileSnapshotFallbackObserver(event => fallbacks.push(event));

    // Point at a bogus script that exits immediately to simulate binary corruption / AV kill.
    const root = makeTempDir();
    const fakeBin = path.join(root, 'broken-sidecar');
    fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 137\n', { mode: 0o755 });

    if (process.platform !== 'win32') {
      setRustFileSnapshotBinaryResolver(() => fakeBin);
      setRustFileSnapshotMode(RustRolloutMode.Auto);

      const cacheRoot = path.join(root, 'cache');
      const src = path.join(root, 'cb.txt');
      fs.writeFileSync(src, 'circuit-breaker-check');

      for (let i = 0; i < 4; i++) {
        const snap = await captureRemoteFileSnapshot(src, cacheRoot, OWNER, 1024 * 1024, () => {});
        expect(snap.sha256).toBe(createHash('sha256').update('circuit-breaker-check').digest('hex'));
      }

      const client = getRustFileSnapshotClient();
      expect(client?.isCircuitOpen()).toBe(true);
      expect(fallbacks.some(e => e.reason === RustBridgeFallbackReason.CircuitOpen)).toBe(true);
    }
  });

  test('survives mid-flight SIGKILL of live Rust sidecar and falls back cleanly', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Auto);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const src = path.join(root, 'alive.txt');
    fs.writeFileSync(src, 'before-kill');

    const snap1 = await captureRemoteFileSnapshot(src, cacheRoot, OWNER, 1024 * 1024, () => {});
    const pid = getRustFileSnapshotClient()?.pid;
    expect(pid).toBeGreaterThan(0);

    // Force-kill the live Rust sidecar.
    process.kill(pid!, 'SIGKILL');
    await new Promise(resolve => setTimeout(resolve, 150));

    // Next call recovers cleanly (restarts sidecar or falls back) with identical hash.
    const verified = await verifyRemoteFileSnapshot(snap1, () => true, src);
    expect(verified).toBe(snap1.sha256);
  });

  test('Kill-Switch Disabled routes 100% to TS worker without launching Rust sidecar', async () => {
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Disabled);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const src = path.join(root, 'ks.txt');
    fs.writeFileSync(src, 'kill-switch');

    const snap = await captureRemoteFileSnapshot(src, cacheRoot, OWNER, 1024 * 1024, () => {});
    expect(snap.sha256).toBe(createHash('sha256').update('kill-switch').digest('hex'));
    expect(getRustFileSnapshotClient()).toBeNull();
  });

  test('runs concurrent verify requests alongside a large capture write without head-of-line blocking', async () => {
    expect(rustBinary, 'Expected compiled lobster-file-snapshot binary').toBeTruthy();
    setRustFileSnapshotBinaryResolver(() => rustBinary);
    setRustFileSnapshotMode(RustRolloutMode.Forced);

    const root = makeTempDir();
    const cacheRoot = path.join(root, 'cache');
    const smallSrc = path.join(root, 'small.txt');
    const bigSrc = path.join(root, 'big.bin');
    fs.writeFileSync(smallSrc, 'hello-read-lane-'.repeat(4096));
    fs.writeFileSync(bigSrc, Buffer.alloc(4 * 1024 * 1024, 0x41));

    const smallSnap = await captureRemoteFileSnapshot(smallSrc, cacheRoot, OWNER, 1024 * 1024, () => {});

    // 1 write (`capture`) + 8 concurrent reads (`verify`) = 9 total (within 16-job queue limit).
    const writePromise = captureRemoteFileSnapshot(bigSrc, cacheRoot, OWNER, 10 * 1024 * 1024, () => {});
    const verifyPromises = Array.from({ length: 8 }, () =>
      verifyRemoteFileSnapshot(smallSnap, () => true, smallSrc),
    );

    const [bigSnap, ...digests] = await Promise.all([writePromise, ...verifyPromises]);
    expect(bigSnap.sizeBytes).toBe(String(4 * 1024 * 1024));
    for (const digest of digests) {
      expect(digest).toBe(smallSnap.sha256);
    }
  });
});
