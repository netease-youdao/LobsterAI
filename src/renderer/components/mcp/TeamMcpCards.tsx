import { PlusIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import type { TeamConnector } from '../../../shared/enterpriseAccount/mcpPolicy';
import { sameConnection, type TeamMcpCard } from '../../features/enterpriseAccount/teamMcp';
import { i18nService } from '../../services/i18n';
import CardToggle from '../common/CardToggle';
import McpCard from './McpCard';
import McpDetailModal from './McpDetailModal';

interface Props {
  cards: TeamMcpCard[];
  update: (connector: TeamConnector, enabled: boolean | null) => void;
}

const primary = 'rounded-full bg-action px-4 py-2 text-sm font-medium text-action-foreground hover:bg-action-hover';

function status(card: TeamMcpCard) {
  if (card.unavailable) return i18nService.t('mcpTeamRestricted');
  if (card.reconnect) return i18nService.t('mcpTeamChanged');
  return card.connector.description || card.connector.url;
}

export default function TeamMcpCards({ cards, update }: Props) {
  const [target, setTarget] = useState<TeamMcpCard>();
  const [removing, setRemoving] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const current = target && cards.find(c => sameConnection(c.connector, target.connector)
    && c.unavailable === target.unavailable && c.reconnect === target.reconnect);
  useEffect(() => {
    if (target && !current) setTarget(undefined);
  }, [current, target]);
  const close = () => setTarget(undefined);
  const open = (card: TeamMcpCard) => {
    setRemoving(false);
    setAuthorized(false);
    setTarget(card);
  };

  function control(card: TeamMcpCard) {
    if (card.unavailable || card.reconnect) return null;
    if (!card.install) return <PlusIcon className="h-6 w-6 rounded-md bg-surface-raised p-1" aria-hidden="true" />;
    return (
      <CardToggle
        isOn={card.install.enabled}
        label={i18nService.t(card.install.enabled ? 'disable' : 'enable') + ' ' + card.connector.name}
        onToggle={() => update(card.connector, !card.install?.enabled)}
      />
    );
  }

  function detail(card: TeamMcpCard) {
    const { connector: c, install, unavailable, reconnect } = card;
    const auth = c.auth === 'oauth' ? 'OAuth' : c.auth === 'apiKey' ? 'API Key' : i18nService.t('mcpTeamNone');
    const needsAuth = !unavailable && (!install || reconnect) && c.auth !== 'none';
    const footer = removing ? (
      <div className="flex w-full flex-wrap items-center justify-end gap-3 text-sm">
        <span className="mr-auto break-all">{i18nService.t('mcpTeamRemove').replace('{name}', c.name)}</span>
        <button type="button" onClick={() => setRemoving(false)}>{i18nService.t('cancel')}</button>
        <button type="button" className="text-red-500" onClick={() => { update(c, null); close(); }}>
          {i18nService.t('mcpUninstall')}
        </button>
      </div>
    ) : (
      <div className="w-full min-w-0 space-y-3">
        {!unavailable && <p className="text-xs text-secondary">{i18nService.t('mcpTeamLocal')}</p>}
        {needsAuth && c.auth === 'apiKey' && (
          <div className="space-y-1.5">
            <label className="block text-sm" htmlFor="team-mcp-key">
              API Key · {c.header === 'X-API-Key' ? c.header : 'Authorization · Bearer'}
            </label>
            <div className="flex items-center gap-3">
              <input id="team-mcp-key" readOnly autoComplete="off"
                className="min-w-0 flex-1 rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm"
                placeholder={i18nService.t('mcpTeamKey')} value={authorized ? '••••••••••••••••' : ''} />
              <button type="button" onClick={() => setAuthorized(!authorized)} className="text-sm text-primary">
                {i18nService.t(authorized ? 'clear' : 'mcpTeamFill')}
              </button>
            </div>
          </div>
        )}
        <div className="flex items-center justify-end gap-3">
          {install && (
            <button className="mr-auto text-sm text-red-500" type="button" onClick={() => setRemoving(true)}>
              {i18nService.t('mcpUninstall')}
            </button>
          )}
          {!unavailable && (install && !reconnect ? control(card) : (
            <button type="button" className={primary + ' disabled:opacity-50'}
              disabled={c.auth === 'apiKey' && !authorized} onClick={() => { update(c, true); close(); }}>
              {i18nService.t(c.auth === 'oauth' ? 'mcpTeamAuthorize' : reconnect ? 'mcpTeamReconnect' : 'add')}
            </button>
          ))}
        </div>
      </div>
    );
    return (
      <McpDetailModal title={c.name} subtitle={[i18nService.t('mcpTeamConnectors'), c.department].filter(Boolean).join(' · ')}
        description={unavailable || reconnect ? status(card) : c.description}
        stats={unavailable ? [] : [
          { label: i18nService.t('mcpTransportType'), value: c.transport.toUpperCase() },
          { label: i18nService.t('mcpAuthMode'), value: auth },
        ]}
        info={unavailable ? [] : [{ label: i18nService.t('mcpDetailUrl'), value: c.url, mono: true }]}
        footer={footer} onClose={close} />
    );
  }

  return (
    <>
      {cards.map(card => (
        <McpCard key={card.connector.id} title={card.connector.name} description={status(card)}
          onOpenDetail={() => open(card)} actions={control(card)}
          meta={<span className="truncate">{[i18nService.t('mcpTeamConnectors'), card.connector.department].filter(Boolean).join(' · ')}</span>} />
      ))}
      {current && detail(current)}
    </>
  );
}
