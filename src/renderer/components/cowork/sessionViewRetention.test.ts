import { describe, expect, test } from 'vitest';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import {
  BuiltinSessionViewId,
  DSH_CONTEXT_PLUGIN,
  DshContextViewId,
  EMPTY_SESSION_EXTENSION_CATALOG,
  SessionExtensionKind,
} from '../../../shared/dshEngine/sessionExtensions';
import {
  currentSessionView,
  selectSessionView,
  SESSION_VIEW_RETAIN_MS,
  SessionGuestKind,
  type SessionViewAccess,
} from './sessionViewRetention';

const { Chat, Trajectory } = BuiltinSessionViewId;
const { Context, Fleet } = DshContextViewId;
const other = 'custom-view';
const owner = {
  sessionId: 'local-a', dshSessionId: 'dsh-a', accountGeneration: 1, permissionPreset: DshPermissionPreset.ReadOnly,
};
const catalog = {
  ...EMPTY_SESSION_EXTENSION_CATALOG,
  pluginsFingerprint: 'plugins-1',
  runtimeCalibrated: true,
  items: [Context, Fleet, other].map(id => ({
    id, label: id, builtin: false, order: 1, verifiedAtRuntime: true, kind: SessionExtensionKind.ConversationView,
    pluginName: id === other ? 'third-party-plugin' : DSH_CONTEXT_PLUGIN,
  })),
};
const access: SessionViewAccess = { owner, nativeChat: true, canOpenWorkbench: true, trajectory: true, catalog };
const expiry = SESSION_VIEW_RETAIN_MS;

