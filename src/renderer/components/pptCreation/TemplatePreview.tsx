import '../artifacts/renderers/office/slides/slidesEditor.css';

import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { SLIDES_PACKAGE_LIMITS } from '../../../shared/office/slides/slidesFile';
import { i18nService } from '../../services/i18n';
import { slideRefs } from '../../services/office/slides/slidesDeck';
import { buildSlideView } from '../../services/office/slides/slidesModel';
import { SlidesPackage } from '../../services/office/slides/slidesPackage';
import { renderSlide } from '../../services/office/slides/slidesRender';
import { browserXmlCodec } from '../../services/office/slides/slidesXml';

export default function TemplatePreview({
  data,
  toolbarRight,
}: {
  data: string;
  toolbarRight?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [page, move] = useState(0);
  const [count, setCount] = useState(0);
  const t = (key: string) => i18nService.t(key);

  useEffect(() => {
    move(0);
  }, [data]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const urls = new Map<string, string>();
    let observer: ResizeObserver | undefined;
    try {
      const pkg = SlidesPackage.open(Uint8Array.from(atob(data), c => c.charCodeAt(0)), browserXmlCodec, SLIDES_PACKAGE_LIMITS.maxExpandedBytes);
      const refs = slideRefs(pkg).filter(r => !r.hidden);
      const safePage = Math.min(page, Math.max(refs.length - 1, 0));
      const view = buildSlideView(pkg, refs[safePage].part);
      const slide = renderSlide(view, {
        editing: false,
        image(part) {
          if (!/\.(png|jpe?g|gif|webp)$/i.test(part)) return;
          const bytes = pkg.bytes(part);
          if (!bytes) return;
          if (!urls.has(part)) urls.set(part, URL.createObjectURL(new Blob([new Uint8Array(bytes)])));
          return urls.get(part);
        },
        labels: { titlePrompt: '', subtitlePrompt: '', diagram: '', chart: '', textPrompt: '', object: '', picture: '', series: '' },
      });
      slide.style.transformOrigin = 'top left';
      slide.style.pointerEvents = 'none';
      node.replaceChildren(slide);
      node.style.aspectRatio = String(view.width / view.height);
      const resize = () => { slide.style.transform = 'scale(' + (node.clientWidth / view.width) + ')'; };
      resize();
      observer = new ResizeObserver(resize);
      observer.observe(node);
      setCount(refs.length);
    } catch { setCount(-1); }
    return () => {
      observer?.disconnect();
      node.replaceChildren();
      urls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [data, page]);

  const canPrev = page > 0;
  const canNext = count > 0 && page + 1 < count;

  return (
    <div>
      <div className="group/preview relative">
        <div
          ref={ref}
          className="relative isolate w-full overflow-hidden rounded-xl border border-border/80 bg-white shadow-card"
          aria-label={t('pptFilePreview')}
        />
        {count > 1 && (
          <>
            <button
              type="button"
              disabled={!canPrev}
              aria-label={t('pptPreviousPage')}
              onClick={() => move(prev => Math.max(prev - 1, 0))}
              className="absolute left-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-border/80 bg-surface/90 text-foreground/80 shadow-card backdrop-blur-sm transition-all hover:bg-surface hover:text-primary disabled:pointer-events-none disabled:opacity-0"
            >
              <ChevronLeftIcon aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!canNext}
              aria-label={t('pptNextPage')}
              onClick={() => move(prev => Math.min(prev + 1, count - 1))}
              className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full border border-border/80 bg-surface/90 text-foreground/80 shadow-card backdrop-blur-sm transition-all hover:bg-surface hover:text-primary disabled:pointer-events-none disabled:opacity-0"
            >
              <ChevronRightIcon aria-hidden="true" className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
      {count < 0 ? (
        <p role="alert" className="mt-2 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {t('pptFileError')}
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          {toolbarRight ? (
            <>
              <span className="tabular-nums text-secondary">
                {count > 0 ? `${page + 1} / ${t('pptCreationPages').replace('{count}', String(count))}` : '—'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">{toolbarRight}</div>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={!canPrev}
                className="rounded-md px-1.5 py-0.5 text-primary transition-colors hover:bg-primary-muted/60 disabled:opacity-40"
                onClick={() => move(prev => Math.max(prev - 1, 0))}
              >
                {t('pptPreviousPage')}
              </button>
              <span className="tabular-nums text-secondary">
                {count > 0 ? `${page + 1} / ${count}` : '—'}
              </span>
              <button
                type="button"
                disabled={!canNext}
                className="rounded-md px-1.5 py-0.5 text-primary transition-colors hover:bg-primary-muted/60 disabled:opacity-40"
                onClick={() => move(prev => Math.min(prev + 1, count - 1))}
              >
                {t('pptNextPage')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
