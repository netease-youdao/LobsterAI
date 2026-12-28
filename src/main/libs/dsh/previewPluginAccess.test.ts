import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { DshChildEvent } from './dshSubagentHistory';
import { PreviewPluginAccess, writablePluginFile } from './previewPluginAccess';

const origin = 'http://127.0.0.1:41517';
const base = '/_dsh/sample/editor/';
const token = 'v1.' + 'a'.repeat(46);
const launchUrl = base + token + '/launch';
const refreshUrl = base + token + '/refresh';
const sourcePath = '/tmp/example/diagram';
const sessionId = 'task';
const id = 'z'.repeat(24);
const closeUrl = base + 'session/' + id;
const saveUrl = closeUrl + '/save';
const frame = 'http://127.0.0.1:40123';
const granted = { sessionId: id, iframeUrl: frame + '/?embed', saveUrl, closeUrl };
const request = (url: string, payload: object = { sessionId }, referrer = origin) =>
  new Request(origin + url, { method: 'POST', referrer, body: JSON.stringify(payload) });

function fixture() {
  const state = { live: true, writable: true };
  const grant = { sourcePath, document: { path: sourcePath }, editor: { launchUrl, refreshUrl } };
  const data = { message: { isError: false }, meta: { $view: grant } };
  const events = vi.fn(async () => ({ records: [{ event: { seq: 1, type: DshChildEvent.ToolResult, data } }] }));
  const scope = {
    sessionId, current: () => state.live, events,
    writable: (file: string) => state.writable && file === sourcePath,
  };
  const forward = vi.fn(async () => Response.json(granted));
  return { state, data, events, forward, access: new PreviewPluginAccess(origin, scope) };
}

