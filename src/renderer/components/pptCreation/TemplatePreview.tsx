import '../artifacts/renderers/office/slides/slidesEditor.css';

import { useEffect, useRef, useState } from 'react';

import { SLIDES_PACKAGE_LIMITS } from '../../../shared/office/slides/slidesFile';
import { i18nService } from '../../services/i18n';
import { slideRefs } from '../../services/office/slides/slidesDeck';
import { buildSlideView } from '../../services/office/slides/slidesModel';
import { SlidesPackage } from '../../services/office/slides/slidesPackage';
import { renderSlide } from '../../services/office/slides/slidesRender';
import { browserXmlCodec } from '../../services/office/slides/slidesXml';

export default function TemplatePreview({ data }: { data: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [page, move] = useState(0);
  const [count, setCount] = useState(0);
  const t = (key: string) => i18nService.t(key);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const urls = new Map<string, string>();
    let observer: ResizeObserver | undefined;
    try {
      const pkg = SlidesPackage.open(Uint8Array.from(atob(data), c => c.charCodeAt(0)), browserXmlCodec, SLIDES_PACKAGE_LIMITS.maxExpandedBytes);
      const refs = slideRefs(pkg).filter(r => !r.hidden);
      const view = buildSlideView(pkg, refs[page].part);
      const slide = renderSlide(view, {
        editing: false, image(part) {
          if (!/\.(png|jpe?g|gif|webp)$/i.test(part)) return;
          const bytes = pkg.bytes(part);
          if (!bytes) return;
          if (!urls.has(part)) urls.set(part, URL.createObjectURL(new Blob([new Uint8Array(bytes)])));
          return urls.get(part);
        }, labels: { titlePrompt: '', subtitlePrompt: '', diagram: '', chart: '', textPrompt: '', object: '', picture: '', series: '' },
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
  return <div>
    <div ref={ref} className="relative isolate w-full overflow-hidden rounded-lg border border-border bg-white" aria-label={t('pptFilePreview')} />
    {count < 0 ? <p role="alert">{t('pptFileError')}</p> : <div className="mt-1 flex items-center justify-between text-xs">
      <button type="button" disabled={!page} className="p-1 text-primary disabled:opacity-40" onClick={() => move(page - 1)}>{t('pptPreviousPage')}</button>
      <span>{page + 1} / {count}</span>
      <button type="button" disabled={page + 1 >= count} className="p-1 text-primary disabled:opacity-40" onClick={() => move(page + 1)}>{t('pptNextPage')}</button>
    </div>}
  </div>;
}
