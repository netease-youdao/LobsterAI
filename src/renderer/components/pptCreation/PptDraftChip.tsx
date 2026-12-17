import {
  AdjustmentsHorizontalIcon,
  ArrowsRightLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import { i18nService } from '../../services/i18n';
import {
  PPT_HOME_SLIDE_COUNT_PRESETS,
  type PptHomeDraft,
} from '../../services/pptHomeDraft';
import PptLibraryTemplateThumb from './PptLibraryTemplateThumb';
import PptTemplateCoverArt from './PptTemplateCoverArt';
import { TemplateCoverSize } from './templateCoverModel';

interface PptDraftChipProps {
  draft: PptHomeDraft;
  onChange: (next: PptHomeDraft) => void;
  onRemove: () => void;
  onSwapStyle: () => void;
  onOpenAdvanced?: () => void;
}

function StyleThumb({ draft, size }: { draft: PptHomeDraft; size: 'sm' | 'lg' }) {
  const box = size === 'sm' ? 'h-5 w-8 rounded-[5px]' : 'h-10 w-16 rounded-lg';
  if (draft.previewUrl) {
    return (
      <img
        src={draft.previewUrl}
        alt=""
        draggable={false}
        className={`${box} shrink-0 object-cover ring-1 ring-black/[0.06] dark:ring-white/10`}
      />
    );
  }
  const coverSize = size === 'sm' ? TemplateCoverSize.Pill : TemplateCoverSize.Compact;
  return (
    <span className={`${box} relative block shrink-0 overflow-hidden bg-surface-raised ring-1 ring-inset ring-black/[0.08] dark:ring-white/[0.12]`}>
      {draft.libraryRevision ? (
        <PptLibraryTemplateThumb
          revision={draft.libraryRevision}
          project={draft.libraryProject ?? ''}
          size={coverSize}
          cacheOnly
        />
      ) : (
        <PptTemplateCoverArt seed={draft.label} size={coverSize} />
      )}
    </span>
  );
}

/** iOS-style segmented control: one pill slides across equal-width options. */
function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-lg bg-surface-raised p-0.5">
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={`min-w-0 flex-1 rounded-md px-2 py-1 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              active
                ? 'bg-surface text-foreground shadow-subtle ring-1 ring-black/[0.04] dark:ring-white/[0.06]'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

const PptDraftChip: React.FC<PptDraftChipProps> = ({
  draft,
  onChange,
  onRemove,
  onSwapStyle,
  onOpenAdvanced,
}) => {
  const t = (key: string) => i18nService.t(key);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const handleOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const summary: string[] = [];
  if (draft.slideCount) summary.push(t('pptStreamlinedPagesChip').replace('{count}', String(draft.slideCount)));
  if (draft.confirmOutline) summary.push(t('pptChipModeOutline'));

  const pageOptions: { value: number; label: string }[] = [
    { value: 0, label: t('pptChipAutoCount') },
    ...PPT_HOME_SLIDE_COUNT_PRESETS.map(count => ({ value: count, label: String(count) })),
  ];

  return (
    <div ref={containerRef} className="relative inline-flex max-w-full" data-ppt-draft-chip>
      {/* One continuous pill: [thumb · name · summary ▾ | ✕] */}
      <div
        className={`group/chip inline-flex max-w-full items-center rounded-full border bg-surface text-xs text-foreground shadow-subtle transition-colors ${
          open ? 'border-primary/40 ring-2 ring-primary/10' : 'border-border hover:border-foreground/20'
        }`}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={t('pptChipMoreSettings')}
          onClick={() => setOpen(prev => !prev)}
          className="inline-flex min-w-0 items-center gap-2 rounded-l-full py-1 pl-1 pr-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <StyleThumb draft={draft} size="sm" />
          <span className="max-w-[200px] truncate font-medium">{draft.label}</span>
          {summary.length > 0 && (
            <span className="hidden shrink-0 text-secondary sm:inline">{summary.join(' · ')}</span>
          )}
          <ChevronDownIcon
            aria-hidden="true"
            className={`h-3.5 w-3.5 shrink-0 text-secondary transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          />
        </button>
        <span aria-hidden="true" className="h-4 w-px bg-border" />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onRemove();
          }}
          aria-label={t('pptChipRemove')}
          title={t('pptChipRemove')}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-r-full text-secondary transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <XMarkIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label={t('pptChipMoreSettings')}
          className="absolute bottom-full left-0 z-40 mb-2 w-[300px] origin-bottom-left animate-fade-in-up overflow-hidden rounded-2xl border border-border bg-surface shadow-modal motion-reduce:animate-none"
        >
          {/* Header: the chosen style, with a direct way to change it. */}
          <div className="flex items-center gap-3 p-3">
            <StyleThumb draft={draft} size="lg" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-secondary">{t('pptStreamlinedStyleLabel')}</p>
              <p className="truncate text-sm font-medium text-foreground" title={draft.label}>{draft.label}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onSwapStyle();
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <ArrowsRightLeftIcon aria-hidden="true" className="h-3.5 w-3.5" />
              {t('pptChipChange')}
            </button>
          </div>

          <div className="space-y-3.5 border-t border-border/70 px-3 pb-3 pt-3">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-secondary">{t('pptChipSlideCount')}</p>
              <Segmented
                label={t('pptChipSlideCount')}
                value={draft.slideCount ?? 0}
                options={pageOptions}
                onChange={value => onChange({ ...draft, slideCount: value || undefined })}
              />
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-secondary">{t('pptChipWorkflow')}</p>
              <Segmented
                label={t('pptChipWorkflow')}
                value={draft.confirmOutline ? 'outline' : 'direct'}
                options={[
                  { value: 'direct', label: t('pptChipModeDirect') },
                  { value: 'outline', label: t('pptChipModeOutline') },
                ]}
                onChange={value => onChange({ ...draft, confirmOutline: value === 'outline' })}
              />
            </div>
          </div>

          {onOpenAdvanced && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenAdvanced();
              }}
              className="flex w-full items-center gap-2 border-t border-border/70 bg-surface-raised/40 px-3 py-2.5 text-left text-xs text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
            >
              <AdjustmentsHorizontalIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1">{t('pptChipAdvancedSettings')}</span>
              <ChevronRightIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default PptDraftChip;