describe('session view retention', () => {
  test('chat creates nothing, and an intent may only warm an authorized, scoped document', () => {
    expect(selectSessionView(undefined, access, Chat, 0)).toBeUndefined();
    for (const view of [Chat, other, 'absent']) {
      expect(selectSessionView(undefined, access, view, 0, true)).toBeUndefined();
    }
    const unscoped = { ...access, owner: { ...owner, dshSessionId: 'a'.repeat(257) } };
    expect(selectSessionView(undefined, unscoped, Context, 1, true)).toBeUndefined();
    const warm = selectSessionView(undefined, access, Context, 1, true);
    expect(warm?.id).toBe(Chat);
    expect(warm?.guests).toEqual([{
      kind: SessionGuestKind.Context, fingerprint: catalog.pluginsFingerprint,
      view: Context, prewarm: true, expiresAt: 1 + expiry, mountedAt: 1,
    }]);
    expect(selectSessionView(warm, access, Fleet, 2, true)).toBe(warm);
    const open = selectSessionView(warm, access, Fleet, 3);
    expect(open?.id).toBe(Fleet);
    expect(open?.guests).toEqual([{
      kind: SessionGuestKind.Context, fingerprint: catalog.pluginsFingerprint, view: Fleet, mountedAt: 1,
    }]);
    expect(selectSessionView(open, access, Context, 4, true)).toBe(open);
    const second = selectSessionView(open, access, Trajectory, 5, true);
    expect(second?.id).toBe(Fleet);
    expect(second?.guests[0]).toBe(open?.guests[0]);
    expect(second?.guests[1]).toEqual({
      kind: SessionGuestKind.Trajectory, view: Trajectory, prewarm: true, expiresAt: 5 + expiry, mountedAt: 5,
    });
    expect(currentSessionView(second, access, 5 + expiry)?.guests).toEqual(open?.guests);
  });

  test('context and trajectory keep separate documents in stable order with independent deadlines', () => {
    const initial = selectSessionView(undefined, access, Trajectory, 0);
    const plugin = selectSessionView(initial, access, Context, 1);
    expect(plugin?.guests.map(item => item.view)).toEqual([Trajectory, Context]);
    const fleet = selectSessionView(plugin, access, Fleet, 5);
    expect(fleet?.guests.map(item => item.view)).toEqual([Trajectory, Fleet]);
    expect(fleet?.guests[0]).toBe(plugin?.guests[0]);
    const chat = selectSessionView(fleet, access, Chat, 10);
    expect(chat?.guests.map(item => item.expiresAt)).toEqual([expiry + 1, expiry + 10]);
    expect(selectSessionView(chat, access, Chat, 11)).toBe(chat);
    const reopened = selectSessionView(chat, access, Trajectory, 12);
    expect(reopened?.guests.map(item => item.expiresAt)).toEqual([undefined, expiry + 10]);
    expect(currentSessionView(reopened, access, expiry + 1)).toBe(reopened);
    expect(currentSessionView(chat, access, expiry + 1)?.guests.map(item => item.view)).toEqual([Fleet]);
    expect(currentSessionView(chat, access, expiry + 10)).toBeUndefined();
    const late = selectSessionView(chat, access, Trajectory, expiry + 10);
    expect(late?.guests[0].mountedAt).toBe(expiry + 10);
    expect(currentSessionView(chat, access, Infinity)).toBeUndefined();
    expect(currentSessionView(reopened, access, Infinity)?.guests).toEqual(initial?.guests);
  });

  test('an active or hidden document cannot outlive its binding, permissions or account', () => {
    const first = selectSessionView(undefined, access, Trajectory, 0);
    const open = selectSessionView(first, access, Context, 1);
    const hidden = selectSessionView(open, access, Chat, 2);
    for (const selection of [first, open, hidden]) {
      expect(currentSessionView(selection, access, 3)).toBe(selection);
      expect(currentSessionView(selection, undefined, 4)).toBeUndefined();
      for (const next of [
        { ...owner, sessionId: 'local-b' },
        { ...owner, dshSessionId: 'dsh-b' },
        { ...owner, accountGeneration: 2 },
        { ...owner, permissionPreset: DshPermissionPreset.WorkspaceWrite },
        { ...owner }, // Back to A after a binding change.
      ]) {
        expect(currentSessionView(selection, { ...access, owner: next }, 5)).toBeUndefined();
      }
    }
  });

  test('only registered views from dsh-context can use its document and stale plugin state is dropped', () => {
    const scoped = selectSessionView(undefined, access, Trajectory, 0);
    const plugin = selectSessionView(scoped, access, Context, 1);
    const disabled = currentSessionView(plugin, { ...access, trajectory: false }, 2);
    expect(disabled?.id).toBe(Context);
    expect(disabled?.guests.map(item => item.view)).toEqual([Context]);
    for (const changed of [
      { ...catalog, provisional: true },
      { ...catalog, items: [] },
      { ...catalog, items: catalog.items.map(item => ({ ...item, pluginName: 'other' })) },
      { ...catalog, items: catalog.items.map(item => ({ ...item, verifiedAtRuntime: false })) },
      { ...catalog, items: catalog.items.map(item => ({ ...item, kind: SessionExtensionKind.RightSidebarTab })) },
    ]) {
      const next = { ...access, catalog: changed };
      for (const view of [Context, Fleet]) {
        expect(selectSessionView(undefined, next, view, 2, true)).toBeUndefined();
        expect(selectSessionView(undefined, next, view, 2)).toBeUndefined();
      }
    }
    for (const next of [
      { ...access, catalog: { ...catalog, items: [] } },
      { ...access, catalog: { ...catalog, pluginsFingerprint: 'changed' } },
    ]) {
      const current = currentSessionView(plugin, next, 3);
      expect(current?.id).toBe(Chat);
      expect(current?.guests.map(item => item.view)).toEqual([Trajectory]);
      expect(currentSessionView(current, access, 4)?.id).toBe(Chat);
    }
  });

  test('read-only sessions can open registered views explicitly without speculative loads', () => {
    const readOnly = { ...access, canOpenWorkbench: false };
    for (const view of [Trajectory, Context, Fleet]) {
      expect(selectSessionView(undefined, readOnly, view, 1, true)).toBeUndefined();
      const intent = selectSessionView(undefined, access, view, 1, true);
      expect(currentSessionView(intent, readOnly, 2)).toBeUndefined();
      const opened = selectSessionView(undefined, readOnly, view, 2);
      expect(opened?.id).toBe(view);
      expect(selectSessionView(opened, readOnly, Chat, 3)?.guests[0].expiresAt).toBe(expiry + 3);
    }
  });

  test('other plugins never use the scoped clients or stay mounted on native chat', () => {
    const first = selectSessionView(undefined, access, Trajectory, 1);
    const scoped = selectSessionView(first, access, Context, 2);
    const plugin = selectSessionView(scoped, access, other, 3);
    expect(plugin?.guests.map(item => item.kind)).toEqual([SessionGuestKind.Extension]);
    expect(selectSessionView(plugin, access, Context, 4, true)).toBe(plugin);
    expect(selectSessionView(plugin, access, Chat, 5)).toBeUndefined();
    const fallback = { ...access, nativeChat: false };
    expect(selectSessionView(undefined, fallback, Trajectory, 6, true)).toBeUndefined();
    const legacy = selectSessionView(undefined, fallback, other, 7);
    expect(selectSessionView(legacy, fallback, Chat, 8)?.guests).toBe(legacy?.guests);
  });
});
