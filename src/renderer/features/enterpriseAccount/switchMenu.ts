import { AccountMenuMoreItemKind } from '@shared/accountMenuMore/constants';
import type { EnterpriseAccountContext, EnterpriseAccountIdentity } from '@shared/enterpriseAccount/types';

import type { AccountMenuMoreNode } from '../../services/accountMenuMore';

export function withTeamIntro(nodes: AccountMenuMoreNode[], url: string, label: string): AccountMenuMoreNode[] {
  const exists = nodes.some(node => {
    const links = node.kind === AccountMenuMoreItemKind.Group ? node.links : [node];
    return links.some(item => item.url.split('?')[0].replace(/\/$/, '') === url || item.label === label);
  });
  return exists ? nodes : [...nodes, { kind: AccountMenuMoreItemKind.Link, key: 'team-intro', url, label }];
}

export function switchIdentities(identities: EnterpriseAccountIdentity[], current: EnterpriseAccountContext | null) {
  const teams = new Map(identities.map(team => [team.enterpriseId, team]));
  if (current && !teams.has(current.enterpriseId)) teams.set(current.enterpriseId, current);
  return [...teams.values()];
}
