import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { ClientBannerPlacement } from '../../shared/clientBanner/constants';
import { i18nService } from '../services/i18n';
import { localStore } from '../services/store';
import { openClientBannerLink } from './clientBannerLink';
import Modal from './common/Modal';
import {
  LAUNCH_AD_MAX_DELAY_MS,
  LAUNCH_AD_PENDING_GUARD_MS,
  LAUNCH_AD_STATE_KEY,
  type LaunchAdState,
  markLaunchAdDismissed,
  markLaunchAdShown,
  normalizeLaunchAdState,
  pickLaunchAd,
  resolveLaunchAdBlockingState,
  resolveLaunchAdWidth,
} from './launchAdFrequency';
import SidebarAdBannerHtml from './SidebarAdBannerHtml';
import {
  type ClientBanner,
  hasClientBannerLink,
  isHtmlSidebarBanner,
} from './sidebarAdBannerState';
import { logSidebarExperienceDiagnostic } from './sidebarExperienceDiagnostics';
import { useClientAdAnalytics } from './useClientAdAnalytics';
import { useClientBanners } from './useSidebarAdBanners';

const DIALOG_SELECTOR = '[data-app-modal], [role="dialog"], [aria-modal="true"]';
const otherDialogOpen = (): boolean => Array.from(document.querySelectorAll(DIALOG_SELECTOR))
  .some(node => node.getClientRects().length > 0);

// Matches the overlay's `duration-200`: the ad fades out instead of vanishing, so whatever
// answers the click underneath (e.g. the startup screen's destination row) is seen taking over.
const CLOSE_FADE_MS = 200;

/** One pop-up decision per app session, even if the component remounts. */
let launchAdDecided = false;

interface LaunchAdModalProps {
  /** True once first-run onboarding and privacy consent are done and no other overlay is up. */
  enabled: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * True while the launch ad is open or still completing its initial startup
   * eligibility check (bounded by LAUNCH_AD_PENDING_GUARD_MS), so secondary
   * startup pop-ups do not race ahead of it.
   */
  onBlockingChange?: (blocking: boolean) => void;
}

/**
 * Launch ad shown right after the main window renders. It sits at z-[220]
 * above the main UI and never waits for the engine gateway, which boots in
 * the background.
 */
const LaunchAdModal: React.FC<LaunchAdModalProps> = ({ enabled, onOpenChange, onBlockingChange }) => {
  const { banners, loading } = useClientBanners(ClientBannerPlacement.DesktopLaunchModal);
  const [banner, setBanner] = useState<ClientBanner | null>(null);
  const [closing, setClosing] = useState(false);
  const { ref, reportClick } = useClientAdAnalytics(banner, ClientBannerPlacement.DesktopLaunchModal, closing);
  const [decided, setDecided] = useState(launchAdDecided);
  const [pendingTimedOut, setPendingTimedOut] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const stateRef = useRef<LaunchAdState | null>(null);
  const mountedAtRef = useRef(Date.now());

  useEffect(() => {
    if (!enabled || decided || pendingTimedOut) return;
    const timer = window.setTimeout(() => {
      setPendingTimedOut(true);
    }, LAUNCH_AD_PENDING_GUARD_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [decided, enabled, pendingTimedOut]);

  useEffect(() => {
    if (launchAdDecided || !enabled || loading) return;
    launchAdDecided = true;
    if (banners.length === 0 || Date.now() - mountedAtRef.current > LAUNCH_AD_MAX_DELAY_MS) {
      setDecided(true);
      return;
    }
    void (async () => {
      try {
        const state = normalizeLaunchAdState(await localStore.getItem<unknown>(LAUNCH_AD_STATE_KEY));
        const picked = pickLaunchAd(banners, state);
        // Another dialog grabbed the screen while we were reading state; skip this launch.
        if (!picked || otherDialogOpen()) {
          setDecided(true);
          return;
        }
        const shownState = markLaunchAdShown(state, picked);
        stateRef.current = shownState;
        setBanner(picked);
        setDecided(true);
        try {
          await localStore.setItem(LAUNCH_AD_STATE_KEY, shownState);
        } catch (error) {
          logSidebarExperienceDiagnostic('warn', 'failed to persist launch ad state', error);
        }
      } catch (error) {
        logSidebarExperienceDiagnostic('warn', 'failed to evaluate launch ad eligibility', error);
        setDecided(true);
      }
    })();
  }, [banners, enabled, loading]);

  const isBlocking = resolveLaunchAdBlockingState({
    enabled,
    decided,
    bannerOpen: banner !== null,
    pendingTimedOut,
  });

  useEffect(() => {
    onOpenChange?.(banner !== null);
  }, [banner, onOpenChange]);

  useEffect(() => {
    onBlockingChange?.(isBlocking);
  }, [isBlocking, onBlockingChange]);

  useEffect(() => () => {
    onBlockingChange?.(false);
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, [onBlockingChange]);

  const close = useCallback(() => {
    if (!banner || closing) return;
    const nextState = markLaunchAdDismissed(stateRef.current ?? { versions: {} }, banner);
    stateRef.current = nextState;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => setBanner(null), CLOSE_FADE_MS);
    void localStore.setItem(LAUNCH_AD_STATE_KEY, nextState).catch(error => {
      logSidebarExperienceDiagnostic('warn', 'failed to persist launch ad dismissal', error);
    });
  }, [banner, closing]);

  const openLink = useCallback(() => {
    if (!banner || closing || !hasClientBannerLink(banner)) return;
    reportClick();
    void openClientBannerLink(banner);
    close();
  }, [banner, close, closing, reportClick]);

  if (!banner) return null;

  const clickable = hasClientBannerLink(banner);
  const htmlBanner = isHtmlSidebarBanner(banner);
  const aspectRatio = banner.imageWidth && banner.imageHeight
    ? `${banner.imageWidth} / ${banner.imageHeight}`
    : '4 / 5';

  return (
    <Modal
      onClose={close}
      onEscape={close}
      overlayClassName={`fixed inset-0 z-[220] flex items-center justify-center bg-black/45 p-4 transition-opacity duration-200 motion-reduce:transition-none ${
        closing ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
      className="relative max-w-[90vw]"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={banner.activityDescription}
        data-launch-ad
        className="max-w-full"
        style={{ width: resolveLaunchAdWidth(banner) }}
      >
        <div
          ref={ref}
          role={clickable ? 'button' : undefined}
          tabIndex={clickable ? 0 : undefined}
          onClick={clickable ? openLink : undefined}
          onKeyDown={clickable ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openLink();
            }
          } : undefined}
          className={`relative block w-full overflow-hidden rounded-2xl shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
            clickable ? 'cursor-pointer' : 'cursor-default'
          }`}
          style={htmlBanner ? undefined : { aspectRatio }}
        >
          {htmlBanner ? (
            <SidebarAdBannerHtml html={banner.htmlContent ?? ''} clickable={clickable} />
          ) : (
            <img
              src={banner.imageUrl}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
        </div>
        <button
          type="button"
          aria-label={i18nService.t('close')}
          onClick={close}
          className="absolute -right-3 -top-3 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-neutral-700 shadow-md transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
    </Modal>
  );
};

export default LaunchAdModal;
