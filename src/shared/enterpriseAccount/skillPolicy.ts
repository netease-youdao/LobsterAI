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
