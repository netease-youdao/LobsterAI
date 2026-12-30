import { XMarkIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { ClientBannerPlacement } from '../../shared/clientBanner/constants';
import { i18nService } from '../services/i18n';
import { openClientBannerLink } from './clientBannerLink';
import SidebarAdBannerHtml from './SidebarAdBannerHtml';
import {
  type ClientBanner,
  hasClientBannerLink,
  isHtmlSidebarBanner,
} from './sidebarAdBannerState';
import { SidebarCarouselDirection } from './sidebarExperienceCarouselState';
import { useClientAdAnalytics } from './useClientAdAnalytics';

interface SidebarAdBannerProps {
  banner: ClientBanner;
  hidden?: boolean;
  exposureBlocked?: boolean;
  fillHeight?: boolean;
  closeLabel?: string;
  enterDirection?: SidebarCarouselDirection | null;
  onDismiss: () => void;
}

const SidebarAdBanner: React.FC<SidebarAdBannerProps> = ({
  banner,
  hidden = false,
  exposureBlocked = false,
  fillHeight = false,
  closeLabel,
  enterDirection = null,
  onDismiss,
}) => {
  const { ref, reportClick } = useClientAdAnalytics(
    banner, ClientBannerPlacement.DesktopSidebar, hidden || exposureBlocked,
  );
  const dismiss = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onDismiss();
  };

  const clickable = hasClientBannerLink(banner);
  const openBanner = async () => {
    if (!clickable || hidden) return;
    reportClick();
    await openClientBannerLink(banner);
  };

  const htmlBanner = isHtmlSidebarBanner(banner);
  const imageAspectRatio = banner.imageWidth && banner.imageHeight
    ? `${banner.imageWidth} / ${banner.imageHeight}`
    : '16 / 5';
  const resolvedCloseLabel = closeLabel ?? i18nService.t('close');
  const enterClass = !hidden && enterDirection === SidebarCarouselDirection.Next
    ? 'sidebar-carousel-enter-next'
    : !hidden && enterDirection === SidebarCarouselDirection.Previous
      ? 'sidebar-carousel-enter-prev'
      : '';
  const closeButtonToneClass = htmlBanner
    ? 'bg-foreground/[0.05] text-foreground/45 backdrop-blur-sm hover:bg-foreground/[0.11] hover:text-foreground'
    : 'bg-black/35 text-white/90 backdrop-blur-md hover:bg-black/55 hover:text-white';
  const closeButtonVisibilityClass = hidden
    ? 'pointer-events-none opacity-0'
    : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-hover/banner:pointer-events-auto group-hover/banner:opacity-100 group-has-[:focus-visible]/card:pointer-events-auto group-has-[:focus-visible]/card:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100';

  return (
    <div
      ref={ref}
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
        clickable
          ? 'cursor-pointer transition-[transform,filter] duration-150 ease-out hover:-translate-y-px hover:drop-shadow-[0_6px_12px_rgba(0,0,0,0.08)] motion-reduce:transition-none motion-reduce:hover:translate-y-0'
          : 'cursor-default'
      } ${
        fillHeight ? (htmlBanner ? 'h-full' : 'self-end') : ''
      } group/banner relative block w-full overflow-visible rounded-xl bg-transparent drop-shadow-[0_4px_6px_rgba(0,0,0,0.05)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40 dark:drop-shadow-none`}
      style={htmlBanner ? undefined : {
        aspectRatio: imageAspectRatio,
      }}
      aria-label={banner.activityDescription}
    >
      <div
        className={
          htmlBanner
            ? `${fillHeight ? 'h-full ' : ''}relative w-full overflow-hidden rounded-xl`
            : 'absolute inset-0 overflow-hidden rounded-xl'
        }
      >
        <div
          className={`${
            htmlBanner ? (fillHeight ? 'h-full w-full' : 'w-full') : 'relative h-full w-full'
          } ${enterClass}`.trim()}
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
              className="block h-full w-full select-none object-cover"
              aria-hidden="true"
            />
          )}
        </div>
      </div>
      <button
        type="button"
        tabIndex={hidden ? -1 : 0}
        aria-label={resolvedCloseLabel}
        title={resolvedCloseLabel}
        onClick={dismiss}
        onKeyDown={(event) => event.stopPropagation()}
        className={`${closeButtonVisibilityClass} ${closeButtonToneClass} absolute right-2 top-2 z-20 flex h-[22px] w-[22px] items-center justify-center rounded-full transition-[opacity,color,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lobster-primary)]/40`}
      >
        <XMarkIcon className="h-3 w-3 stroke-[2.2]" aria-hidden="true" />
      </button>
    </div>
  );
};

export default SidebarAdBanner;
