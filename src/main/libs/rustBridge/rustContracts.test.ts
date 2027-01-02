import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { REMOTE_FILE_CACHE_BYTES } from '../../remote/remoteFileSnapshots';
import {
  remoteNetworkBinaryDownload,
  remoteNetworkCapacities,
  RemoteNetworkLimit,
  remoteNetworkRequestAllowed,
  remoteNetworkRequestLane,
  remoteNetworkUploadBytes,
  remoteSocketPeerCloseReason,
} from '../../remote/remoteNetworkProtocol';
import {
  buildAllowlistedSidecarEnv,
  encodeIpcFrame,
  IpcFrameDecoder,
  listRustBinaryCandidates,
  RUST_IPC_PROTOCOL_VERSION,
  RUST_SIDECAR_RESOURCE_DIR,
  RustIpcMessageKind,
  RustSidecarBinaryName,
  RustSidecarEnvVar,
} from './index';

const CONTRACTS_DIR = path.resolve(__dirname, '../../../shared/rustContracts');

describe('Cross-language Rust/TS protocol contracts', () => {
  test('remoteNetworkProtocol.ts matches shared remoteNetworkPolicy.json 1:1', () => {
    const spec = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, 'remoteNetworkPolicy.json'), 'utf8'),
    );

    expect(RemoteNetworkLimit.Requests).toBe(spec.limits.requests);
    expect(RemoteNetworkLimit.BodyBytes).toBe(spec.limits.bodyBytes);
    expect(RemoteNetworkLimit.HeaderBytes).toBe(spec.limits.headerBytes);
    expect(RemoteNetworkLimit.ArtifactPartBytes).toBe(spec.limits.artifactPartBytes);
    expect(RemoteNetworkLimit.InputPartBytes).toBe(spec.limits.inputPartBytes);
    expect(RemoteNetworkLimit.BinaryBytes).toBe(spec.limits.binaryBytes);
    expect(RemoteNetworkLimit.BinaryChunkBytes).toBe(spec.limits.binaryChunkBytes);
    expect(RemoteNetworkLimit.JsonDepth).toBe(spec.limits.jsonDepth);
    expect(RemoteNetworkLimit.JsonNodes).toBe(spec.limits.jsonNodes);

    expect(remoteNetworkCapacities).toEqual(spec.laneCapacities);

    for (const item of spec.routeAllowlist) {
      expect(
        remoteNetworkRequestAllowed(new URL(item.url), item.method),
        `allowlist mismatch for ${item.method} ${item.url}`,
      ).toBe(item.allowed);
    }

    for (const item of spec.uploadLimits) {
      expect(
        remoteNetworkUploadBytes(item.url, item.method),
        `upload limit mismatch for ${item.method} ${item.url}`,
      ).toBe(item.expectedBytes);
    }

    for (const item of spec.binaryDownloads) {
      expect(
        remoteNetworkBinaryDownload(item.url, item.method),
        `binary download mismatch for ${item.method} ${item.url}`,
      ).toBe(item.expected);
    }

    for (const item of spec.requestLanes) {
      expect(
        remoteNetworkRequestLane(item.url, item.method),
        `lane mismatch for ${item.method} ${item.url}`,
      ).toBe(item.expectedLane);
    }

    for (const item of spec.peerCloseReasons) {
      expect(
        remoteSocketPeerCloseReason(item.code, item.reason),
        `close reason mismatch for ${item.code} ${item.reason}`,
      ).toBe(item.expected);
    }
  });

  test('fileSnapshotContract.json matches TS cache limits', () => {
    const spec = JSON.parse(
      fs.readFileSync(path.join(CONTRACTS_DIR, 'fileSnapshotContract.json'), 'utf8'),
    );
    expect(REMOTE_FILE_CACHE_BYTES).toBe(spec.limits.accountCacheBytes);
  });
});

describe('Security hardening: allowlisted env, packaged binary lockdown, and O(N) frame decoder', () => {
  test('buildAllowlistedSidecarEnv strips secrets and proxy variables while retaining OS essentials', () => {
    const env = buildAllowlistedSidecarEnv({
      PATH: '/usr/bin',
      TMPDIR: '/tmp',
      AWS_SECRET_ACCESS_KEY: 'super-secret',
      OPENAI_API_KEY: 'sk-secret',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      HTTP_PROXY: 'http://127.0.0.1:7890',
      NODE_EXTRA_CA_CERTS: '/etc/custom.pem',
    });

    expect(env.PATH).toBe('/usr/bin');
    expect(env.TMPDIR).toBe('/tmp');
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeUndefined();
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.NODE_EXTRA_CA_CERTS).toBeUndefined();
  });

  test('packaged mode ignores env overrides, cwd, and dev trees', () => {
    const candidates = listRustBinaryCandidates(RustSidecarBinaryName.RemoteNet, {
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: true,
      resourcesPath: '/Applications/LobsterAI.app/Contents/Resources',
      projectRoot: '/tmp/untrusted-dev-root',
      cwd: '/tmp/untrusted-cwd',
      env: {
        [RustSidecarEnvVar.RemoteNetBinary]: '/tmp/evil-binary',
      },
    });

    expect(candidates).toEqual([
      path.join('/Applications/LobsterAI.app/Contents/Resources', RUST_SIDECAR_RESOURCE_DIR, 'lobster-remote-net'),
    ]);
  });

  test('IpcFrameDecoder decodes 2 MiB binary payload across irregular chunk boundaries without corruption', () => {
    const payload = Buffer.alloc(2 * 1024 * 1024);
    for (let i = 0; i < payload.length; i += 4096) {
      payload[i] = i & 0xff;
    }
    const frame = encodeIpcFrame(
      {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.Event,
        epoch: 3,
        op: 'result',
        body: { type: 'result', id: 'req-big', status: 200, bodyFrame: true, jsonValid: true },
      },
      payload,
    );

    const decoder = new IpcFrameDecoder();
    const out = [];
    // Split right inside the 8-byte prefix (2 bytes, 3 bytes, 5 bytes) then 64 KiB chunks.
    const cuts = [0, 2, 5, 10, 65536];
    let pos = 0;
    for (const end of cuts.slice(1)) {
      out.push(...decoder.push(frame.subarray(pos, end)));
      pos = end;
    }
    while (pos < frame.length) {
      const next = Math.min(frame.length, pos + 64 * 1024);
      out.push(...decoder.push(frame.subarray(pos, next)));
      pos = next;
    }

    expect(out).toHaveLength(1);
    expect(out[0].envelope.op).toBe('result');
    expect(out[0].payload.equals(payload)).toBe(true);
  });
});
