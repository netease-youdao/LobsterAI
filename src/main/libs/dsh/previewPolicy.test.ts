import { describe, expect, test } from 'vitest';

import { previewRequestAllowed } from './previewPolicy';

const origin = 'http://127.0.0.1:35123';
function rpc(method: string, request?: Record<string, unknown>, route = method) {
  const bytes = Buffer.from(JSON.stringify({ type: 'client-request', method, payload: { args: { request } } }));
  return previewRequestAllowed(origin, { url: `${origin}/api/${route}`, method: 'POST', uploadData: [{ bytes }] });
}

describe('workbench preview partition', () => {
  test('allows dsh-context to watch only the confirmed session and supported targets', () => {
    const watch = { sessionId: 'session-1', detail: true, recent: false };
    const request = (body: unknown, current?: string) => previewRequestAllowed(origin, {
      url: origin + '/api/dsh-context/watch', method: 'POST', uploadData: [{ bytes: Buffer.from(JSON.stringify(body)) }],
    }, () => current);
    expect(request(watch, watch.sessionId)).toBe(true);
    expect(request({ ...watch, detail: false, recent: true }, watch.sessionId)).toBe(true);
    expect(request(watch)).toBe(false);
    expect(request(watch, 'other-session')).toBe(false);
    for (const extra of [{ detail: false }, { recent: 1 }, { extra: true }]) {
      expect(request({ ...watch, ...extra }, watch.sessionId)).toBe(false);
    }
  });

  test('permits the local UI, the event stream and the native read APIs', () => {
    for (const url of [origin, origin + '/plugins/widget.js', 'ws://127.0.0.1:35123/api/remote.mux']) {
      expect(previewRequestAllowed(origin, { url, method: 'GET' })).toBe(true);
    }
    for (const name of ['session/list', 'session/events', 'models/catalog', 'pluginManager/listBundles', 'workspaceFiles/read']) {
      expect(rpc(name)).toBe(true);
    }
  });

  test('exposes native computer status without allowing system permission changes', () => {
    for (const name of ['applications', 'applicationIcons', 'systemStatus', 'systemInputConfiguration',
      'previewAvailable', 'animationsAvailable']) expect(rpc('cuaAccess/' + name)).toBe(true);
    for (const name of ['setSystemInputBlocked', 'requestPermission', 'openSettings', 'revoke', 'retryApproval']) {
      expect(rpc('cuaAccess/' + name)).toBe(false);
    }
  });

  test('admits composer actions for routing, denies admin and mismatched requests', () => {
    for (const name of ['session/prompt', 'session/cancel', 'session/selectModel', 'commands/execute']) expect(rpc(name)).toBe(true);
    for (const name of ['session/rename', 'settings/update',
      'pluginManager/install', 'file/write', 'newPlugin/newAction']) expect(rpc(name)).toBe(false);
    expect(rpc('session/prompt', {}, 'session/list')).toBe(false);
    expect(rpc('session/list', {}, 'session/prompt')).toBe(false);
    for (const url of ['https://example.org/', 'ws://127.0.0.1:35124/api/remote.mux',
      'ws://127.0.0.1:35123/other', origin + '/api/session/list']) {
      expect(previewRequestAllowed(origin, { url, method: 'GET' })).toBe(false);
    }
    expect(previewRequestAllowed(origin, { url: origin + '/api/session/list', method: 'POST' })).toBe(false);
    expect(previewRequestAllowed(origin, { url: origin + '/api/session/list', method: 'POST',
      uploadData: [{ bytes: Buffer.from('invalid') }] })).toBe(false);
  });

  test('allows only DSH empty editor metadata at creation', () => {
    const draft = { sessionId: 'session-1', workspaceId: 'workspace', agentPreset: 'lobsterai' };
    expect(rpc('session/create', draft)).toBe(true);
    expect(rpc('session/create', { workspaceId: 'new' })).toBe(true);
    for (const extra of [{ prompt: 'Run' }, { cwd: '/' }, { permission: true }, { agentPreset: {} }]) {
      expect(rpc('session/create', { ...draft, ...extra })).toBe(false);
    }
  });

  test('allows only strictly validated session/fork and post-fork session/rename payloads', () => {
    expect(rpc('session/fork', { sessionId: 'session-1', atSeq: 12 })).toBe(true);
    expect(rpc('session/fork', { sessionId: 'session-1', allowMigration: false })).toBe(true);
    for (const invalid of [
      undefined,
      { sessionId: '' },
      { sessionId: 'session-1', origin: 'side' },
      { sessionId: 'session-1', atSeq: -1 },
      { sessionId: 'session-1', atSeq: 1.5 },
      { sessionId: 'session-1', extra: true },
    ]) {
      expect(rpc('session/fork', invalid)).toBe(false);
    }

    expect(rpc('session/rename', { sessionId: 'child-1', title: 'Task 2' })).toBe(true);
    for (const invalid of [
      undefined,
      { sessionId: 'child-1', title: '   ' },
      { sessionId: 'child-1', title: 'Task 2', extra: true },
    ]) {
      expect(rpc('session/rename', invalid)).toBe(false);
    }
  });

  test('allows desktopFiles/open only for file-manager reveal and denies launching files or apps', () => {
    expect(rpc('desktopFiles/open', { path: '/Users/alice/lobsterai/project010', action: 'reveal' })).toBe(true);
    for (const denied of [
      { path: '/Users/alice/lobsterai/project010' },
      { path: '/Users/alice/lobsterai/script.command', action: 'open' },
      { path: '/Users/alice/lobsterai/project010', action: 'reveal', application: 'Terminal' },
      { path: '   ', action: 'reveal' },
      { action: 'reveal' },
      undefined,
    ]) {
      expect(rpc('desktopFiles/open', denied)).toBe(false);
    }
  });
});
