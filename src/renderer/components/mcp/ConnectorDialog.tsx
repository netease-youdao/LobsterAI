import { ChatBubbleLeftIcon, EllipsisHorizontalIcon, LightBulbIcon, LinkSlashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useState } from 'react';

import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import { McpIconTile } from './McpCard';

interface PanelProps {
  title: string;
  icon?: string;
  description: string;
  examples: string[];
  examplesDisabled?: boolean;
  onExample: (example: string) => void;
  onClose?: () => void;
  children: ReactNode;
}

interface Props extends Pick<PanelProps, 'title' | 'icon' | 'description' | 'examples'> {
  canDisconnect: boolean;
  disconnectHint?: string;
  busy: boolean;
  checking?: boolean;
  onRetryCheck?: () => void;
  onRestartInstall?: () => void;
  reauthorize?: boolean;
  connectLabel?: string;
  statusLabel?: string;
  onTry?: (example?: string) => void;
  error: string;
  onConnect: (example?: string) => void;
  onDisconnect: () => void;
  waitingLabel?: string;
  onManageRepositories?: () => void;
  onCancel: () => void;
  onClose: () => void;
}

export function ConnectorDialogModal({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Modal onClose={onClose} onEscape={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      className="relative mx-4 max-h-[85vh] w-full max-w-lg overflow-auto rounded-2xl border border-border bg-surface p-6 text-foreground shadow-xl">
      {children}
    </Modal>
  );
}

export function ConnectorDialogPanel(props: PanelProps) {
  const t = (key: string) => i18nService.t(key);
  return (
    <>
      {props.onClose && <button type="button" aria-label={t('close')} onClick={props.onClose}
        className="absolute right-4 top-4 rounded-lg p-1 text-muted hover:bg-surface-raised">
        <XMarkIcon className="h-5 w-5" />
      </button>}
      <div className="flex flex-col items-center gap-4 pt-4 text-center">
        <div className="flex items-center gap-2">
          <img src="logo.png" alt="LobsterAI" className="h-12 w-12 rounded-xl" />
          <EllipsisHorizontalIcon aria-hidden="true" className="h-9 w-9 text-border" />
          <McpIconTile icon={props.icon} className="h-12 w-12 rounded-xl" />
        </div>
        <h2 className="text-lg font-semibold">{t('mcpConnectTitle').replace('{name}', props.title)}</h2>
        <p className="text-sm leading-relaxed text-secondary">{props.description}</p>
        {props.children}
      </div>
      {props.examples.length > 0 && (
        <section className="mt-7">
          <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            <LightBulbIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-secondary" />
            {t('mcpDetailExamples')}
          </h3>
          <div className="space-y-2">
            {props.examples.map(example => (
              <button type="button" key={example} disabled={props.examplesDisabled} onClick={() => props.onExample(example)}
                className="flex w-full items-center justify-between gap-4 rounded-xl bg-surface-raised px-4 py-3 text-left text-sm text-secondary hover:text-foreground disabled:opacity-60">
                {example}<ChatBubbleLeftIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export default function ConnectorDialog(props: Props) {
  const [showInstallStart, setShowInstallStart] = useState(false);
  const restartInstall = showInstallStart ? props.onRestartInstall : undefined;
  const returnToInstall = props.onRestartInstall && !showInstallStart && (props.checking || props.onRetryCheck) ? (
    <button type="button" onClick={() => setShowInstallStart(true)} className="rounded-lg border border-border px-5 py-2 text-sm hover:bg-surface-raised">
      {i18nService.t('mcpReturnToInstall')}
    </button>
  ) : null;
  const t = (key: string) => i18nService.t(key);
  return (
    <ConnectorDialogModal onClose={props.onClose}>
      <ConnectorDialogPanel title={props.title} icon={props.icon} description={props.description}
        examples={props.examples} examplesDisabled={props.busy || props.checking || Boolean(props.onRetryCheck || restartInstall)} onExample={props.onTry ?? props.onConnect} onClose={props.onClose}>
        {props.busy ? (
          <>
            <p role="status" className="text-sm text-secondary">{props.waitingLabel ?? t('mcpWaitingForAuth')}</p>
            <button type="button" onClick={() => {
              if (props.onRestartInstall) setShowInstallStart(true);
              props.onCancel();
            }} className="rounded-lg border border-border px-5 py-2 text-sm hover:bg-surface-raised">
              {t(props.onRestartInstall ? 'mcpCancelInstall' : 'cancel')}
            </button>
          </>
        ) : restartInstall ? (
          <button type="button" onClick={restartInstall} className="rounded-lg bg-action px-5 py-2 text-sm text-action-foreground">
            {t('mcpRestartInstall')}
          </button>
        ) : props.checking ? (
          <>
            <p role="status" className="text-sm text-secondary">{t('mcpCheckingConnection')}</p>
            {returnToInstall}
          </>
        ) : (
          <>
            {props.reauthorize && <p role="status" className="text-sm text-secondary">{t('wecomAuthorizationExpired')}</p>}
            {props.onRetryCheck && <p role="status" className="text-sm text-secondary">{t('wecomCheckUnavailable')}</p>}
            {props.statusLabel && <p role="status" className="text-sm text-secondary">{props.statusLabel}</p>}
            <div className="flex flex-wrap justify-center gap-3">
              {props.onRetryCheck ? (
                <button type="button" onClick={props.onRetryCheck} className="rounded-lg bg-action px-5 py-2 text-sm text-action-foreground">
                  {t('mcpRetryConnectionCheck')}
                </button>
              ) : props.onTry ? (
                <button type="button" onClick={() => props.onTry?.()} className="inline-flex items-center gap-2 rounded-lg bg-action px-5 py-2 text-sm text-action-foreground hover:bg-action-hover">
                  <ChatBubbleLeftIcon aria-hidden="true" className="h-4 w-4" />{t('mcpTryConnector')}
                </button>
              ) : (!props.statusLabel || props.connectLabel) && (
                <button type="button" onClick={() => props.onConnect()} className="rounded-lg bg-action px-5 py-2 text-sm text-action-foreground">
                  {props.reauthorize ? t('wecomReauthorize') : props.connectLabel ?? t('mcpConnectAction')}
                </button>
              )}
              {returnToInstall}
              {props.canDisconnect && (
                <button type="button" title={props.disconnectHint} onClick={props.onDisconnect} className="inline-flex items-center gap-2 rounded-lg border border-border px-5 py-2 text-sm hover:bg-surface-raised">
                  <LinkSlashIcon aria-hidden="true" className="h-4 w-4" />{t('mcpDisconnectConnector')}
                </button>
              )}
            </div>
          </>
        )}
        {props.canDisconnect && !props.busy && props.onManageRepositories && (
          <button type="button" onClick={props.onManageRepositories} className="text-sm underline">
            {t('mcpManageGitHubRepositories')}
          </button>
        )}
        {props.error && <p role="alert" className="text-sm text-red-500">{props.error}</p>}
      </ConnectorDialogPanel>
    </ConnectorDialogModal>
  );
}
