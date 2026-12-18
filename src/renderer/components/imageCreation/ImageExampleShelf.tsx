import type { ImageCreationCatalog, ImageCreationExample } from '../../../shared/imageCreation/constants';
import { i18nService } from '../../services/i18n';
import ImageExampleThumbnail from './ImageExampleThumbnail';

// The home shelf has no "browse all" entry, so every catalog example is shown
// and the grid simply wraps to more rows on narrower containers.
export default function ImageExampleShelf({ catalog, onSelect }: {
  catalog: ImageCreationCatalog;
  onSelect: (example: ImageCreationExample) => void;
}) {
  const language = i18nService.getLanguage();
  const t = (key: string) => i18nService.t(key);
  return <div className="[container-type:inline-size]">
    <div className="grid grid-cols-4 gap-x-4 gap-y-5 [@container_(max-width:459px)]:grid-cols-2 [@container_(min-width:460px)_and_(max-width:639px)]:grid-cols-3">
      {catalog.examples.map(example => <button key={example.id} type="button" onClick={() => onSelect(example)}
        data-image-example={example.id} title={example.title[language]} aria-label={`${example.title[language]} · ${t('imageCreationPreview')}`}
        className="group min-w-0 rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4 focus-visible:ring-offset-background">
        <ImageExampleThumbnail example={example} alt="" referenceAlt="" />
        <p className="mt-2 truncate px-0.5 text-xs font-medium leading-5 text-foreground">{example.title[language]}</p>
      </button>)}
    </div>
  </div>;
}
