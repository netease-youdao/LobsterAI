import '../artifacts/renderers/office/slides/slidesEditor.css';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { SLIDES_PACKAGE_LIMITS } from '../../../shared/office/slides/slidesFile';
import { TemplateAction, type TemplateRevision } from '../../../shared/pptCreation/library';
import { slideRefs } from '../../services/office/slides/slidesDeck';
import { buildSlideView } from '../../services/office/slides/slidesModel';
import { SlidesPackage } from '../../services/office/slides/slidesPackage';
import { renderSlide, type SlideRenderLabels } from '../../services/office/slides/slidesRender';
import { browserXmlCodec } from '../../services/office/slides/slidesXml';
import {
  buildTemplateCoverKey,
  enqueueTemplateCoverTask,
  getCachedTemplateCover,
  setCachedTemplateCover,
  type TemplateCoverEntry,
  TemplateCoverStatus,
} from './templateCoverCache';
import {
  collectSlideImageParts,
  computeCoverFrame,
  hasVisibleSlideContent,
  TemplateThumbState,
} from './templateCoverModel';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' && typeof document !== 'undefined'
  ? useLayoutEffect
  : useEffect;

const IMAGE_DECODE_TIMEOUT_MS = 180;

const EMPTY_LABELS: SlideRenderLabels = {
  titlePrompt: '',
  subtitlePrompt: '',
  textPrompt: '',
  diagram: '',
  chart: '',
  object: '',
  picture: '',
  series: '',
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

function mimeForPart(part: string): string {
  const ext = part.slice(part.lastIndexOf('.') + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? '';
}

function decodeBase64(base64Data: string): Uint8Array {
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function extractFirstSlideCover(base64Data: string): TemplateCoverEntry {
  const pkg = SlidesPackage.open(
    decodeBase64(base64Data),
    browserXmlCodec,
    SLIDES_PACKAGE_LIMITS.maxExpandedBytes,
  );
  const allRefs = slideRefs(pkg);
  const first = allRefs.find(ref => !ref.hidden) ?? allRefs[0];
  if (!first) {
    return { status: TemplateCoverStatus.Empty, bytes: 0 };
  }
  const view = buildSlideView(pkg, first.part);
  if (!hasVisibleSlideContent(view)) {
    return { status: TemplateCoverStatus.Empty, bytes: 0 };
  }
  const images = new Map<string, Blob>();
  let bytes = 0;
  for (const part of collectSlideImageParts(view)) {
    const raw = pkg.bytes(part);
    if (!raw || raw.byteLength === 0) continue;
    const copy = new Uint8Array(raw);
    images.set(part, new Blob([copy], { type: mimeForPart(part) }));
    bytes += copy.byteLength;
  }
  return { status: TemplateCoverStatus.Ready, view, images, bytes };
}

function decodeAndCacheBase64(sessionKey: string, cacheKey: string, base64Data: string): TemplateCoverEntry {
  try {
    const parsed = extractFirstSlideCover(base64Data);
    setCachedTemplateCover(sessionKey, cacheKey, parsed);
    return parsed;
  } catch {
    const empty: TemplateCoverEntry = { status: TemplateCoverStatus.Empty, bytes: 0 };
    setCachedTemplateCover(sessionKey, cacheKey, empty);
    return empty;
  }
}

function waitForBlobImages(urls: Iterable<string>): { promise: Promise<void>; cancel: () => void } {
  const list = [...urls];
  if (list.length === 0 || typeof Image === 'undefined') {
    return { promise: Promise.resolve(), cancel: () => {} };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const promise = new Promise<void>(resolve => {
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(finish, IMAGE_DECODE_TIMEOUT_MS);
    void Promise.allSettled(
      list.map(url => {
        const img = new Image();
        img.src = url;
        if (typeof img.decode === 'function') {
          return img.decode().catch(() => {});
        }
        return Promise.resolve();
      }),
    ).then(finish);
  });
  return {
    promise,
    cancel: () => {
      done = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

export interface TemplateSlideCoverProps {
  revision: TemplateRevision;
  project: string;
  sessionKey: string;
  owner: string;
  cacheOnly?: boolean;
  onStatusChange?: (state: TemplateThumbState, instant: boolean) => void;
}

/**
 * Lazily renders the first visible slide of an imported PPTX template scaled to cover its frame.
 * Kept in a separate chunk so the OOXML unzip/renderer stays off the initial home bundle.
 */
const TemplateSlideCover: React.FC<TemplateSlideCoverProps> = ({
  revision,
  project,
  sessionKey,
  owner,
  cacheOnly = false,
  onStatusChange,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const cacheKey = buildTemplateCoverKey(sessionKey, revision.scope, revision.id, revision.digest);
  const [initiallyCached] = useState(() => Boolean(getCachedTemplateCover(sessionKey, cacheKey)));
  const [visible, setVisible] = useState(() => (
    typeof IntersectionObserver === 'undefined' || Boolean(getCachedTemplateCover(sessionKey, cacheKey))
  ));
  const [resolved, setResolved] = useState<{ key: string; entry: TemplateCoverEntry | null } | null>(() => {
    const hit = getCachedTemplateCover(sessionKey, cacheKey);
    return hit ? { key: cacheKey, entry: hit } : null;
  });

  const cached = getCachedTemplateCover(sessionKey, cacheKey);
  const hasResolved = resolved?.key === cacheKey;
  const entry = hasResolved ? resolved.entry : cached;

  useEffect(() => {
    if (visible || entry || hasResolved || cacheOnly) return undefined;
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(item => item.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, entry, hasResolved, cacheOnly]);

  useEffect(() => {
    const hit = getCachedTemplateCover(sessionKey, cacheKey);
    if (hit) {
      setResolved({ key: cacheKey, entry: hit });
      return undefined;
    }
    if (cacheOnly) {
      setResolved({ key: cacheKey, entry: null });
      return undefined;
    }
    if (!visible || !sessionKey || !owner) return undefined;
    const bridge = window.electron?.pptCreation?.library;
    if (!bridge) {
      setResolved({ key: cacheKey, entry: null });
      return undefined;
    }

    let active = true;
    const task = enqueueTemplateCoverTask<TemplateCoverEntry | null>(sessionKey, cacheKey, async () => {
      const snapshot = await bridge({
        action: TemplateAction.Read,
        owner,
        project,
        scope: revision.scope,
        id: revision.id,
      });
      if (!snapshot?.file?.base64Data) {
        return null;
      }
      return decodeAndCacheBase64(sessionKey, cacheKey, snapshot.file.base64Data);
    });

    void task.promise.then(next => {
      if (active) {
        setResolved({ key: cacheKey, entry: next });
      }
    });

    return () => {
      active = false;
      task.cancel();
    };
  }, [sessionKey, cacheKey, cacheOnly, visible, owner, project, revision.scope, revision.id]);

  useIsomorphicLayoutEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;

    if (!entry) {
      node.replaceChildren();
      if (hasResolved) {
        onStatusChangeRef.current?.(TemplateThumbState.Fallback, false);
      }
      return undefined;
    }

    if (entry.status !== TemplateCoverStatus.Ready) {
      node.replaceChildren();
      onStatusChangeRef.current?.(TemplateThumbState.Fallback, initiallyCached);
      return undefined;
    }

    const objectUrls = new Map<string, string>();
    let observer: ResizeObserver | undefined;
    let cancelDecode: (() => void) | undefined;
    let disposed = false;

    try {
      const { view, images } = entry;
      const slide = renderSlide(view, {
        editing: false,
        labels: EMPTY_LABELS,
        image: part => {
          const blob = images.get(part);
          if (!blob) return undefined;
          let url = objectUrls.get(part);
          if (!url) {
            url = URL.createObjectURL(blob);
            objectUrls.set(part, url);
          }
          return url;
        },
      });
      slide.style.transformOrigin = 'top left';
      slide.style.pointerEvents = 'none';
      node.replaceChildren(slide);

      const layout = () => {
        const frame = computeCoverFrame(node.clientWidth, node.clientHeight, view.width, view.height);
        if (!frame) return;
        slide.style.left = `${frame.left}px`;
        slide.style.top = `${frame.top}px`;
        slide.style.transform = `scale(${frame.scale})`;
      };
      layout();
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(layout);
        observer.observe(node);
      }

      if (objectUrls.size === 0) {
        onStatusChangeRef.current?.(TemplateThumbState.Ready, initiallyCached);
      } else {
        const decoding = waitForBlobImages(objectUrls.values());
        cancelDecode = decoding.cancel;
        void decoding.promise.then(() => {
          if (!disposed) {
            onStatusChangeRef.current?.(TemplateThumbState.Ready, initiallyCached);
          }
        });
      }
    } catch {
      node.replaceChildren();
      onStatusChangeRef.current?.(TemplateThumbState.Fallback, initiallyCached);
    }

    return () => {
      disposed = true;
      cancelDecode?.();
      observer?.disconnect();
      node.replaceChildren();
      objectUrls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [entry, hasResolved, initiallyCached]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="pointer-events-none relative isolate h-full w-full select-none overflow-hidden"
    />
  );
};

export default TemplateSlideCover;
