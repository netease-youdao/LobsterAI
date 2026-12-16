import React, { Component, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import type { TemplateRevision } from '../../../shared/pptCreation/library';
import type { RootState } from '../../store';
import PptTemplateCoverArt from './PptTemplateCoverArt';
import {
  buildTemplateCoverKey,
  buildTemplateCoverSessionKey,
  enqueueTemplateCoverTask,
  getCachedTemplateCover,
  hasPendingTemplateCover,
  setCachedTemplateCover,
  subscribeTemplateCover,
  type TemplateCoverEntry,
  TemplateCoverStatus,
} from './templateCoverCache';
import { TemplateCoverSize, TemplateThumbState } from './templateCoverModel';

const LazyTemplateSlideCover = lazy(() => import('./TemplateSlideCover'));

let slideCoverModulePromise: Promise<typeof import('./TemplateSlideCover')> | null = null;

function loadSlideCoverModule(): Promise<typeof import('./TemplateSlideCover')> {
  if (!slideCoverModulePromise) {
    slideCoverModulePromise = import('./TemplateSlideCover').catch(error => {
      slideCoverModulePromise = null;
      throw error;
    });
  }
  return slideCoverModulePromise;
}

/** Warm the lazy slide-cover chunk and CSS without issuing any template IPC read. */
export function preloadTemplateSlideCover(): void {
  if (typeof window === 'undefined') return;
  void loadSlideCoverModule().catch(() => {});
}

/** Decode and cache a freshly uploaded PPTX directly from memory to avoid a redundant read. */
export function primeTemplateCoverFromBase64(
  sessionKey: string,
  revision: Pick<TemplateRevision, 'scope' | 'id' | 'digest'>,
  base64Data: string,
): void {
  if (!sessionKey || !base64Data || typeof window === 'undefined') return;
  const cacheKey = buildTemplateCoverKey(sessionKey, revision.scope, revision.id, revision.digest);
  if (getCachedTemplateCover(sessionKey, cacheKey)) return;
  const task = enqueueTemplateCoverTask<TemplateCoverEntry | null>(sessionKey, cacheKey, async () => {
    const existing = getCachedTemplateCover(sessionKey, cacheKey);
    if (existing) return existing;
    const mod = await loadSlideCoverModule();
    try {
      const parsed = mod.extractFirstSlideCover(base64Data);
      setCachedTemplateCover(sessionKey, cacheKey, parsed);
      return parsed;
    } catch {
      const empty: TemplateCoverEntry = { status: TemplateCoverStatus.Empty, bytes: 0 };
      setCachedTemplateCover(sessionKey, cacheKey, empty);
      return empty;
    }
  });
  void task.promise;
}

interface CoverErrorBoundaryProps {
  onError: () => void;
  children: React.ReactNode;
}

interface CoverErrorBoundaryState {
  failed: boolean;
}

class CoverErrorBoundary extends Component<CoverErrorBoundaryProps, CoverErrorBoundaryState> {
  state: CoverErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): CoverErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

export interface PptLibraryTemplateThumbProps {
  revision: TemplateRevision;
  project: string;
  size?: TemplateCoverSize;
  /** When true, only renders an already-cached slide cover without firing a new IPC read. */
  cacheOnly?: boolean;
  className?: string;
}

interface ReportedStatus {
  key: string;
  state: TemplateThumbState;
  instant: boolean;
}

/**
 * Displays a quiet neutral loading surface (with a delayed shimmer) while reading a PPTX's real
 * first slide, avoiding a jarring flash from an illustrated placeholder to the actual cover.
 * Falls back to `PptTemplateCoverArt` only when the deck has no visible cover, fails to load,
 * or appears in an idle `cacheOnly` slot without a cached or in-flight read.
 */
const PptLibraryTemplateThumb: React.FC<PptLibraryTemplateThumbProps> = ({
  revision,
  project,
  size = TemplateCoverSize.Card,
  cacheOnly = false,
  className = '',
}) => {
  const owner = useSelector((state: RootState) => state.auth.ownerAccountKey);
  const generation = useSelector((state: RootState) => state.auth.accountGeneration);
  const enterpriseId = useSelector((state: RootState) => state.auth.quota?.enterpriseId);

  const sessionKey = buildTemplateCoverSessionKey(owner, generation, enterpriseId);
  const cacheKey = sessionKey
    ? buildTemplateCoverKey(sessionKey, revision.scope, revision.id, revision.digest)
    : '';

  const [, setCacheTick] = useState(0);
  const cached = sessionKey ? getCachedTemplateCover(sessionKey, cacheKey) : undefined;
  const pending = Boolean(cacheOnly && sessionKey && !cached && hasPendingTemplateCover(sessionKey, cacheKey));
  const [reported, setReported] = useState<ReportedStatus | null>(null);
  const initialCacheRef = useRef<{ key: string; ready: boolean }>({
    key: cacheKey,
    ready: cached?.status === TemplateCoverStatus.Ready,
  });
  if (initialCacheRef.current.key !== cacheKey) {
    initialCacheRef.current = {
      key: cacheKey,
      ready: cached?.status === TemplateCoverStatus.Ready,
    };
  }

  useEffect(() => {
    if (!cacheOnly || !cacheKey || cached) return undefined;
    return subscribeTemplateCover(cacheKey, () => setCacheTick(tick => tick + 1));
  }, [cacheOnly, cacheKey, cached]);

  const handleStatusChange = useCallback((state: TemplateThumbState, instant: boolean) => {
    setReported(prev => (
      prev && prev.key === cacheKey && prev.state === state && prev.instant === instant
        ? prev
        : { key: cacheKey, state, instant }
    ));
  }, [cacheKey]);

  const handleChunkError = useCallback(() => {
    handleStatusChange(TemplateThumbState.Fallback, false);
  }, [handleStatusChange]);

  const hasBridge = typeof window !== 'undefined' && Boolean(window.electron?.pptCreation?.library);
  const canLoadLive = Boolean(owner && sessionKey && typeof window !== 'undefined' && hasBridge);
  const shouldMountSlide = Boolean(
    owner
    && sessionKey
    && typeof window !== 'undefined'
    && (cached?.status === TemplateCoverStatus.Ready || (!cacheOnly && !cached && hasBridge)),
  );

  let thumbState: TemplateThumbState;
  let instant = false;

  if (reported?.key === cacheKey) {
    thumbState = reported.state;
    instant = reported.state === TemplateThumbState.Ready
      ? reported.instant && initialCacheRef.current.ready
      : reported.instant;
  } else if (cached?.status === TemplateCoverStatus.Ready) {
    thumbState = TemplateThumbState.Loading;
    instant = initialCacheRef.current.ready;
  } else if (cached?.status === TemplateCoverStatus.Empty) {
    thumbState = TemplateThumbState.Fallback;
    instant = true;
  } else if (pending || (!cacheOnly && canLoadLive)) {
    thumbState = TemplateThumbState.Loading;
  } else {
    thumbState = TemplateThumbState.Fallback;
    instant = true;
  }

  const isLoading = thumbState === TemplateThumbState.Loading;
  const isReady = shouldMountSlide && thumbState === TemplateThumbState.Ready;
  const isFallback = thumbState === TemplateThumbState.Fallback;
  const showShimmer = isLoading && !instant;
  const keepShimmerLayer = !instant && (isLoading || (reported?.key === cacheKey && !initialCacheRef.current.ready));
  const fadeClass = instant
    ? ''
    : 'transition-opacity duration-200 ease-out motion-reduce:transition-none';

  return (
    <div
      data-ppt-cover-state={thumbState}
      data-ppt-cover-instant={instant ? 'true' : undefined}
      className={`relative h-full w-full overflow-hidden bg-surface-raised${className ? ` ${className}` : ''}`}
    >
      {keepShimmerLayer && (
        <div
          aria-hidden="true"
          data-ppt-cover-loading={isLoading ? '' : undefined}
          className={`pointer-events-none absolute inset-0 overflow-hidden bg-surface-raised transition-opacity duration-200 ease-out motion-reduce:transition-none ${
            showShimmer ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div
            className="absolute inset-0 bg-gradient-to-r from-transparent via-foreground/[0.05] to-transparent motion-safe:animate-shimmer motion-reduce:hidden dark:via-white/[0.075]"
            style={{ animationDelay: '150ms', animationFillMode: 'both' }}
          />
        </div>
      )}

      {isFallback && (
        <div className={`absolute inset-0 ${instant ? '' : 'animate-fade-in motion-reduce:animate-none'}`}>
          <PptTemplateCoverArt seed={revision.name} pages={revision.pages} size={size} />
        </div>
      )}

      {shouldMountSlide && owner && (
        <div
          className={`pointer-events-none absolute inset-0 ${fadeClass} ${
            isReady ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <CoverErrorBoundary key={cacheKey} onError={handleChunkError}>
            <Suspense fallback={null}>
              <LazyTemplateSlideCover
                key={cacheKey}
                revision={revision}
                project={project}
                sessionKey={sessionKey}
                owner={owner}
                cacheOnly={cacheOnly}
                onStatusChange={handleStatusChange}
              />
            </Suspense>
          </CoverErrorBoundary>
        </div>
      )}
    </div>
  );
};

export default PptLibraryTemplateThumb;
