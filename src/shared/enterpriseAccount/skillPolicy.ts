/** Team metadata only. Package URLs and execution rights must never be cached in account context. */
export interface TeamSkill {
  id: string;
  name: string;
  description: string;
  version: string;
  department: string;
  releaseId?: string;
  sha256?: string;
}

export interface SkillPolicy {
  disabledOfficialIds: string[];
  teamSkills: TeamSkill[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeSkillPolicy(value: unknown): SkillPolicy | undefined {
  if (!isRecord(value)) return undefined;
  const ids = new Set<string>();
  const teamSkills: TeamSkill[] = [];
  // The server supplies only the enabled items visible to this membership.
  for (const item of Array.isArray(value.teamSkills) ? value.teamSkills : []) {
    if (!isRecord(item) || item.enabled === false || item.visible === false) continue;
    const { id, name, description, version, department } = item;
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      ids.has(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof version !== 'string' ||
      !version.trim()
    )
      continue;
    ids.add(id);
    teamSkills.push({
      id,
      name,
      version,
      ...(typeof item.releaseId === 'string' && /^[1-9]\d*$/.test(item.releaseId)
        ? { releaseId: item.releaseId } : {}),
      ...(typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)
        ? { sha256: item.sha256 } : {}),
      description: typeof description === 'string' ? description : '',
      department: typeof department === 'string' ? department : '',
    });
  }
  return {
    disabledOfficialIds: Array.isArray(value.disabledOfficialIds)
      ? value.disabledOfficialIds.filter((id): id is string => typeof id === 'string')
      : [],
    teamSkills,
  };
}

export interface TeamInstall {
  skill: TeamSkill;
  enabled: boolean;
  /** Only present for an enabled, locally verified release in the current policy. */
  runtimeId?: string;
}

export const TeamSkillAction = {
  Install: 'install',
  Enable: 'enable',
  Disable: 'disable',
  Remove: 'remove',
} as const;

export interface TeamSkillRequest {
  enterpriseId: number;
  memberId: number;
  id: string;
  version: string;
  releaseId: string;
  sha256: string;
  action: typeof TeamSkillAction[keyof typeof TeamSkillAction];
  confirmation?: string;
  installDisabled?: boolean;
}

export interface TeamSkillResult {
  success: boolean;
  blocked?: boolean;
  confirmation?: string;
  report?: import('../../main/libs/skillSecurity/skillSecurityTypes').SkillSecurityReport;
}

export function sameRelease(a: TeamSkill, b?: Pick<TeamSkill, 'id' | 'releaseId' | 'version' | 'sha256'>): boolean {
  return !!b && a.id === b.id && a.releaseId === b.releaseId && a.version === b.version && a.sha256 === b.sha256;
}
