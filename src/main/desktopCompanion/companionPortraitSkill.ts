import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { type InstalledKitRecord, KitStoreKey } from '../../shared/kit/constants';
import { resolveSkillInstallTarget } from '../skills/skillInstallTarget';
import { resolveBundledSkinCreatorSkillDir, type SkinPackSkillStore } from '../skins/skinPackSkillResources';
import { companionPortraitKit, installedCompanionPortraitKit } from './companionPortraitKit';

export function installCompanionPortraitSkill(root: string, store: SkinPackSkillStore): string {
  const kits = store.get<Record<string, InstalledKitRecord>>(KitStoreKey.Installed) ?? {};
  const existing = kits[CompanionPortrait.KitId];
  const previousId = existing?.skills?.skillIds.find(id =>
    id === CompanionPortrait.SkillId || /^companion-portrait-designer-\d+$/.test(id));
  const dir = previousId ? path.join(root, previousId) : resolveSkillInstallTarget(root, CompanionPortrait.SkillId).targetDir;
  const id = path.basename(dir);
  const target = path.join(dir, 'SKILL.md');
  if (previousId && existing.version === companionPortraitKit.version && fs.existsSync(target)) return id;
  const source = resolveBundledSkinCreatorSkillDir(undefined, CompanionPortrait.SkillId);
  if (!source) throw new Error('Bundled companion designer skill is unavailable');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, randomUUID() + '.tmp');
  try {
    fs.copyFileSync(path.join(source, 'SKILL.md'), tmp, fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  store.set(KitStoreKey.Installed, { ...kits, [CompanionPortrait.KitId]: {
    ...installedCompanionPortraitKit(id), installedAt: existing?.installedAt ?? Date.now(),
  } });
  return id;
}

export function refreshCompanionPortraitSkill(root: string, store: SkinPackSkillStore): void {
  if (!store.get<Record<string, InstalledKitRecord>>(KitStoreKey.Installed)?.[CompanionPortrait.KitId]) return;
  try {
    installCompanionPortraitSkill(root, store);
  } catch (error) {
    console.warn('[CompanionPortrait] Could not refresh the designer skill:', error);
  }
}
