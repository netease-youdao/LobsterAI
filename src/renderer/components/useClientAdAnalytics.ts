import { useCallback, useEffect, useRef } from 'react';

import type { ClientBannerPlacement } from '../../shared/clientBanner/constants';
import { LogReporterAction, reportYdAnalyzer } from '../services/logReporter';
import { type ClientBanner, isHtmlSidebarBanner } from './sidebarAdBannerState';
import { parseUtcDateTime } from './sidebarBannerSchedule';

export function useClientAdAnalytics(
  banner: ClientBanner | null,
  placement: ClientBannerPlacement,
  blocked: boolean,
) {
  const ref = useRef<HTMLDivElement>(null);
  const id = banner?.id;
  // Server sends UTC updatedAt on desktop and the same instant as revision on mobile.
  const revision = parseUtcDateTime(banner?.updatedAt) || 0;
  const html = banner !== null && isHtmlSidebarBanner(banner);

  const report = useCallback((operation: 'impression' | 'click') => {
    if (id === undefined) return;
    void reportYdAnalyzer({
      action: LogReporterAction.AdAction,
      operation,
      placement,
      ad_id: id,
      ad_revision: revision,
      creative_type: html ? 'html' : 'image',
      entry: 'creative',
    });
  }, [html, id, placement, revision]);

  useEffect(() => {
    const node = ref.current;
    if (!node || blocked) return;

    // All carousel slides stay mounted, including preloaded and hidden images.
    const image = html ? null : node.querySelector('img');
    let inView = false;
    let reported = false;
    const update = () => {
      const visible = inView && document.visibilityState === 'visible'
        && (html || (image?.complete && image.naturalWidth > 0));
      if (visible && !reported) report('impression');
      reported = Boolean(visible);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting && entry.intersectionRatio > 0;
      update();
    });
    observer.observe(node);
    image?.addEventListener('load', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer.disconnect();
      image?.removeEventListener('load', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [blocked, html, report]);

  return { ref, reportClick: () => report('click') };
}
