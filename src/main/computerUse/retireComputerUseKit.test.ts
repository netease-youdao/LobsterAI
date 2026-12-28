import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { LEGACY_COMPUTER_USE_ID as kit } from '../../shared/computerUse/constants';
import { KitStoreKey } from '../../shared/kit/constants';
import { SKILL_STATE_KEY } from '../../shared/skills/constants';
import { CUA_ARCHIVE_PENDING_KEY, CUA_PREFERENCE_KEY } from './legacyPreference';
import { retireComputerUseKit, retiredSkillIds } from './retireComputerUseKit';

const dispose: (() => void)[] = [];
afterEach(() => { for (const cleanup of dispose.splice(0)) cleanup(); });

const other = { id: 'other', enabled: true };
const oldSkill = '---\nname: computer-use\ndescription: LobsterAI Computer Use (computer-use__*)\n---';
function fixture(alias = kit as string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retire-kit-'));
  const db = new Database(':memory:');
  dispose.push(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const store = {
    getDatabase: () => db,
    get<T>(key: string): T | undefined {
      const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
      return row && JSON.parse(row.value);
    },
    set(key: string, value: unknown) {
      db.prepare('INSERT OR REPLACE INTO kv VALUES (?, ?)').run(key, JSON.stringify(value));
    },
    transactionWithChanges: (write: () => void) => { db.transaction(write)(); },
  };
  const install = (name: string, value = oldSkill) => {
    const dir = path.join(root, 'SKILLs', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), value);
    return dir;
  };
  store.set(KitStoreKey.Installed, { [kit]: { id: kit, skills: { skillIds: [alias] } }, other });
  return { db, root, store, install, upgrade: () => retireComputerUseKit(store, root) };
}

