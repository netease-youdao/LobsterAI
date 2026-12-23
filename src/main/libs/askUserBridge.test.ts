import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  DSH_BRIDGE_ASK_USER_PATH,
  LOBSTER_HOST_IPC_ORIGIN,
} from '../../shared/dshEngine/hostConstants';
import { AskUserBridge } from './askUserBridge';
import type { AskUserRequest } from './hostBridgeTypes';
import { fetchOverHostIpc, LobsterHostIpcServer } from './hostIpcServer';

const makeQuestions = (): AskUserRequest['questions'] => [{
  question: 'Continue?',
  options: [
    { label: 'Yes' },
    { label: 'No' },
  ],
}];

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function createMountedBridge() {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lai-au-'));
  cleanups.push(() => fs.rmSync(runtimeDir, { recursive: true, force: true }));
  const ipc = new LobsterHostIpcServer({ runtimeDir });
  const bridge = new AskUserBridge();
  ipc.registerRoute(DSH_BRIDGE_ASK_USER_PATH, (req, res) => bridge.handleHttpRequest(req, res));
  const endpoint = await ipc.start();
  cleanups.push(async () => {
    bridge.dispose();
    await ipc.stop();
  });
  return {
    bridge,
    endpoint,
    url: `${LOBSTER_HOST_IPC_ORIGIN}${DSH_BRIDGE_ASK_USER_PATH}`,
  };
}

describe('AskUserBridge over LobsterHostIpcServer', () => {
  test('authenticates IPC requests and passes sessionKey', async () => {
    const { bridge, endpoint, url } = await createMountedBridge();
    const received: AskUserRequest[] = [];

    bridge.onAskUser(request => {
      received.push(request);
      bridge.resolveAskUser(request.requestId, { behavior: 'allow' });
    });

    const unauthorized = await fetchOverHostIpc(endpoint.socketPath, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questions: makeQuestions() }),
    });
    expect(unauthorized.status).toBe(401);

    const response = await fetchOverHostIpc(endpoint.socketPath, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${endpoint.secret}`,
      },
      body: JSON.stringify({
        sessionKey: 'agent:main:lobsterai:session-a',
        questions: makeQuestions(),
      }),
    });

    expect(response.ok).toBe(true);
    await expect(response.json()).resolves.toEqual({ behavior: 'allow' });
    expect(received).toHaveLength(1);
    expect(received[0].sessionKey).toBe('agent:main:lobsterai:session-a');
  });

  test('sends headers at once and keeps a slow answer alive with whitespace', async () => {
    const { bridge, endpoint, url } = await createMountedBridge();
    let pendingId = '';
    bridge.onAskUser(request => { pendingId = request.requestId; });

    const response = await fetchOverHostIpc(endpoint.socketPath, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mcp-bridge-secret': endpoint.secret,
      },
      body: JSON.stringify({ questions: makeQuestions() }),
    });
    expect(response.status).toBe(200);
    expect(pendingId).not.toBe('');

    bridge.resolveAskUser(pendingId, { behavior: 'allow', answers: { q: 'a' } });
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ behavior: 'allow', answers: { q: 'a' } });
  });

  test('dismisses the dialog as soon as the asker disconnects', async () => {
    const { bridge, endpoint, url } = await createMountedBridge();
    const dismissed: string[] = [];
    let pendingId = '';
    bridge.onAskUser(request => { pendingId = request.requestId; });
    bridge.onAskUserDismiss(requestId => { dismissed.push(requestId); });

    const controller = new AbortController();
    const response = await fetchOverHostIpc(endpoint.socketPath, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${endpoint.secret}`,
      },
      body: JSON.stringify({ questions: makeQuestions() }),
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    controller.abort();
    await response.body?.cancel().catch(() => {});

    await expect.poll(() => dismissed, { timeout: 5_000 }).toEqual([pendingId]);
    expect(bridge.resolveAskUser(pendingId, { behavior: 'allow' })).toBe(false);
    expect(dismissed).toEqual([pendingId]);
  });

  test('passes sessionKey from internal AskUser requests', async () => {
    const bridge = new AskUserBridge();
    const received: AskUserRequest[] = [];

    bridge.onAskUser(request => {
      received.push(request);
      bridge.resolveAskUser(request.requestId, { behavior: 'deny' });
    });

    await expect(bridge.askUserInternal(
      makeQuestions(),
      1_000,
      { sessionKey: 'agent:main:lobsterai:session-b' },
    )).resolves.toEqual({ behavior: 'deny' });

    expect(received).toHaveLength(1);
    expect(received[0].sessionKey).toBe('agent:main:lobsterai:session-b');
    bridge.dispose();
  });
});
