import { describe, expect, test } from 'vitest';

import { dsh } from '../../../../package.json';
import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { WorkbenchOffice, type WorkbenchPreferences } from '../../../shared/dshEngine/workbench';
import {
  workbenchCohort,
  type WorkbenchEnvironment,
  type WorkbenchRelease,
  WorkbenchRollout,
} from './workbenchRollout';

function fixture() {
  const env: WorkbenchEnvironment = {
    disabled: false, packaged: false, account: 'alice', device: 'mac-1',
    version: '2026.12.22', platform: 'darwin', runtime: dsh.version,
  };
  const storage = new Map<string, WorkbenchPreferences & { enabled?: boolean }>();
  const rollout = new WorkbenchRollout({
    environment: () => env, read: key => storage.get(key), write: (key, value) => storage.set(key, value),
  });
  return { env, storage, rollout };
}

describe('workbench rollout', () => {
  test('packaged Computer Use stays desktop-only and respects the runtime and emergency gates', () => {
    const { env } = fixture();
    const enabled = { ...env, packaged: true, builtinCua: true };
    expect(workbenchCohort(enabled)?.sources).toEqual([CoworkSessionSource.Desktop]);
    expect(workbenchCohort({ ...enabled, platform: 'linux' })).toBeNull();
    expect(workbenchCohort({ ...enabled, disabled: true })).toBeNull();
    expect(workbenchCohort({ ...enabled, runtime: 'changed' })).toBeNull();
  });

  test('the catalog is available outside the desktop cohort without granting preview access', () => {
    const { rollout, env } = fixture();
    env.packaged = true;
    expect(rollout.canReadPluginCatalog()).toBe(true);
    expect(rollout.capture()).toBeNull();
    env.disabled = true;
    expect(rollout.canReadPluginCatalog()).toBe(false);
    env.disabled = false;
    env.account = '';
    expect(rollout.canReadPluginCatalog()).toBe(false);
  });

  test('enables the desktop client without a saved preference but keeps release and runtime checks', () => {
    const { rollout, env } = fixture();
    expect(rollout.capture()).toBeNull();
    expect(rollout.preferences()).toEqual({ scope: workbenchCohort(env)?.scope, office: Object.values(WorkbenchOffice) });
    expect(rollout.capture()?.allows(CoworkSessionSource.Desktop)).toBe(true);
    for (const patch of [{ packaged: true }, { device: '' }, { account: '' }, { disabled: true },
      { runtime: null }, { runtime: '0.3.0-rc.6' }]) expect(workbenchCohort({ ...env, ...patch })).toBeNull();
  });

  test.each([false, true])('ignores a legacy trial preference of %s while keeping Office choices', enabled => {
    const { rollout, env, storage } = fixture();
    const scope = workbenchCohort(env)!.scope;
    const key = 'dsh_workbench_' + scope;
    const legacy = { scope, enabled, office: [WorkbenchOffice.Word] };
    storage.set(key, legacy);
    expect(rollout.preferences()).toEqual({ scope, office: legacy.office });
    const grant = rollout.capture()!;
    expect(grant.allows(CoworkSessionSource.Desktop)).toBe(true);
    expect(storage.get(key)).toEqual(legacy);
    expect(rollout.preferences({ scope, enabled: false, office: [] })).toEqual({ scope, office: [] });
    expect(storage.get(key)).toEqual({ scope, office: [] });
    expect(grant.current()).toBe(true);
  });

  test('the allowlist and percentage cannot opt in other platforms or sources', () => {
    const { env } = fixture();
    const rule: WorkbenchRelease = {
      platforms: ['darwin'], sources: [CoworkSessionSource.Desktop], internalScopes: [env.account], basisPoints: 0,
    };
    expect(workbenchCohort(env, rule)?.sources).toEqual([CoworkSessionSource.Desktop]);
    expect(workbenchCohort({ ...env, platform: 'win32' }, rule)).toBeNull();
    expect(workbenchCohort({ ...env, account: 'bob' }, rule)).toBeNull();
    const sample = { ...rule, internalScopes: [], basisPoints: 1500 };
    const assignments = () => Array.from({ length: 200 }, (_, index) =>
      workbenchCohort({ ...env, account: 'member-' + index }, sample)?.scope);
    const first = assignments();
    expect(first).toEqual(assignments());
    expect(first.filter(Boolean).length).toBeGreaterThan(0);
    expect(first.filter(Boolean).length).toBeLessThan(200);
  });

  test('preferences belong to one account, installation and version and reject stale callbacks', () => {
    const { env, rollout, storage } = fixture();
    const initial = rollout.preferences()!;
    const update = { ...initial, office: [WorkbenchOffice.Word] };
    expect(rollout.preferences(update)).toEqual(update);
    const grant = rollout.capture()!;
    expect(grant.current()).toBe(true);
    expect(grant.allows(CoworkSessionSource.Desktop)).toBe(true);
    for (const source of [CoworkSessionSource.Im, CoworkSessionSource.Cloud, CoworkSessionSource.Scheduled,
      CoworkSessionSource.DshExternal]) expect(grant.allows(source)).toBe(false);
    const original = { ...env };
    for (const change of [{ account: 'bob' }, { device: 'mac-2' }, { version: '2026.12.23' }]) {
      Object.assign(env, original, change);
      expect(rollout.capture()).toBeNull();
      expect(rollout.preferences()?.office).toEqual(Object.values(WorkbenchOffice));
      expect(rollout.preferences(update)).toBeNull();
      expect(grant.current()).toBe(false);
      expect(storage.size).toBe(1);
    }
    Object.assign(env, original);
    expect(rollout.preferences()).toEqual(update);
    const restored = rollout.capture()!;
    expect(rollout.preferences(initial)).toEqual(initial);
    expect(restored.current()).toBe(true);
    expect(grant.current()).toBe(false);
  });

  test('ignores invalid saved formats and rejects malformed updates without revoking access', () => {
    const { rollout, storage, env } = fixture();
    const scope = workbenchCohort(env)!.scope;
    const key = 'dsh_workbench_' + scope;
    storage.set(key, { scope: 'other', office: [] });
    const initial = { scope, office: Object.values(WorkbenchOffice) };
    expect(rollout.preferences()).toEqual(initial);
    const grant = rollout.capture()!;
    for (const invalid of [{ office: 'word' }, { office: [null] }, { scope: '' }]) {
      expect(rollout.preferences({ ...initial, ...invalid })).toBeNull();
      expect(grant.current()).toBe(true);
    }
    expect(storage.get(key)).toEqual({ scope: 'other', office: [] });
  });

  test('a global stop revokes outstanding grants even if the same account later regains access', () => {
    const { rollout, env } = fixture();
    const initial = rollout.preferences()!;
    const grant = rollout.capture()!;
    env.disabled = true;
    expect(rollout.preferences()).toBeNull();
    expect(grant.current()).toBe(false);
    expect(rollout.preferences(initial)).toBeNull();
    env.disabled = false;
    expect(rollout.capture()).toBeNull();
    expect(rollout.preferences()).toEqual(initial);
    expect(rollout.capture()?.current()).toBe(true);
    expect(grant.current()).toBe(false);
  });
});
