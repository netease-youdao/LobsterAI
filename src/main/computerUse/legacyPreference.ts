import { LEGACY_COMPUTER_USE_ID } from '../../shared/computerUse/constants';
import type { InstalledKitRecord } from '../../shared/kit/constants';

export const CUA_PREFERENCE_KEY = 'dsh_builtin_computer_use_enabled';
export const CUA_ARCHIVE_PENDING_KEY = 'dsh_computer_use_pending_archive';

type Kits = Record<string, InstalledKitRecord>;

export function computerUseSkillIds(kits: Kits | null): string[] {
  const id = LEGACY_COMPUTER_USE_ID;
  const aliases = kits?.[id]?.skills?.skillIds;
  const alias = Array.isArray(aliases) ? aliases[0] : undefined;
  // Never treat another kit's skill or a path supplied in old metadata as ours.
  if (typeof alias !== 'string' || alias === id || !/^[\w-][\w.-]*$/.test(alias)
    || Object.entries(kits ?? {}).some(([key, kit]) => key !== id
      && Array.isArray(kit?.skills?.skillIds) && kit.skills.skillIds.includes(alias))) return [id];
  return [alias, id];
}

export function legacyComputerUseEnabled(kits: Kits | null, raw: unknown) {
  if (!raw || typeof raw !== 'object') return false;
  for (const id of computerUseSkillIds(kits)) {
    const entry = Array.isArray(raw)
      ? raw.find(item => item?.id === id)
      : (raw as Record<string, unknown>)[id];
    if (entry !== undefined) return entry?.enabled === true;
  }
  return true;
}
