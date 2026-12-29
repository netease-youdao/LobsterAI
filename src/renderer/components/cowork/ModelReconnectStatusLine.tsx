import { ChevronRightIcon, ExclamationTriangleIcon, ServerStackIcon, SignalSlashIcon, WifiIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { ModelReconnectStatus } from '../../../common/coworkSystemMessages';
import { i18nService } from '../../services/i18n';
import type { CoworkMessageMetadata } from '../../types/cowork';

function retryReason(code: unknown): string {
  switch (code) {
    case 'EMPTY_RESPONSE': return i18nService.t('coworkDshEmptyResponse');
    case 'INVALID_TOOL_ARGUMENTS': return i18nService.t('coworkDshInvalidToolArguments');
    case 'TIMEOUT': return i18nService.t('coworkErrorModelResponseTimeout');
    case 'TRANSPORT': return i18nService.t('coworkErrorNetworkError');
    case 'RATE_LIMIT': return i18nService.t('coworkErrorRateLimit');
    case 'SERVER': return i18nService.t('coworkErrorModelServiceUnavailable');
    default: return typeof code === 'string' ? code : '';
  }
}

const retrySeconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

interface Props {
  label: string;
  status: unknown;
  gateway?: boolean;
  metadata?: CoworkMessageMetadata;
}

const ModelReconnectStatusLine: React.FC<Props> = ({ label, status, gateway, metadata }) => {
  const isRetrying = status === ModelReconnectStatus.Retrying;
  const isFailed = status === ModelReconnectStatus.Failed;
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);
  const deadline = isRetrying && !metadata?.retryStarted && typeof metadata?.retryAt === 'number'
    ? metadata.retryAt : undefined;
  useEffect(() => {
    if (deadline === undefined) return;
    setNow(Date.now());
    if (retrySeconds(deadline - Date.now()) === 1) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (retrySeconds(deadline - time) === 1) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const Icon = metadata?.errorCode === 'EMPTY_RESPONSE' ? ExclamationTriangleIcon
    : isFailed ? SignalSlashIcon : gateway && !metadata?.retryId ? ServerStackIcon : WifiIcon;
  const summary = (
    <>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className={isRetrying ? 'shimmer-text' : undefined}>{label}</span>
    </>
  );
  const delay = typeof metadata?.delayMs === 'number' ? metadata.delayMs : 0;
  const seconds = retrySeconds(deadline === undefined ? delay : Math.min(delay, deadline - now));
  return (
    <div
      className="max-w-full py-0.5 text-sm text-muted"
      data-model-reconnect-status={typeof status === 'string' ? status : undefined}
    >
      {metadata?.retryId ? (
        <>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
            className="flex max-w-full items-center gap-1.5 text-left hover:text-secondary">
            {summary}
            {!expanded && <span className="shrink-0 tabular-nums">· {seconds}s</span>}
            <ChevronRightIcon className={expanded ? 'h-3 w-3 rotate-90' : 'h-3 w-3'} aria-hidden="true" />
          </button>
          {isRetrying && <span className="sr-only" role="status" aria-atomic="true">{label} · {seconds}s</span>}
          {expanded && (
            <dl className="ml-5 mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-xs">
              <dt>{i18nService.t('coworkDshRetryDelay')}</dt>
              <dd>{delay} ms</dd>
              <dt>{i18nService.t('coworkDshRetryFailure')}</dt>
              <dd>{retryReason(metadata.errorCode)}
                {typeof metadata.httpCode === 'string' && <span> · HTTP {metadata.httpCode}</span>}
              </dd>
            </dl>
          )}
        </>
      ) : (
        <div className="flex items-center gap-1.5" role={isRetrying ? 'status' : undefined}>{summary}</div>
      )}
    </div>
  );
};

export default ModelReconnectStatusLine;
