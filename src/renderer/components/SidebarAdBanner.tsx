import { XMarkIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { i18nService } from '../services/i18n';
import { openClientBannerLink } from './clientBannerLink';
import SidebarAdBannerHtml from './SidebarAdBannerHtml';
import {
  type ClientBanner,
  hasClientBannerLink,
  isHtmlSidebarBanner,
} from './sidebarAdBannerState';

interface SidebarAdBannerProps {
  banner: ClientBanner;
  hidden?: boolean;
  fillHeight?: boolean;
  onDismiss: () => void;
}

const SidebarAdBanner: React.FC<SidebarAdBannerProps> = ({
  banner,
  hidden = false,
  fillHeight = false,
  onDismiss,
}) => {
  const dismiss = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onDismiss();
  };

  const clickable = hasClientBannerLink(banner);
  const openBanner = async () => {
    if (!clickable) return;
    await openClientBannerLink(banner);
  };

  const htmlBanner = isHtmlSidebarBanner(banner);
  const imageAspectRatio = banner.imageWidth && banner.imageHeight
    ? `${banner.imageWidth} / ${banner.imageHeight}`
    : '16 / 5';

  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable && !hidden ? 0 : undefined}
      onClick={clickable ? () => void openBanner() : undefined}
      onKeyDown={clickable ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          void openBanner();
        }
      } : undefined}
      className={`${hidden ? 'pointer-events-none' : 'pointer-events-auto'} ${
        clickable ? 'cursor-pointer transition-opacity hover:opacity-95' : 'cursor-default'
      } ${
        fillHeight ? (htmlBanner ? 'h-full' : 'self-end') : ''
      } group/banner relative block w-full overflow-visible rounded-lg bg-transparent drop-shadow-[0_4px_4px_rgba(227,227,228,0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40 dark:drop-shadow-none`}
      style={htmlBanner ? undefined : {
        aspectRatio: imageAspectRatio,
      }}
      aria-label={banner.activityDescription}
    >
      {htmlBanner ? (
        <SidebarAdBannerHtml
          html={banner.htmlContent ?? ''}
          clickable={clickable}
          fillHeight={fillHeight}
        />
      ) : (
        <img
          src={banner.imageUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full select-none rounded-lg object-cover"
          aria-hidden="true"
        />
      )}
      <button
        type="button"
        tabIndex={hidden ? -1 : 0}
        aria-label={i18nService.t('close')}
        onClick={dismiss}
        onKeyDown={(event) => event.stopPropagation()}
        className={`${
          hidden
            ? 'pointer-events-none opacity-0'
            : 'pointer-events-none opacity-0 group-hover/banner:pointer-events-auto group-hover/banner:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100'
        } absolute right-1.5 top-1.5 z-20 flex h-5 w-5 items-center justify-center rounded-full bg-white/90 text-neutral-500 shadow-sm ring-1 ring-black/10 backdrop-blur-sm transition-all duration-150 hover:bg-white hover:text-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40 dark:bg-neutral-800/90 dark:text-neutral-300 dark:ring-white/15 dark:hover:bg-neutral-700 dark:hover:text-white`}
      >
        <XMarkIcon className="h-3 w-3 stroke-[2.2]" />
      </button>
    </div>
  );
};

export default SidebarAdBanner;
