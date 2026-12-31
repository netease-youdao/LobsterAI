import { sameConnection, type TeamConnector, type TeamMcpInstall } from '../../../shared/enterpriseAccount/mcpPolicy';

export interface TeamMcpCard {
  connector: TeamConnector;
  install?: TeamMcpInstall;
  unavailable: boolean;
  reconnect: boolean;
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
