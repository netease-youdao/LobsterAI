import { createHmac, randomUUID } from 'crypto';
import path from 'path';

import { catalogAnalyticsId, UsageAnalytics, type UsageParams } from '../../shared/analytics/usage';

export const CapabilityKind = {
  Tool: 'tool',
  Mcp: 'mcp',
  SkillLoad: 'skill_load',
  Skill: 'skill',
  Kit: 'kit',
  Media: 'media',
} as const;

export interface AnalyticsSkill {
  id: string;
  name?: string;
  skillPath: string;
  isOfficial?: boolean;
  isBuiltIn?: boolean;
}

export const SkillLoadTool = { Read: 'read', Skill: 'skill' } as const;
const DSH_MCP_PREFIX = 'mcp__';

const BUILTIN_TOOLS = new Set<string>([
  SkillLoadTool.Read,
  'bash',
  'pwsh',
  'glob',
  'grep',
  'apply_patch',
  'subagent',
  'delegate_agent',
  'write',
  'edit',
  'exec',
  'process',
  'browser',
  'web_search',
  'web_fetch',
  'sessions_spawn',
  'sessions_send',
  'sessions_resume',
  'sessions_read',
  'image',
  'memory_search',
  'memory_get',
]);

export function getResourceAnalyticsSalt(store: {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T): void;
}): string {
  const existing = store.get<string>(UsageAnalytics.ResourceSaltStoreKey);
  if (existing) return existing;
  const salt = randomUUID();
  store.set(UsageAnalytics.ResourceSaltStoreKey, salt);
  return salt;
}

/** Only pseudonyms leave the client; the random salt is an installation-local HMAC key. */
export function resourceAnalyticsId(salt: string, kind: string, value: string): string {
  return createHmac('sha256', salt).update(`${kind}\0${value}`).digest('hex').slice(0, 32);
}

export function classifyCapability(
  name: string,
  input: unknown,
  skills: AnalyticsSkill[],
  salt: string,
  getMcpServerNames?: () => Iterable<string>,
): UsageParams & { capabilityKind: string } {
  const normalized = name.toLowerCase();
  if (/^lobsterai_(image|video)_generate$/.test(normalized))
    return { capabilityKind: CapabilityKind.Media, toolName: normalized };
  const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const file = record.path ?? record.file_path;
  let skill: AnalyticsSkill | undefined;
  let skillName: string | undefined;
  if (normalized === SkillLoadTool.Skill && typeof record.name === 'string' && record.name.trim()) {
    skillName = record.name.trim();
    const matches = skills.filter(item => (item.name || item.id) === skillName);
    if (matches.length === 1) skill = matches[0];
  } else if (normalized === SkillLoadTool.Read && typeof file === 'string' && path.isAbsolute(file)) {
    const normalizePath = (value: string) =>
      process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
    skill = skills.find(item => normalizePath(item.skillPath) === normalizePath(file));
  }
  const skillId = skill?.id ?? skillName;
  if (skillId) {
    return {
      capabilityKind: CapabilityKind.SkillLoad,
      skillId: skill?.isOfficial || skill?.isBuiltIn ? catalogAnalyticsId(skillId) : undefined,
      capabilityId: resourceAnalyticsId(salt, CapabilityKind.Skill, skillId),
      capabilitySource: skill ? (skill.isBuiltIn ? 'builtin' : skill.isOfficial ? 'official' : 'custom') : undefined,
    };
  }
  if (/^[\w-]+__[\w-]+$/.test(name) || /^mcp[_.]/i.test(name)) {
    let server: string | undefined = name.split('__')[0];
    if (name.startsWith(DSH_MCP_PREFIX)) {
      const qualified = name.slice(DSH_MCP_PREFIX.length);
      // Both server and tool names can contain "__". Prefer the registered longest prefix.
      const [first, tool, extra] = qualified.split('__');
      server = tool && extra === undefined ? first : undefined;
      for (const candidate of getMcpServerNames?.() ?? []) {
        if (candidate.length > (server?.length ?? 0) && qualified.startsWith(candidate + '__')) server = candidate;
      }
    }
    return {
      capabilityKind: CapabilityKind.Mcp,
      capabilityId: resourceAnalyticsId(salt, CapabilityKind.Mcp, name),
      serverId: server ? resourceAnalyticsId(salt, 'mcp_server', server) : undefined,
    };
  }
  return {
    capabilityKind: CapabilityKind.Tool,
    toolName: BUILTIN_TOOLS.has(normalized) ? normalized : undefined,
    capabilityId: resourceAnalyticsId(salt, CapabilityKind.Tool, name),
  };
}