describe('retiring the desktop kit before startup', () => {
  test.each([true, false, undefined])('moves the original skill and runtime out of discovery, enabled=%s', enabled => {
    const { store, root, install, upgrade } = fixture();
    const skill = install(kit);
    const otherDir = install('other', 'private skill');
    const runtime = path.join(root, 'runtimes', kit);
    const helper = path.join(root, 'computer-use-helper');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(helper);
    fs.writeFileSync(path.join(helper, 'state.json'), 'old grants');
    store.set(SKILL_STATE_KEY, { other, ...(enabled === undefined ? {} : { [kit]: { enabled } }) });
    upgrade();
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(enabled ?? true);
    expect(store.get(KitStoreKey.Installed)).toEqual({ other });
    expect(store.get(SKILL_STATE_KEY)).toEqual({ other });
    expect([skill, runtime, helper].some(dir => fs.existsSync(dir))).toBe(false);
    expect(fs.existsSync(otherDir)).toBe(true);
    const backup = path.join(root, 'legacy-computer-use-backup');
    const folders = fs.readdirSync(backup);
    expect(folders).toHaveLength(1);
    expect(fs.readFileSync(path.join(backup, folders[0], 'computer-use-helper/state.json'), 'utf8')).toBe('old grants');
    expect(fs.existsSync(path.join(root, 'dsh-profile'))).toBe(false);
  });

  test('carries disabled aliases through an interrupted archive and retries without changing newer preferences', () => {
    const alias = 'computer-use-2';
    const { store, root, install, upgrade } = fixture(alias);
    const skill = install(alias);
    store.set(SKILL_STATE_KEY, [other, { id: alias, enabled: false }, { id: kit, enabled: true }]);
    const blocked = path.join(root, 'legacy-computer-use-backup');
    fs.writeFileSync(blocked, 'occupied');
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(false);
    expect(store.get(SKILL_STATE_KEY)).toEqual([other]);
    expect(retiredSkillIds(store).has(alias)).toBe(true);
    expect(fs.existsSync(skill)).toBe(true);
    fs.unlinkSync(blocked);
    store.set(CUA_PREFERENCE_KEY, true);
    upgrade();
    expect(fs.existsSync(skill)).toBe(false);
    expect(store.get(CUA_ARCHIVE_PENDING_KEY)).toEqual([]);
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(true);
  });

  test('retains an existing off preference, never follows an alias outside the skill root', () => {
    const { root, store, upgrade, install } = fixture('../private');
    store.set(CUA_PREFERENCE_KEY, false);
    store.set(SKILL_STATE_KEY, { [kit]: { enabled: true }, '../private': other });
    const privateDir = install('../private');
    const custom = install(kit, 'user-authored');
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(false);
    expect(store.get(SKILL_STATE_KEY)).toEqual({ '../private': other });
    expect(fs.existsSync(privateDir)).toBe(true);
    expect(fs.existsSync(custom)).toBe(true);
    expect(fs.existsSync(path.join(root, 'legacy-computer-use-backup'))).toBe(false);
  });

  test('leaves fresh profiles alone and migrates an orphaned off choice without a kit record', () => {
    const { store, root, upgrade } = fixture();
    store.set(KitStoreKey.Installed, { other });
    store.set(SKILL_STATE_KEY, { other });
    upgrade();
    expect(store.get(CUA_ARCHIVE_PENDING_KEY)).toBeUndefined();
    expect(store.get(CUA_PREFERENCE_KEY)).toBeUndefined();
    expect(fs.readdirSync(root)).toEqual([]);
    store.set(SKILL_STATE_KEY, { other, [kit]: { enabled: false } });
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(false);
    expect(store.get(SKILL_STATE_KEY)).toEqual({ other });
  });

  test('moves only the old generated bridge and its logs and leaves sibling servers in place', () => {
    const { root, upgrade } = fixture();
    const bin = path.join(root, 'mcp-bridge', 'bin');
    const logs = path.join(root, kit, 'logs');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(logs, { recursive: true });
    const script = 'computer-use-mcp-server.mjs';
    fs.writeFileSync(path.join(bin, script), 'bridge');
    fs.writeFileSync(path.join(bin, 'other.mjs'), 'other');
    fs.writeFileSync(path.join(logs, 'legacy.log'), 'legacy');
    upgrade();
    expect(fs.readdirSync(bin)).toEqual(['other.mjs']);
    expect(fs.existsSync(logs)).toBe(false);
    const backup = path.join(root, 'legacy-computer-use-backup');
    expect(fs.readdirSync(path.join(backup, fs.readdirSync(backup)[0])).sort()).toEqual([script, 'logs']);
  });

  test('never follows a linked legacy skill or lets a linked alias reappear after restart', () => {
    const alias = 'computer-use-2';
    const { root, install, store, upgrade } = fixture(alias);
    const target = install('../private');
    const link = path.join(root, 'SKILLs', alias);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, 'junction');
    upgrade();
    upgrade();
    expect(retiredSkillIds(store).has(alias)).toBe(true);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe(oldSkill);
    fs.unlinkSync(link);
    upgrade();
    expect(retiredSkillIds(store).has(alias)).toBe(false);
  });

  test('leaves corrupt records alone and rolls back all metadata on a failed database write', () => {
    const { store, db, install, upgrade } = fixture();
    const skill = install(kit);
    db.prepare('INSERT INTO kv VALUES (?, ?)').run(SKILL_STATE_KEY, '{');
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBeUndefined();
    store.set(SKILL_STATE_KEY, { [kit]: { enabled: false } });
    db.exec("CREATE TRIGGER fail_kit BEFORE INSERT ON kv WHEN NEW.key = 'kits_installed' BEGIN SELECT RAISE(ABORT, 'busy'); END");
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBeUndefined();
    expect(store.get(KitStoreKey.Installed)).toHaveProperty(kit);
    expect(fs.existsSync(skill)).toBe(true);
    db.exec('DROP TRIGGER fail_kit');
    upgrade();
    expect(store.get(CUA_PREFERENCE_KEY)).toBe(false);
  });
});
