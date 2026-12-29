import fs from 'node:fs';
import path from 'node:path';

import { LEGACY_COMPUTER_USE_ID } from '../../shared/computerUse/constants';
import { type InstalledKitRecord, KitStoreKey } from '../../shared/kit/constants';
import { SKILL_STATE_KEY } from '../../shared/skills/constants';
import type { SqliteStore } from '../sqliteStore';
import {
  computerUseSkillIds,
  CUA_ARCHIVE_PENDING_KEY,
  CUA_PREFERENCE_KEY,
  legacyComputerUseEnabled,
} from './legacyPreference';

type Store = Pick<SqliteStore, 'get' | 'set' | 'getDatabase' | 'transactionWithChanges'>;
type Kits = Record<string, InstalledKitRecord>;
export const CUA_BACKUP_DIR = 'legacy-computer-use-backup';
const id = LEGACY_COMPUTER_USE_ID;

export function retiredSkillIds(store: Pick<Store, 'get'>) {
  const pending = store.get<unknown>(CUA_ARCHIVE_PENDING_KEY);
  if (Array.isArray(pending)) return new Set<string>([id, ...pending]);
  return new Set(computerUseSkillIds(store.get<Kits>(KitStoreKey.Installed) ?? null));
}

function archive(userData: string, ids: string[]) {
  const root = path.join(userData, CUA_BACKUP_DIR);
  let backup: string | undefined;
  let complete = true;
  const move = (parent: string, name: string, skill = false) => {
    const source = path.join(userData, parent, name);
    // All moves are within userData. Never follow linked directories or
    // overwrite an earlier archive, including after a downgrade and retry.
    let current = userData;
    for (const part of [...parent.split('/').filter(Boolean), name]) {
      current = path.join(current, part);
      const entry = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!entry) return;
      if (entry.isSymbolicLink()) {
        // Skill discovery accepts linked directories. Keep a legacy alias
        // suppressed until its owner removes the link or restores the folder.
        if (skill) complete = false;
        return;
      }
    }
    if (skill) {
      const file = path.join(source, 'SKILL.md');
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) complete = false;
      if (!stat?.isFile() || stat.size > 1024 * 1024) return;
      const text = fs.readFileSync(file, 'utf8');
      if (!/^name:\s*["']?computer-use["']?\s*$/mi.test(text) || !/computer-use__|LobsterAI Computer Use/i.test(text)) return;
    }
    if (!backup) {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Unexpected linked backup directory');
      backup = fs.mkdtempSync(path.join(root, 'upgrade-'));
    }
    fs.renameSync(source, path.join(backup, skill ? 'skill-' + name : name));
  };
  for (const name of ids) {
    if (typeof name === 'string' && /^[\w-][\w.-]*$/.test(name)) move('SKILLs', name, true);
  }
  move('runtimes', id);
  move('', 'computer-use-helper');
  move('mcp-bridge/bin', 'computer-use-mcp-server.mjs');
  move(id, 'logs');
  return complete;
}

// Run after history recovery, before skills, MCP or DSH are initialized.
// Commit the preference and retire the catalog entry together. An interrupted
// filesystem move can be retried without activating the old provider.
export function retireComputerUseKit(store: Store, userData: string): void {
  try {
    const read = store.getDatabase().prepare('SELECT value FROM kv WHERE key = ?');
    const raw = (key: string) => (read.get(key) as { value: string } | undefined)?.value;
    const kits: Kits = JSON.parse(raw(KitStoreKey.Installed) ?? '{}');
    if (!kits || typeof kits !== 'object' || Array.isArray(kits)) return;
    const pending = store.get<unknown>(CUA_ARCHIVE_PENDING_KEY);
    const retry: string[] = Array.isArray(pending) ? pending : [];
    const old = kits[id];
    if (!old && Array.isArray(pending) && !retry.length) return;
    const stateText = raw(SKILL_STATE_KEY);
    // Most profiles never installed the kit. Avoid parsing their entire skill
    // catalog on each launch and do not create migration rows for fresh users.
    const state = old || stateText?.includes(id) ? JSON.parse(stateText ?? '{}') : {};
    if (!state || typeof state !== 'object') return;
    const ids = computerUseSkillIds(kits);
    const kept = Array.isArray(state)
      ? state.filter(item => !ids.includes(item?.id))
      : Object.fromEntries(Object.entries(state).filter(([key]) => !ids.includes(key)));
    const hadSkill = Object.keys(kept).length !== Object.keys(state).length;
    const toMove = [...new Set([...ids, ...retry])];
    if (old || hadSkill) {
      store.transactionWithChanges(() => {
        if (raw(CUA_PREFERENCE_KEY) === undefined) {
          store.set(CUA_PREFERENCE_KEY, legacyComputerUseEnabled(kits, state));
        }
        if (old) {
          delete kits[id];
          store.set(KitStoreKey.Installed, kits);
        }
        if (hadSkill) store.set(SKILL_STATE_KEY, kept);
        store.set(CUA_ARCHIVE_PENDING_KEY, toMove);
      });
    }
    if (archive(userData, toMove) && (old || hadSkill || retry.length)) {
      store.set(CUA_ARCHIVE_PENDING_KEY, []);
    }
  } catch (error) {
    console.warn('[DshCua] Legacy kit cleanup deferred', error instanceof Error ? error.name : 'unknown');
  }
}
