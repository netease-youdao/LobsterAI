import type { TeamConnector } from '../../../shared/enterpriseAccount/mcpPolicy';

export interface TeamMcpInstall {
  connector: TeamConnector;
  enabled: boolean;
}

export interface TeamMcpCard {
  connector: TeamConnector;
  install?: TeamMcpInstall;
  unavailable: boolean;
  reconnect: boolean;
}

export function sameConnection(a: TeamConnector, b: TeamConnector) {
  return a.id === b.id && a.url === b.url && a.transport === b.transport &&
    a.auth === b.auth && a.header === b.header;
}

export function teamMcpCards(
  visible: TeamConnector[], installs: TeamMcpInstall[], installedOnly: boolean, query: string,
): TeamMcpCard[] {
  const available = new Map(visible.map(c => [c.id, c]));
  const saved = new Map(installs.map(i => [i.connector.id, i]));
  const normalized = query.trim().toLowerCase();
  const entries = installedOnly ? installs.map(i => available.get(i.connector.id) ?? i.connector) : visible;
  return entries.filter(c => [c.name, c.description, c.department].some(v => v.toLowerCase().includes(normalized)))
    .map(connector => {
      const install = saved.get(connector.id);
      const previous = install?.connector;
      const unavailable = !available.has(connector.id);
      return {
        connector, install, unavailable,
        reconnect: !unavailable && !!previous && !sameConnection(connector, previous),
      };
    });
}

export function updateTeamMcpInstall(
  installs: TeamMcpInstall[], connector: TeamConnector, enabled: boolean | null,
) {
  const other = installs.filter(i => i.connector.id !== connector.id);
  if (enabled === null) return other;
  const next = { connector, enabled };
  return other.length === installs.length ? [next, ...other]
    : installs.map(i => i.connector.id === connector.id ? next : i);
}
