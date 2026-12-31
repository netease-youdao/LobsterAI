import { PlusIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { sameConnection, type TeamConnector, type TeamMcpResult } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { TeamMcpCard } from '../../features/enterpriseAccount/teamMcp';
import { i18nService } from '../../services/i18n';
import CardToggle from '../common/CardToggle';
import PendingActionLabel from '../common/PendingActionLabel';
import McpCard from './McpCard';
import McpDetailModal from './McpDetailModal';

interface Props {
  cards: TeamMcpCard[];
  update: (connector: TeamConnector, enabled: boolean | null, apiKey?: string, signal?: AbortSignal) => Promise<TeamMcpResult>;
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
  const [apiKey, setApiKey] = useState('');
  const authorization = useRef<AbortController | null>(null);
  useEffect(() => () => authorization.current?.abort(), []);
  const [busyId, setBusyId] = useState<string>();
  const busy = busyId !== undefined;
  const [error, setError] = useState('');
  const current = target && cards.find(c => sameConnection(c.connector, target.connector)
    && c.unavailable === target.unavailable && c.reconnect === target.reconnect);
  useEffect(() => {
    if (target && !current) {
      setTarget(undefined);
      setApiKey('');
    }
  }, [current, target]);
  const close = () => {
    authorization.current?.abort();
    setTarget(undefined);
    setApiKey('');
    setError('');
  };
  const open = (card: TeamMcpCard) => {
    setRemoving(false);
    setApiKey('');
    setError('');
    setTarget(card);
  };

  async function change(card: TeamMcpCard, enabled: boolean | null) {
    if (busy) return;
    const connector = enabled === null && card.install ? card.install.connector : card.connector;
    setBusyId(connector.id);
    setError('');
    const attempt = enabled ? new AbortController() : null;
    authorization.current = attempt;
    const key = enabled && connector.auth === 'apiKey' ? apiKey : undefined;
    setApiKey('');
    let result: TeamMcpResult;
    try {
      result = await update(connector, enabled, key, attempt?.signal);
    } catch {
      result = { success: false, reason: 'sync' };
    } finally {
      authorization.current = null;
      setBusyId(undefined);
    }
    if (attempt?.signal.aborted) return;
    if (result.success) {
      close();
      return;
    }
    setTarget(card);
    setRemoving(false);
    const messages = {
      auth: 'mcpTeamAuthError', sync: 'mcpTeamSyncError', connection: 'mcpTeamError',
      changed: 'mcpTeamChanged', busy: 'mcpConnectionInProgress',
    } as const;
    setError(i18nService.t(messages[result.reason ?? 'sync']));
  }

  function control(card: TeamMcpCard) {
    if (card.unavailable || card.reconnect) return null;
    if (!card.install) return <PlusIcon className="h-6 w-6 rounded-md bg-surface-raised p-1" aria-hidden="true" />;
    return (
      <CardToggle
        isOn={card.install.enabled}
        label={i18nService.t(card.install.enabled ? 'disable' : 'enable') + ' ' + card.connector.name}
        disabled={busyId === card.connector.id}
        locked={busy}
        onToggle={() => {
          if (!card.install?.enabled && card.connector.auth !== 'none') open(card);
          else void change(card, !card.install?.enabled);
        }}
      />
    );
  }

  function detail(card: TeamMcpCard) {
    const { connector: c, install, unavailable, reconnect } = card;
    const auth = c.auth === 'oauth' ? 'OAuth' : c.auth === 'apiKey' ? 'API Key' : i18nService.t('mcpTeamNone');
    const needsAuth = !unavailable && (!install?.enabled || reconnect) && c.auth !== 'none';
    const footer = removing ? (
      <div className="flex w-full flex-wrap items-center justify-end gap-3 text-sm">
        <span className="mr-auto min-w-0 break-all">{i18nService.t('mcpTeamRemove').replace('{name}', c.name)}</span>
        <button type="button" disabled={busy} onClick={() => setRemoving(false)}>{i18nService.t('cancel')}</button>
        <button type="button" className="text-red-500" disabled={busy} onClick={() => void change(card, null)}>
          {i18nService.t('mcpUninstall')}
        </button>
      </div>
    ) : (
      <div className="w-full min-w-0 space-y-3 break-words">
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        {needsAuth && c.auth === 'apiKey' && (
          <div className="space-y-1.5">
            <label className="block text-sm" htmlFor="team-mcp-key">
              API Key · {c.header === 'X-API-Key' ? c.header : 'Authorization · Bearer'}
            </label>
            <div className="flex items-center gap-3">
              <input id="team-mcp-key" type="password" autoComplete="off" spellCheck={false} maxLength={8192} disabled={busy}
                className="min-w-0 flex-1 rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm"
                placeholder={i18nService.t('mcpTeamKey')} value={apiKey} onChange={e => setApiKey(e.target.value)} />
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {install && (
            <button className="mr-auto text-sm text-red-500" type="button" disabled={busy} onClick={() => setRemoving(true)}>
              {i18nService.t('mcpUninstall')}
            </button>
          )}
          {!unavailable && (install && !reconnect && !needsAuth ? control(card) : (
            <button type="button" className={primary + ' disabled:opacity-50'}
              disabled={busy || (c.auth === 'apiKey' && !apiKey.trim())} onClick={() => void change(card, true)}>
              <PendingActionLabel pending={busy} progress={i18nService.t('mcpCheckingConnection')}
                label={i18nService.t(c.auth === 'oauth' ? 'mcpOAuthSignIn'
                  : reconnect ? 'mcpTeamReconnect' : install ? 'enable' : 'add')} />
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
          ...(install && !reconnect ? [{ label: i18nService.t('mcpTools'), value: String(install.toolCount) }] : []),
        ]}
        info={unavailable ? [] : [{ label: i18nService.t('mcpDetailUrl'), value: c.url, mono: true }]}
        footer={footer} onClose={close} />
    );
  }

  return (
    <>
      {cards.map(card => (
        <McpCard key={card.connector.id} title={card.connector.name} description={status(card)}
          onOpenDetail={() => { if (!busy) open(card); }} actions={control(card)}
          meta={<span className="truncate">{[i18nService.t('mcpTeamConnectors'), card.connector.department].filter(Boolean).join(' · ')}</span>} />
      ))}
      {current && detail(current)}
    </>
  );
}
