import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { previewRequestAllowed } from './previewPolicy';
import { sidebarResponse } from './previewSidebar';
import type { PreviewActions } from './previewTransport';

const origin = 'http://127.0.0.1:35123';
const base = origin + '/sidebar/api/';
const sessionId = 'selected';
let dir: string;
let cwd: string;
let file: string;

function fixture() {
  const state = { visible: true, current: true, confirmed: sessionId, explorer: true, cwd };
  const actions: PreviewActions = {
    current: () => state.current,
    canOpen: id => state.visible && id === sessionId,
    canUseDraft: () => false,
    sidebarDirectory: () => state.cwd,
    prompt: vi.fn(), permission: vi.fn(), model: vi.fn(),
  };
  const forward = vi.fn(async (request: Request) => Response.json(await request.json()));
  const call = (method: string, payload: object = { sessionId }) =>
    sidebarResponse(new Request(base + method, { method: 'POST', body: JSON.stringify(payload) }),
      forward, () => actions, () => state.confirmed, () => state.explorer);
  return { state, forward, call };
}

describe('Better Sidebar in the isolated workbench', () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sidebar-test-'));
    cwd = path.join(dir, 'project');
    file = path.join(cwd, 'note.md');
    mkdirSync(cwd);
    writeFileSync(file, 'test note');
    writeFileSync(path.join(dir, 'private.txt'), 'different project');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test('allows only bounded reads on the local Host, including at the HTTP interceptor', () => {
    const bytes = Buffer.from('{}');
    const allow = (url: string, method = 'POST', data = bytes) =>
      previewRequestAllowed(origin, { url, method, uploadData: [{ bytes: data }] });
    for (const method of ['settings.get', 'session.phase', 'session.cwd', 'fs.tree', 'fs.trees', 'fs.read', 'fs.readPage']) {
      expect(allow(base + method)).toBe(true);
    }
    for (const method of ['GET', 'HEAD']) {
      expect(allow(origin + '/sidebar/bundle/editor.js', method)).toBe(true);
      expect(allow(origin + '/sidebar/bundle/other.js', method)).toBe(false);
    }
    for (const method of ['settings.update', 'git.push', 'git.commit', 'fs.remove', 'fs.createFile', 'fs.read?x=1', 'fs.read/']) {
      expect(allow(base + method)).toBe(false);
    }
    for (const path of ['file', 'ws/agent-opens', 'upload', 'write', 'api/fs.read', 'html']) {
      expect(allow(origin + '/sidebar/' + path, 'GET')).toBe(false);
    }
    for (const alias of ['/%73idebar/file', '/SIDEbar/file', '/sidebar%2ffile', '//sidebar/file']) {
      expect(allow(origin + alias, 'GET')).toBe(false);
    }
    expect(allow(base.replace('35123', '35124') + 'fs.tree')).toBe(false);
    expect(allow(base + 'fs.tree', 'POST', Buffer.alloc(32_769))).toBe(false);
  });

  test('uses the bound root and normalizes every file and batch member before delivery', async () => {
    const { call } = fixture();
    expect((await (await call('session.cwd')).json()).value).toEqual({ sessionId, cwd, root: 'project', parent: null });
    expect(await (await call('fs.tree')).json()).toEqual({ sessionId, cwd, path: cwd });
    expect(await (await call('fs.trees', { sessionId, paths: ['.'], exclude: ['.git'] })).json())
      .toEqual({ sessionId, cwd, paths: [cwd], exclude: ['.git'] });
    expect(await (await call('fs.read', { sessionId, path: 'note.md' })).json()).toEqual({ sessionId, cwd, path: file });
    expect(await (await call('fs.readPage', { sessionId, path: file, offset: 0 })).json())
      .toEqual({ sessionId, cwd, path: file, offset: 0 });
  });

  test('keeps boot visibility settings but does not expose arbitrary configuration or unsafe views', async () => {
    const { call, state, forward } = fixture();
    state.confirmed = '';
    forward.mockImplementationOnce(async () => Response.json({ ok: true, value: {
      externalDisable: true, revision: 4, value: {
        customCss: 'private', htmlViewerNoSandbox: true, editorExplorer: false,
        tabsEnabled: { git: false, extra: 'private' }, pluginSettings: { private: true },
      },
    } }));
    expect(await (await call('settings.get', {})).json()).toEqual({
      ok: true, value: { externalDisable: true, value: { tabsEnabled: { git: false }, editorExplorer: false } },
    });
  });

  test('discards a file replaced by a link while the plugin was reading', async () => {
    const { call, forward } = fixture();
    forward.mockImplementationOnce(async () => {
      rmSync(file);
      symlinkSync(path.join(dir, 'private.txt'), file, 'file');
      return Response.json({ text: 'from a different project' });
    });
    expect((await call('fs.read', { sessionId, path: file })).status).toBe(403);
  });

  test('rejects overrides, ambiguous paths, writes, symlinks and partial batch escapes', async () => {
    const { call, forward } = fixture();
    symlinkSync(dir, path.join(cwd, 'link'), 'junction');
    for (const target of ['../private.txt', path.join(dir, 'private.txt'), '~/secret', 'link/private.txt', '.', file + '\0', null]) {
      expect((await call('fs.read', { sessionId, path: target })).status).toBe(403);
    }
    for (const override of [{ sessionId: 'other' }, { cwd: dir }, { repoRoot: dir }, { worktree: dir }, { offset: -1 }]) {
      expect((await call('fs.read', { sessionId, path: file, ...override })).status).toBe(403);
    }
    expect((await call('settings.get', { cwd })).status).toBe(403);
    expect((await call('session.phase', { sessionId: 'other' })).status).toBe(403);
    expect((await call('fs.trees', { sessionId, paths: [cwd, dir] })).status).toBe(403);
    expect((await call('fs.tree', { sessionId, exclude: [0] })).status).toBe(403);
    expect((await call('fs.remove', { sessionId, path: file })).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
  });

  test('requires a confirmed task and an explicit explorer selection, then rechecks after the read', async () => {
    const { call, forward, state } = fixture();
    state.confirmed = '';
    expect((await call('session.cwd')).status).toBe(403);
    state.confirmed = sessionId;
    state.explorer = false;
    expect((await call('fs.read', { sessionId, path: file })).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
    state.explorer = true;
    for (const change of [{ confirmed: 'other' }, { visible: false }, { current: false }, { cwd: dir }, { explorer: false }]) {
      const previous = { ...state };
      forward.mockImplementationOnce(async () => {
        Object.assign(state, change);
        return Response.json({ content: 'no longer visible' });
      });
      expect((await call('fs.read', { sessionId, path: file })).status).toBe(403);
      Object.assign(state, previous);
    }
    expect(forward).toHaveBeenCalledTimes(5);
  });
});
