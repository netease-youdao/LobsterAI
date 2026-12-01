import { LinkSlashIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { NeteaseMailFailure, NeteaseMailScope } from '../../../shared/neteaseMail/constants';
import type { NeteaseMailAvailability, NeteaseMailBridge } from '../../../shared/neteaseMail/types';
import { neteaseMailEntry } from '../../data/mcpRegistry';
import { i18nService } from '../../services/i18n';
import { getRegistryEntryExamples } from '../../services/mcpRegistryPresentation';
import { neteaseMailService } from '../../services/neteaseMail';
import { getNeteaseMailErrorKey } from '../../services/neteaseMailPresentation';
import { ConnectorDialogModal, ConnectorDialogPanel } from '../mcp/ConnectorDialog';

const DOMAINS = ['163.com', '126.com', 'yeah.net', 'vip.163.com', 'vip.126.com', '188.com'];

interface MailPanelProps {
  onClose?: () => void;
  onExample?: (example: string) => void;
  service?: NeteaseMailBridge;
}

export function NeteaseMailConnectionPanel({ onClose, onExample, service = neteaseMailService }: MailPanelProps) {
  const t = i18nService.t.bind(i18nService);
  const [availability, setAvailability] = useState<NeteaseMailAvailability>({ authorization: false, confirmation: false });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [disconnecting, setDisconnecting] = useState(false);
  const [allowDelete, setAllowDelete] = useState(false);
  const busyRef = useRef(false);
  const pendingExample = useRef<string>();
  const [errorKey, setErrorKey] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void service.getAvailability().then(value => {
      if (active) {
        setAvailability(value);
        setAllowDelete(value.scopes?.includes(NeteaseMailScope.Delete) ?? false);
      }
    })
      .catch(() => { if (active) setErrorKey('neteaseMailUnavailable'); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      pendingExample.current = undefined;
      if (busyRef.current) void service.cancelAuthorization?.();
    };
  }, [service]);

  const connect = async (example?: string) => {
    if (!availability.authorization || busyRef.current) return;
    pendingExample.current = example;
    busyRef.current = true;
    setBusy(true);
    setErrorKey(null);
    try {
      const result = await service.authorize({ allowDelete });
      if (!result.success) setErrorKey(result.code === NeteaseMailFailure.NotReady ? 'neteaseMailConnectionPending' : getNeteaseMailErrorKey(result.code));
      else {
        const value = await service.getAvailability();
        setAvailability(value);
        setAllowDelete(value.scopes?.includes(NeteaseMailScope.Delete) ?? false);
        if (value.connected && pendingExample.current) onExample?.(pendingExample.current);
      }
    } catch {
      setErrorKey('neteaseMailUnavailable');
    } finally {
      pendingExample.current = undefined;
      busyRef.current = false;
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (busyRef.current || !service.disconnect) return;
    busyRef.current = true;
    setBusy(true);
    setDisconnecting(true);
    setErrorKey(null);
    try {
      const result = await service.disconnect();
      if (!result.success) setErrorKey(getNeteaseMailErrorKey(result.code));
      const value = await service.getAvailability();
      setAvailability(value);
      setAllowDelete(value.scopes?.includes(NeteaseMailScope.Delete) ?? false);
    } catch { setErrorKey('neteaseMailUnavailable'); }
    finally { busyRef.current = false; setBusy(false); setDisconnecting(false); }
  };

  const examples = onExample ? getRegistryEntryExamples(neteaseMailEntry, i18nService.getLanguage()) : [];

  return (
    <ConnectorDialogPanel
      title={t('neteaseMailName')}
      icon={neteaseMailEntry.icon}
      description={t('neteaseMailDescription')}
      examples={examples}
      examplesDisabled={busy || loading || (!availability.connected && !availability.authorization)}
      onExample={example => {
        if (busyRef.current) return;
        if (availability.connected) onExample?.(example);
        else void connect(example);
      }}
      onClose={onClose}
    >
      <label className="inline-flex max-w-full cursor-pointer items-start gap-2 text-left text-xs leading-5 text-secondary">
        <input type="checkbox" className="mt-1 shrink-0" checked={allowDelete} disabled={busy || loading || !availability.authorization}
          onChange={event => setAllowDelete(event.target.checked)} />
        <span>{t('neteaseMailRequestDelete')}</span>
      </label>
      {errorKey && <p role="alert" className="text-sm text-red-500">{t(errorKey)}</p>}
      {loading ? <p role="status" className="text-sm text-secondary">{t('neteaseMailChecking')}</p>
        : availability.connected ? (
          <div role="status" className="text-sm text-secondary">
            <p>{t(availability.scopes?.includes(NeteaseMailScope.Send) ? 'neteaseMailWriteConnected' : 'neteaseMailReadConnected')}</p>
            {availability.scopes?.includes(NeteaseMailScope.Delete) && <p className="text-xs">{t('neteaseMailDeleteGranted')}</p>}
          </div>
        ) : availability.account ? <p role="status" className="text-sm text-secondary">{t('neteaseMailConnected').replace('{account}', availability.account)}</p>
          : !availability.authorization && <p role="status" className="text-sm text-secondary">{t('neteaseMailConnectionPending')}</p>}
      <div className="flex flex-wrap justify-center gap-3">
        {busy ? (
          !disconnecting && service.cancelAuthorization ? (
            <button type="button" className="rounded-lg bg-surface-raised px-4 py-2 text-sm" onClick={() => {
              pendingExample.current = undefined;
              void service.cancelAuthorization?.();
            }}>
              {t('neteaseMailWaitingAuthorization')} · {t('cancel')}
            </button>
          ) : <p role="status" className="text-sm text-secondary">{t(disconnecting ? 'neteaseMailDisconnecting' : 'neteaseMailWaitingAuthorization')}</p>
        ) : (
          <>
            <button type="button" onClick={() => void connect()} disabled={loading || !availability.authorization}
              className="rounded-lg bg-action px-5 py-2 text-sm text-action-foreground hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-45">
              {t(availability.connected ? 'neteaseMailReconnect' : 'mcpConnectAction')}
            </button>
            {availability.connected && service.disconnect && (
              <button type="button" onClick={() => void disconnect()}
                className="inline-flex items-center gap-2 rounded-lg border border-border px-5 py-2 text-sm hover:bg-surface-raised">
                <LinkSlashIcon aria-hidden="true" className="h-4 w-4" />{t('neteaseMailDisconnect')}
              </button>
            )}
          </>
        )}
      </div>
      <details className="w-full text-left text-xs leading-5 text-secondary">
        <summary className="cursor-pointer">{t('neteaseMailAuthorizationDetails')}</summary>
        <div className="mt-2 space-y-1 rounded-xl bg-surface-raised px-4 py-3">
          <p>{t('neteaseMailConnectionHelp')}</p>
          <p>{t('neteaseMailSupportedDomains')} · {DOMAINS.join(', ')}</p>
          <p>{t('neteaseMailAttachmentLimit')}</p>
          <p>{t('neteaseMailQuota')}</p>
        </div>
      </details>
    </ConnectorDialogPanel>
  );
}

export default function NeteaseMailConnectionDialog(props: MailPanelProps & { onClose: () => void }) {
  return (
    <ConnectorDialogModal onClose={props.onClose}>
      <NeteaseMailConnectionPanel {...props} />
    </ConnectorDialogModal>
  );
}
