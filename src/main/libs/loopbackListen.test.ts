import net from 'net';
import { afterEach, expect, test } from 'vitest';

import {
  isRestrictedHttpPort,
  isUsableLoopbackPort,
  listenOnLoopback,
  probeSafeLoopbackPort,
  RESTRICTED_HTTP_PORTS,
} from './loopbackListen';

const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  })));
});

const track = (server: net.Server) => {
  servers.push(server);
  return server;
};

async function reserveFreePort(): Promise<number> {
  const probe = net.createServer();
  const { port } = await listenOnLoopback(probe, '127.0.0.1');
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

test('reuses the preferred port while it is free', async () => {
  const preferred = await reserveFreePort();
  const result = await listenOnLoopback(track(net.createServer()), '127.0.0.1', preferred);
  expect(result).toEqual({ port: preferred, reused: true });
});

test('falls back to an ephemeral port when the preferred port is taken', async () => {
  const holder = track(net.createServer());
  const { port: taken } = await listenOnLoopback(holder, '127.0.0.1');
  const server = track(net.createServer());
  const result = await listenOnLoopback(server, '127.0.0.1', taken);
  expect(result.reused).toBe(false);
  expect(result.port).not.toBe(taken);
  expect(server.listening).toBe(true);
});

test('rejects ports outside the unprivileged range and all WHATWG/Chromium restricted HTTP ports', async () => {
  expect(isUsableLoopbackPort(80)).toBe(false);
  expect(isUsableLoopbackPort(70_000)).toBe(false);
  expect(isUsableLoopbackPort(4121.5)).toBe(false);
  expect(isUsableLoopbackPort('4121')).toBe(false);
  expect(isUsableLoopbackPort(4121)).toBe(true);

  for (const restricted of [
    1719, 1720, 1723, 2049, 3659, 4045, 4190,
    5060, 5061, 6000, 6566,
    6665, 6666, 6667, 6668, 6669, 6679, 6697,
    10080,
  ]) {
    expect(isRestrictedHttpPort(restricted)).toBe(true);
    expect(isUsableLoopbackPort(restricted)).toBe(false);
  }
  expect(RESTRICTED_HTTP_PORTS.size).toBe(19);

  const result = await listenOnLoopback(track(net.createServer()), '127.0.0.1', 5061);
  expect(result.reused).toBe(false);
  expect(isUsableLoopbackPort(result.port)).toBe(true);
});

test('rebinds in the safe range when OS listen(0) assigns a restricted port like 5061', async () => {
  const calls: number[] = [];
  let closeCount = 0;
  let candidateIdx = 0;
  const candidates = [52001, 52002];

  const result = await listenOnLoopback(
    net.createServer(),
    '127.0.0.1',
    null,
    {
      listen: async (_server, _host, port) => {
        calls.push(port);
        if (port === 0) return 5061;
        if (port === 52001) {
          const err = new Error('in use') as NodeJS.ErrnoException;
          err.code = 'EADDRINUSE';
          throw err;
        }
        return port;
      },
      close: async () => { closeCount += 1; },
      pickSafePort: () => candidates[candidateIdx++] ?? 52009,
    },
  );

  expect(calls).toEqual([0, 52001, 52002]);
  expect(closeCount).toBe(1);
  expect(result).toEqual({ port: 52002, reused: false });
});

test('probeSafeLoopbackPort returns a usable port above 10080', async () => {
  const port = await probeSafeLoopbackPort('127.0.0.1');
  expect(isUsableLoopbackPort(port)).toBe(true);
  expect(port).toBeGreaterThan(10_080);
});
