import { ArrowPathIcon, ChatBubbleLeftIcon } from '@heroicons/react/24/outline';
import React, { useState } from 'react';

import { i18nService } from '../../services/i18n';
import { MANAGEMENT_BODY_TEXT, MANAGEMENT_META_TEXT, MANAGEMENT_TITLE_TEXT } from '../common/managementTypography';
import ConnectorIcon from '../icons/ConnectorIcon';
import Tooltip, { TOOLTIP_DARK_BUBBLE_CLASS_NAME, TooltipPosition } from '../ui/Tooltip';

interface McpIconTileProps {
  /** Icon URL from marketplace data. Falls back to the default connector glyph. */
  icon?: string;
  className?: string;
  iconClassName?: string;
}

const brandIconStyles = new Map([
  ['connector-icons/connector-github.png', 'bg-[#242a2f] object-contain p-[5px]'],
  ['connector-icons/netease-mail.png', 'object-contain'],
  ['connector-icons/notion-oauth.png', 'border border-black/5 bg-white object-contain p-[7px]'],
  ['connector-icons/parallel-search.png', 'border border-black/5 bg-white object-contain p-[7px]'],
]);

/**
 * Icon shown for an MCP entry: the marketplace image when there is one, and
 * otherwise the connector glyph on a muted tile, so the name stays the thing
 * you read first.
 */
export const McpIconTile: React.FC<McpIconTileProps> = ({
  icon,
  className = 'h-12 w-12 rounded-2xl',
  iconClassName = 'h-5 w-5',
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const normalizedIcon = icon?.trim();

  if (normalizedIcon && !imageFailed) {
    const imageStyle = brandIconStyles.get(normalizedIcon) ?? 'bg-surface-raised object-cover';
    return (
      <img
        alt=""
        className={`${className} shrink-0 ${imageStyle}`}
        draggable={false}
        src={normalizedIcon}
        onError={() => setImageFailed(true)}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={`${className} inline-flex shrink-0 items-center justify-center bg-primary-muted text-primary`}
    >
      <ConnectorIcon className={iconClassName} />
    </span>
  );
};

interface McpCardProps {
  title: string;
  description: string;
  icon?: string;
  /** Capsule / overflow menu rendered next to the title. */
  actions?: React.ReactNode;
  /** Badge row pinned to the bottom of the card. */
  meta?: React.ReactNode;
  /** Opens the detail dialog; the card becomes a button when provided. */
  onOpenDetail?: () => void;
  onTry?: () => void;
  checking?: boolean;
  onReauthorize?: () => void;
  onRetryCheck?: () => void;
}

/**
 * Compact connector tile. Installed connectors can also show runtime actions.
 */
const McpCard: React.FC<McpCardProps> = ({
  title,
  description,
  icon,
  actions,
  meta,
  onOpenDetail,
  onTry,
  checking,
  onReauthorize,
  onRetryCheck,
}) => (
  <div
    role={onOpenDetail && !onTry ? 'button' : undefined}
    tabIndex={onOpenDetail && !onTry ? 0 : undefined}
    onClick={onTry ? undefined : onOpenDetail}
    onKeyDown={onOpenDetail && !onTry ? ((event) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpenDetail();
      }
    }) : undefined}
    className={`group relative flex h-[92px] min-w-0 flex-col justify-center rounded-2xl border border-border bg-surface px-5 transition-colors hover:bg-surface-raised/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
      onOpenDetail ? 'cursor-pointer' : ''
    }`}
  >
    {onTry && onOpenDetail && (
      <button type="button" aria-label={title} onClick={onOpenDetail} className="absolute inset-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" />
    )}
    <div className="flex items-center gap-3">
      <McpIconTile icon={icon} />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 items-center gap-2">
          <div className={`min-w-0 flex-1 truncate ${MANAGEMENT_TITLE_TEXT} font-semibold leading-6 text-foreground`}>{title}</div>
          {(onTry || checking || onReauthorize || onRetryCheck || actions) && (
            <div className="relative flex shrink-0 items-center gap-1">
              {onReauthorize && (
                <button type="button" className="text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
                  onClick={event => { event.stopPropagation(); onReauthorize(); }}>
                  {i18nService.t('wecomReauthorize')}
                </button>
              )}
              {onRetryCheck && (
                <button type="button" className="text-xs font-medium text-primary hover:underline"
                  title={i18nService.t('wecomCheckUnavailable')}
                  onClick={event => { event.stopPropagation(); onRetryCheck(); }}>
                  {i18nService.t('mcpRetryConnectionCheck')}
                </button>
              )}
              {checking && !onTry && (
                <span role="status" className="flex h-6 w-6 items-center justify-center text-secondary" title={i18nService.t('mcpCheckingConnection')}>
                  <ArrowPathIcon aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
                  <span className="sr-only">{i18nService.t('mcpCheckingConnection')}</span>
                </span>
              )}
              {onTry && (
                <>
                  <Tooltip content={i18nService.t('mcpConnected')} position={TooltipPosition.Top} bubbleClassName={TOOLTIP_DARK_BUBBLE_CLASS_NAME}>
                    <span role="img" aria-label={i18nService.t('mcpConnected')} className="flex h-6 w-5 items-center justify-center">
                      <span className="h-2 w-2 rounded-full bg-green-500" />
                    </span>
                  </Tooltip>
                  <Tooltip content={i18nService.t('mcpTryConnector')} position={TooltipPosition.Top} bubbleClassName={TOOLTIP_DARK_BUBBLE_CLASS_NAME}>
                    <button type="button" aria-label={i18nService.t('mcpTryConnector')} onClick={event => { event.stopPropagation(); onTry(); }}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-foreground hover:bg-border focus-visible:ring-2 focus-visible:ring-primary">
                      <ChatBubbleLeftIcon className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </>
              )}
              {actions}
            </div>
          )}
        </div>
        <p title={description} className={`mt-1 truncate ${MANAGEMENT_BODY_TEXT} leading-[22px] text-secondary`}>{description}</p>
      </div>
    </div>

    {meta && (
      <div className={`relative mt-1 flex min-w-0 items-center gap-1.5 empty:hidden ${MANAGEMENT_META_TEXT} text-muted`}>
        {meta}
      </div>
    )}
  </div>
);

export default McpCard;
