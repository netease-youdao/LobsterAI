import {
  ArrowRightIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';

import type { HomeShowcaseExample } from '../../../shared/homeShowcase/constants';
import type { PptCatalog, PptExample } from '../../../shared/pptCreation/constants';
import type { TemplateRevision } from '../../../shared/pptCreation/library';
import { i18nService } from '../../services/i18n';
import { modelPresetName } from '../../services/modelPresets';
import { TemplateSelection } from '../../services/pptTemplateSelection';
import Modal from '../common/Modal';
import { ShowcasePreviewStage } from '../homeShowcase/ShowcasePreviewCard';
import { PptPreviewImage } from './PptExampleGallery';
import { type TemplateLibrary, useRevisionFile } from './useTemplateLibrary';

const TemplatePreview = lazy(() => import('./TemplatePreview'));

export type PptSamplePeekTarget =
  | { kind: 'builtin'; example: HomeShowcaseExample }
  | { kind: 'remote'; catalog: PptCatalog; example: PptExample }
  | { kind: 'library'; revision: TemplateRevision; library: TemplateLibrary };

interface PptSamplePeekModalProps {
  target: PptSamplePeekTarget;
  busy?: boolean;
  onClose: () => void;
  onUseStyle: () => void;
  onTryDemo?: () => void;
  onOpenCover?: () => void;
}

function LibraryPreviewBody({
  library,
  revision,
}: {
  library: TemplateLibrary;
  revision: TemplateRevision;
}) {
  const t = (key: string) => i18nService.t(key);
  const { file } = useRevisionFile(library, TemplateSelection.Library + revision.id);
  if (!file) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-xl border border-border bg-surface-raised text-xs text-secondary">
        {t('pptLoadingLibrary')}
      </div>
    );
  }
  return (
    <Suspense
      fallback={(
        <div className="flex aspect-video w-full items-center justify-center rounded-xl border border-border bg-surface-raised text-xs text-secondary">
          {t('pptLoadingLibrary')}
        </div>
      )}
    >
      <TemplatePreview data={file.base64Data} />
    </Suspense>
  );
}

const PptSamplePeekModal: React.FC<PptSamplePeekModalProps> = ({
  target,
  busy = false,
  onClose,
  onUseStyle,
  onTryDemo,
  onOpenCover,
}) => {
  const t = (key: string) => i18nService.t(key);
  const language = i18nService.getLanguage();
  const [slide, setSlide] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setSlide(0);
  }, [target]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      previous?.focus();
    };
  }, []);

  const title = target.kind === 'library'
    ? `${target.revision.name} · v${target.revision.version}`
    : target.example.title[language];
  const subtitle = target.kind === 'library'
    ? t('pptCreationPages').replace('{count}', String(target.revision.pages))
    : target.example.description[language];
  const canTryDemo = target.kind !== 'library' && Boolean(onTryDemo);

  return (
    <Modal
      onClose={() => { if (!busy) onClose(); }}
      onEscape={() => { if (!busy) onClose(); }}
      className="non-draggable w-[min(780px,94vw)] overflow-hidden rounded-3xl border border-border bg-surface shadow-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ppt-sample-peek-title"
        data-ppt-sample-peek
        className="flex max-h-[88vh] flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="ppt-sample-peek-title" className="text-base font-semibold text-foreground">
                {title}
              </h2>
              {target.kind === 'remote' && (
                <span className="rounded-full bg-surface-raised px-2 py-0.5 text-xs text-secondary">
                  {t('pptCreationPages').replace('{count}', String(target.example.slideCount))}
                </span>
              )}
              {target.kind === 'builtin' && (
                <span className="rounded-full bg-surface-raised px-2 py-0.5 text-xs text-secondary">
                  {target.example.badge[language]}
                </span>
              )}
            </div>
            <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-secondary">
              {subtitle}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {target.kind === 'remote' && target.example.cover && onOpenCover && (
              <button
                type="button"
                disabled={busy}
                onClick={onOpenCover}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
              >
                {t('pptCoverEntry')}
                <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              ref={closeRef}
              type="button"
              disabled={busy}
              onClick={onClose}
              aria-label={t('close')}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-40"
            >
              <XMarkIcon aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-surface-raised/45 p-5 scrollbar-hidden">
          {target.kind === 'builtin' && <ShowcasePreviewStage example={target.example} />}

          {target.kind === 'remote' && (
            <div className="space-y-3">
              {target.example.previews[slide] && (
                <PptPreviewImage
                  url={target.example.previews[slide].url}
                  alt={`${target.example.title[language]} · ${t('pptCreationPage').replace('{page}', String(target.example.previews[slide].slide))}`}
                  className="mx-auto aspect-video max-h-[46vh] w-full border border-border bg-surface shadow-card"
                />
              )}
              {target.example.previews.length > 1 && (
                <div className="flex gap-2" role="group" aria-label={t('pptCreationExamplePreview')}>
                  {target.example.previews.map((preview, index) => (
                    <button
                      type="button"
                      key={preview.slide}
                      onClick={() => setSlide(index)}
                      aria-pressed={slide === index}
                      className={`min-w-0 flex-1 rounded-xl border p-1 transition-colors ${
                        slide === index
                          ? 'border-primary bg-primary-muted text-primary'
                          : 'border-transparent text-secondary hover:border-border hover:bg-surface'
                      }`}
                    >
                      <PptPreviewImage url={preview.url} alt="" className="aspect-video rounded-md" />
                      <span className="mt-1 block text-center text-xs">
                        {t('pptCreationPage').replace('{page}', String(preview.slide))}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-secondary">
                <span>
                  {t('pptCreationModel')}
                  <span className="font-medium text-foreground">
                    {modelPresetName(target.catalog.recommendedModelPreset)}
                  </span>
                </span>
                <span>{t('pptCreationDemoHint')}</span>
              </div>
            </div>
          )}

          {target.kind === 'library' && (
            <LibraryPreviewBody library={target.library} revision={target.revision} />
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3.5">
          {canTryDemo && (
            <button
              type="button"
              disabled={busy}
              onClick={onTryDemo}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
            >
              <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
              {busy ? t('pptCreationPreparing') : t('pptPeekTryDemo')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onUseStyle}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-action px-4 py-2 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:opacity-50"
          >
            {target.kind === 'library' ? t('pptPeekUseTemplate') : t('pptPeekUseStyle')}
            <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </Modal>
  );
};

export default PptSamplePeekModal;