describe('per-mount plugin capabilities', () => {
  test('binds follow-ups and frame resources to a verified source until close', async () => {
    const { access, forward } = fixture();
    const frameRequest = new Request(frame + '/assets/index.js');
    expect(access.accepts(frameRequest)).toBe(false);
    expect((await access.handle(request(launchUrl), forward)).ok).toBe(true);
    expect(access.accepts(frameRequest)).toBe(true);
    expect(access.accepts(new Request(frame + '/mutate', { method: 'POST' }))).toBe(false);
    expect(access.accepts(new Request('http://127.0.0.1:41822/'))).toBe(false);
    expect(access.accepts(request(saveUrl + '?path=/etc'))).toBe(false);
    expect(access.accepts(request(saveUrl + '/other'))).toBe(false);
    expect(access.accepts(request(closeUrl))).toBe(false);
    expect((await access.handle(request(saveUrl), forward)).ok).toBe(true);
    await access.handle(new Request(origin + closeUrl, { method: 'DELETE', referrer: origin }), forward);
    expect(access.accepts(request(saveUrl))).toBe(false);
    expect(access.accepts(frameRequest)).toBe(false);
  });

  test('rejects arbitrary URLs, cross-session requests, untrusted origin and unbound source', async () => {
    const { state, data, access, forward } = fixture();
    for (const bad of [request(launchUrl, { sessionId: 'another' }), request(launchUrl, { sessionId, path: '/etc' }),
      request(launchUrl, { sessionId }, frame), request(launchUrl.replace(token, token + '1')),
      request('/api/settings/update'), request(refreshUrl, { launchUrl, sourcePath: '/elsewhere' }), request(saveUrl)]) {
      expect((await access.handle(bad, forward)).status).toBe(403);
    }
    data.message.isError = true;
    expect((await access.handle(request(launchUrl), forward)).status).toBe(403);
    data.message.isError = false;
    state.writable = false;
    expect((await access.handle(request(launchUrl), forward)).status).toBe(403);
    state.writable = true;
    state.live = false;
    expect((await access.handle(request(launchUrl), forward)).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
  });

  test('revalidates successor links after save and close and binds them to the issuing session', async () => {
    const { access, forward, events } = fixture();
    const successor = launchUrl.replace(token, token + 'saved');
    await access.handle(request(launchUrl), forward);
    await access.handle(request(saveUrl), async () => Response.json({ editor: { launchUrl: successor } }));
    await access.handle(new Request(origin + closeUrl, { method: 'DELETE', referrer: origin }), forward);
    expect((await access.handle(request(successor), forward)).ok).toBe(true);
    expect(events).toHaveBeenCalledTimes(2);
    expect((await access.handle(request(successor, { sessionId: 'another' }), forward)).status).toBe(403);
    expect((await fixture().access.handle(request(successor), forward)).status).toBe(403);
  });

  test('only the issued frame origin and matching ephemeral token can perform a write', async () => {
    const { access, forward } = fixture();
    const token = 'temporary-frame-token';
    await access.handle(request(launchUrl), async () => Response.json({ ...granted, token }));
    const write = (referrer: string, credential: string) => access.handle(new Request(frame + '/sync', {
      method: 'POST', referrer, headers: { 'x-sample-token': credential },
    }), forward);
    expect((await write(origin, token)).status).toBe(403);
    expect((await write(frame, 'wrong')).status).toBe(403);
    expect((await write(frame, token)).ok).toBe(true);
    expect(forward).toHaveBeenCalledOnce();
  });

  test('reopens stale history with the last signed save, rechecking the original session and file', async () => {
    const { access, forward, state } = fixture();
    const next = launchUrl.replace(token, token + 'after-save');
    await access.handle(request(launchUrl), forward);
    await access.handle(request(saveUrl), async () => Response.json({ ok: true, editor: { launchUrl: next } }));
    const reopen = vi.fn(async (_replacement?: Request) => Response.json(granted));
    expect((await access.handle(request(launchUrl), reopen)).ok).toBe(true);
    const replacement = reopen.mock.calls[0][0];
    expect(replacement?.url).toBe(origin + next);
    expect(await replacement?.json()).toEqual({ sessionId });
    state.writable = false;
    expect((await access.handle(request(launchUrl), reopen)).status).toBe(403);
    expect(reopen).toHaveBeenCalledOnce();
  });

  test('keeps the original launch after a failed save or a link to another plugin', async () => {
    const { access, forward } = fixture();
    await access.handle(request(launchUrl), forward);
    await access.handle(request(saveUrl), async () => Response.json({
      ok: false, editor: { launchUrl: launchUrl.replace(token, token + 'refused') },
    }));
    await access.handle(request(saveUrl), async () => Response.json({
      ok: true, editor: { launchUrl: launchUrl.replace('sample', 'other') },
    }));
    const reopen = vi.fn(async (_replacement?: Request) => Response.json(granted));
    await access.handle(request(launchUrl), reopen);
    expect(reopen.mock.calls[0][0]).toBeUndefined();
  });

  test('only renews the original editor on rollback with a current session and writable source', async () => {
    const { access, forward, state } = fixture();
    const next = launchUrl.replace(token, token + 'signed');
    const body = Buffer.from(JSON.stringify({ sessionId }));
    await access.handle(request(launchUrl), forward);
    await access.handle(request(saveUrl), async () => Response.json({ ok: true, editor: { launchUrl: next } }));
    expect(await access.historyLaunch(origin + launchUrl, body)).toBe(origin + next);
    expect(await access.historyLaunch(origin + launchUrl, Buffer.from('{"sessionId":"other"}'))).toBeUndefined();
    expect(await access.historyLaunch(origin + refreshUrl, body)).toBeUndefined();
    expect(await access.historyLaunch(frame + launchUrl, body)).toBeUndefined();
    expect(await access.historyLaunch(origin + next, body)).toBeUndefined();
    state.writable = false;
    expect(await access.historyLaunch(origin + launchUrl, body)).toBeUndefined();
    state.live = false;
    state.writable = true;
    expect(await access.historyLaunch(origin + launchUrl, body)).toBeUndefined();
  });

  test('does not let a refreshed link escape its namespace or grant host admin actions', async () => {
    const { access, forward } = fixture();
    const refresh = () => request(refreshUrl, { launchUrl, sourcePath });
    expect((await access.handle(refresh(), async () => Response.json({ launchUrl: '/api/settings/update' }))).status).toBe(403);
    const renewed = launchUrl.replace(token, token + 'x');
    await access.handle(refresh(), async () => Response.json({ launchUrl: renewed }));
    expect((await access.handle(request(renewed), forward)).ok).toBe(true);
    expect(access.accepts(request('/api/settings/update'))).toBe(false);
  });

  test('revokes on account changes, permission downgrade, timeout or late launch replies', async () => {
    const { state, access, forward } = fixture();
    await access.handle(request(launchUrl), forward);
    state.writable = false;
    expect((await access.handle(request(saveUrl), forward)).status).toBe(403);
    state.writable = true;
    await access.handle(request(launchUrl), forward);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    try { expect(access.accepts(request(saveUrl))).toBe(false); } finally { now.mockRestore(); }
    const result = await access.handle(request(launchUrl), async () => { state.live = false; return forward(); });
    expect(result.status).toBe(403);
    state.live = true;
    expect(access.accepts(request(saveUrl))).toBe(false);
  });

  test('checks canonical workspace boundaries and refuses read-only and missing files', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plugin-scope-'));
    const file = path.join(root, 'doc');
    try {
      writeFileSync(file, '');
      expect(writablePluginFile(file, root, DshPermissionPreset.WorkspaceWrite)).toBe(true);
      expect(writablePluginFile(file, root, DshPermissionPreset.ReadOnly)).toBe(false);
      expect(writablePluginFile(file + '.missing', root, DshPermissionPreset.FullAccess)).toBe(false);
      const link = path.join(root, 'escape');
      symlinkSync(path.dirname(root), link, process.platform === 'win32' ? 'junction' : 'dir');
      expect(writablePluginFile(link, root, DshPermissionPreset.WorkspaceWrite)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
