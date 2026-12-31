import { describe, expect, test, vi } from 'vitest';

import { CuaPreviewIssue, LEGACY_COMPUTER_USE_ID } from '../../../shared/computerUse/constants';
import { KitStoreKey } from '../../../shared/kit/constants';
import { SKILL_STATE_KEY } from '../../../shared/skills/constants';
import { CUA_PREFERENCE_KEY } from '../../computerUse/legacyPreference';
import { cuaTrialPatch } from './cuaExperiment';
import { CuaSettings } from './cuaSettings';

const kit = LEGACY_COMPUTER_USE_ID;
const ns = 'ui-cua';
function fixture(state?: unknown, alias: string = kit) {
  const data = new Map<string, string>();
  if (state !== undefined) {
    data.set(KitStoreKey.Installed, JSON.stringify({ [kit]: { skills: { skillIds: [alias] } } }));
    data.set(SKILL_STATE_KEY, JSON.stringify(state));
  }
  let account = 'first';
  const settings = new CuaSettings({
    get: key => data.get(key) ?? null, set: (key, value) => data.set(key, value),
  }, () => account);
  const row = { ns, value: { enabled: false, blockSystemInput: true }, revision: 5 };
  const client = { call: vi.fn().mockResolvedValue({ writable: true, namespaces: [row] }) };
  return { data, settings, client, row, switchAccount: () => { account = 'second'; } };
}

describe('built-in Computer Use', () => {
  test.each([
    { transport: {}, disabled: false, issue: CuaPreviewIssue.Missing },
    { transport: { invalidTransport: true }, disabled: false, issue: CuaPreviewIssue.Invalid },
    { transport: { native: '/private/transport' }, disabled: true, issue: CuaPreviewIssue.Disabled },
    { transport: { native: '/private/transport' }, disabled: false, issue: undefined },
  ])('reports preview status separately from tool availability ($issue)', async ({ transport, disabled, issue }) => {
    const settings = new CuaSettings({ get: () => null, set: vi.fn() }, undefined, transport, disabled);
    const { client, row } = fixture();
    row.value.enabled = true;
    const state = await settings.access(client, () => true);
    expect(state).toEqual({ enabled: true, writable: true, previewIssue: issue });
    expect(JSON.stringify(state)).not.toContain('/private/transport');
  });

  test('defaults on without a kit and keeps the original choice independently of old skill files', () => {
    expect(fixture().settings.initialEnabled()).toBe(true);
    expect(fixture({}).settings.initialEnabled()).toBe(true);
    expect(fixture({ [kit]: { enabled: true } }).settings.initialEnabled()).toBe(true);
    const { data, settings } = fixture([{ id: 'legacy', enabled: false }, { id: kit, enabled: true }], 'legacy');
    expect(settings.initialEnabled()).toBe(false);
    data.delete(SKILL_STATE_KEY);
    data.delete(KitStoreKey.Installed);
    expect(settings.initialEnabled()).toBe(false);
  });

  test('preserves disabled values and fails closed on malformed records', () => {
    const { data, settings } = fixture({ [kit]: { enabled: false } });
    expect(settings.initialEnabled()).toBe(false);
    data.set(CUA_PREFERENCE_KEY, 'oops');
    expect(settings.initialEnabled()).toBe(false);
    data.delete(CUA_PREFERENCE_KEY);
    data.set(SKILL_STATE_KEY, '{');
    expect(settings.initialEnabled()).toBe(false);
    data.set(SKILL_STATE_KEY, 'null');
    expect(settings.initialEnabled()).toBe(false);
    expect(data.has(CUA_PREFERENCE_KEY)).toBe(false);
  });

  test('uses the live revision and only persists confirmed changes to the new preference', async () => {
    const other = { id: 'other', enabled: false };
    const { settings, client, data } = fixture([other, { id: 'legacy', enabled: false }], 'legacy');
    client.call.mockResolvedValueOnce({ writable: true, namespaces: [{ ns, value: { enabled: false }, revision: 7 }] })
      .mockResolvedValueOnce({ ns, value: { enabled: true } });
    expect(await settings.access(client, () => true, true)).toEqual({ enabled: true, writable: true });
    expect(client.call.mock.calls[1].slice(0, 2)).toEqual(['settings/mutate', {
      ns, expectedRevision: 7, ops: [{ op: 'set', path: ['enabled'], value: true }],
    }]);
    expect(JSON.parse(data.get(SKILL_STATE_KEY)!)).toEqual([other, { id: 'legacy', enabled: false }]);
    expect(data.get(CUA_PREFERENCE_KEY)).toBe('true');
  });

  test('rejects stale owners, read-only config, and unconfirmed writes', async () => {
    const { settings, client, row, data } = fixture();
    await expect(settings.access(client, () => false, true)).rejects.toThrow();
    client.call.mockResolvedValueOnce({ writable: false, namespaces: [row] });
    await expect(settings.access(client, () => true, true)).rejects.toThrow();
    expect(client.call).toHaveBeenCalledTimes(2);
    await expect(settings.access(client, () => true, true)).rejects.toThrow();
    expect(data.has(CUA_PREFERENCE_KEY)).toBe(false);
  });

  test('a new account never inherits a saved approval, including when previously disabled', async () => {
    const { settings, client, switchAccount } = fixture();
    await settings.bindAccount(client);
    switchAccount();
    await settings.bindAccount(client);
    expect(client.call).toHaveBeenCalledTimes(1);
    client.call.mockResolvedValueOnce({ allowedApps: [{ id: 'saved' }], blockedApps: [{ id: 'blocked' }] })
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ allowedApps: [] });
    await settings.bindAccount(client, true);
    expect(client.call.mock.calls.slice(1).map(([method]) => method)).toEqual([
      'cuaAccess/applications', 'cuaAccess/revoke', 'cuaAccess/retryApproval', 'cuaAccess/applications',
    ]);
  });

  test('a bundled helper works without loading optional Desktop transport modules', () => {
    const patch = cuaTrialPatch('- id: ui-cua\n  disabled: true\n', false, false);
    expect(patch).toContain('disabled: false');
    expect(patch).toContain('enabled: false');
    expect(patch).toContain('lobster-cua-context');
    expect(patch).not.toContain('lobster-cua-transport');
  });
});
