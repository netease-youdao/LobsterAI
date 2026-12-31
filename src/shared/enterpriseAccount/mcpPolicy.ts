// The team directory contains connection metadata only. Never forward command,
// environment, header values or credentials supplied by a catalog entry.
export interface TeamConnector {
  id: string;
  name: string;
  description: string;
  department: string;
  url: string;
  transport: 'http' | 'sse';
  auth: 'none' | 'apiKey' | 'oauth';
  header?: 'Authorization' | 'X-API-Key';
}

export interface McpPolicy {
  teamConnectors: TeamConnector[];
  disabledOfficialIds: string[];
  allowCustom: boolean;
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validAddress(value: string) {
  try {
    const url = new URL(value);
    return /^https:\/\/[^/@]+(?:\/|$)/i.test(value) && !/[\s?#\\]/.test(value)
      && url.port !== '0' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function normalizeMcpPolicy(raw: unknown): McpPolicy | undefined {
  if (!record(raw)) return undefined;
  const connectors = new Map<string, TeamConnector>();
  for (const item of Array.isArray(raw.teamConnectors) ? raw.teamConnectors : []) {
    if (!record(item) || item.enabled === false || item.visible === false) continue;
    const { id, name, url, transport, auth, header } = item;
    if (typeof id !== 'string' || !id.trim() || connectors.has(id) ||
        typeof name !== 'string' || !name.trim() || typeof url !== 'string' || !validAddress(url) ||
        (auth === 'apiKey' && header !== 'Authorization' && header !== 'X-API-Key') ||
        (transport !== 'http' && transport !== 'sse') ||
        (auth !== 'none' && auth !== 'apiKey' && auth !== 'oauth')) continue;
    connectors.set(id, {
      id, name: name.trim(), url, auth, transport,
      description: typeof item.description === 'string' ? item.description : '',
      department: typeof item.department === 'string' ? item.department : '',
      ...(auth === 'apiKey' ? { header: header === 'X-API-Key' ? header : 'Authorization' } : {}),
    });
  }
  const disabled = Array.isArray(raw.disabledOfficialIds) ? raw.disabledOfficialIds : [];
  return {
    teamConnectors: [...connectors.values()],
    disabledOfficialIds: disabled.filter((id): id is string => typeof id === 'string' && Boolean(id)),
    allowCustom: raw.allowCustom !== false,
  };
}

export interface TeamMcpInstall {
  connector: TeamConnector;
  enabled: boolean;
  toolCount: number;
}

export interface TeamMcpRequest {
  enterpriseId: number;
  memberId: number;
  connector: TeamConnector;
  enabled: boolean | null;
  apiKey?: string;
}

export interface TeamMcpResult {
  success: boolean;
  reason?: 'changed' | 'auth' | 'connection' | 'sync' | 'busy';
}

export function sameConnection(a: TeamConnector, b: TeamConnector) {
  return a.id === b.id && a.url === b.url && a.transport === b.transport &&
    a.auth === b.auth && a.header === b.header;
}
