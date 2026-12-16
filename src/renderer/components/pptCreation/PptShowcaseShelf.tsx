import {
  ArrowsPointingOutIcon,
  ArrowUpTrayIcon,
  ChevronUpIcon,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  EyeIcon,
  MapPinIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import {
  getBuiltinShowcaseExamples,
} from '../../../shared/homeShowcase/catalogs';
import { PPT_TEMPLATE_FILTERS } from '../../../shared/homeShowcase/catalogs/pptTemplatesCatalog';
import {
  HomeShowcaseCategoryId,
  type HomeShowcaseExample,
  ShowcaseRemixMode,
} from '../../../shared/homeShowcase/constants';
import { PptPath, pptPathEnabled } from '../../../shared/pptCreation/authoring';
import {
  type PptCatalog,
  PptCreation,
  type PptExample,
  PptExampleMode,
  PptWorkflow,
} from '../../../shared/pptCreation/constants';
import {
  TemplateAction,
  type TemplateRevision,
  TemplateScope,
} from '../../../shared/pptCreation/library';
import { libraryCopy } from '../../../shared/pptCreation/libraryCopy';
import { prepareHomeShowcaseDraft } from '../../services/homeShowcaseDraft';
import { i18nService } from '../../services/i18n';
import {
  type PptDraftOptions,
  preparePptCreationDraft,
} from '../../services/pptCreationDraft';
import { buildPptDirectPrompt } from '../../services/pptCreationPrompt';
import {
  activeLibraryTemplates,
  buildPptStarterPrompt,
  type PptHomeDraft,
  PptHomeDraftSource,
  type PptStarterPrompt,
} from '../../services/pptHomeDraft';
import { TemplateSelection } from '../../services/pptTemplateSelection';
import type { RootState } from '../../store';
import { CoworkUiEvent } from '../cowork/constants';
import { reportPromptTemplateAction } from '../cowork/promptAnalytics';
import { getShowcaseCoverImage } from '../homeShowcase/coverImages';
import { ShowcaseCardThumbnail } from '../homeShowcase/ShowcasePreviewCard';
import PptCoverWizard, { type PptCoverSeed, type PptCoverSession } from './PptCoverWizard';
import PptExampleDialog, { type PptExampleDialogState } from './PptExampleDialog';
import PptLibraryTemplateThumb, {
  preloadTemplateSlideCover,
  primeTemplateCoverFromBase64,
} from './PptLibraryTemplateThumb';
import PptSamplePeekModal, { type PptSamplePeekTarget } from './PptSamplePeekModal';
import PptTemplateCoverArt from './PptTemplateCoverArt';
import { buildTemplateCoverSessionKey } from './templateCoverCache';
import { TemplateCoverSize } from './templateCoverModel';
import { useTemplateLibrary } from './useTemplateLibrary';

export const PptShelfTab = {
  All: 'all',
  MyTemplates: 'my-templates',
} as const;

const PPT_GRID_CLASS = 'grid grid-cols-4 gap-x-4 gap-y-5 [@container_(max-width:459px)]:grid-cols-2 [@container_(min-width:460px)_and_(max-width:639px)]:grid-cols-3';
const PPT_PLACEHOLDER_COUNT = 8;

function PptGallerySkeleton() {
  return (
    <div className="[container-type:inline-size]" role="status" aria-busy="true" aria-label={i18nService.t('loading')}>
      <div className={PPT_GRID_CLASS} aria-hidden="true">
        {Array.from({ length: PPT_PLACEHOLDER_COUNT }, (_, index) => (
          <div key={index} className="motion-safe:animate-pulse">
            <div className="aspect-video rounded-2xl bg-surface-raised" />
            <div className="mt-2 flex h-5 items-center">
              <div className="h-3 w-2/3 rounded bg-surface-raised" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function readPptxFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.size || file.size > PptCreation.MaxAssetBytes || !/\.pptx$/i.test(file.name)) {
      reject(new Error('Invalid PPTX file'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Icon-only preview affordance: a small frosted circle that only appears on hover or keyboard focus. */
function PeekIconButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={label}
      aria-label={label}
      onClick={event => {
        event.stopPropagation();
        onClick();
      }}
      className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/45 text-white opacity-0 shadow-subtle backdrop-blur-md transition-all duration-150 hover:scale-105 hover:bg-black/65 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 group-hover:opacity-100 disabled:pointer-events-none"
    >
      <ArrowsPointingOutIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
    </button>
  );
}

function RemoteCoverImage({ url, alt, fallbackSeed }: { url: string; alt: string; fallbackSeed?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-surface-raised">
      {failedUrl === url ? (
        <div className="h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none">
          <PptTemplateCoverArt seed={fallbackSeed || alt || url} size={TemplateCoverSize.Card} />
        </div>
      ) : (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedUrl(url)}
          className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none"
        />
      )}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-black/[0.06] dark:ring-white/[0.08]"
      />
    </div>
  );
}

export interface PptShowcaseShelfProps {
  catalog: PptCatalog | null;
  catalogFailed: boolean;
  embedded?: boolean;
  selectedDraftId?: string | null;
  advancedTrigger?: number;
  onCollapse?: () => void;
  onSelectPptDraft: (draft: PptHomeDraft, starter: PptStarterPrompt) => void;
  onDemoDraftReady: (prompt: string) => void;
}

const PptShowcaseShelf: React.FC<PptShowcaseShelfProps> = ({
  catalog: remoteCatalog,
  catalogFailed,
  embedded = false,
  selectedDraftId,
  advancedTrigger = 0,
  onCollapse,
  onSelectPptDraft,
  onDemoDraftReady,
}) => {
  const t = (key: string) => i18nService.t(key);
  const language = i18nService.getLanguage();
  const templateEnabled = pptPathEnabled[PptPath.Template];
  const library = useTemplateLibrary(templateEnabled);
  const ownerAccountKey = useSelector((state: RootState) => state.auth.ownerAccountKey);
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const enterpriseId = useSelector((state: RootState) => state.auth.quota?.enterpriseId);
  const owner = `${ownerAccountKey}:${accountGeneration}`;
  const coverSessionKey = buildTemplateCoverSessionKey(ownerAccountKey, accountGeneration, enterpriseId);

  const [selectedTab, setSelectedTab] = useState<string>(PptShelfTab.All);
  const [peekTarget, setPeekTarget] = useState<PptSamplePeekTarget | null>(null);
  const [advancedExample, setAdvancedExample] = useState<PptExample | null>(null);
  const [advancedState, setAdvancedState] = useState<PptExampleDialogState>();
  const [coverExample, setCoverExample] = useState<PptExample | null>(null);
  const [coverSession, setCoverSession] = useState<PptCoverSession>();
  const [coverSeed, setCoverSeed] = useState<PptCoverSeed>();
  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [cardMenuId, setCardMenuId] = useState<string | null>(null);
  const cardMenuRef = useRef<HTMLDivElement>(null);

  const importInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const preparationRef = useRef(0);
  const lastAdvancedRef = useRef(advancedTrigger);

  // A missing first response is still pending. Only a disabled catalog or an uncached failure uses built-ins.
  const showBuiltin = remoteCatalog ? !remoteCatalog.enabled : catalogFailed;
  const libraryTemplates = useMemo(
    () => activeLibraryTemplates(library.snapshot?.revisions ?? [], library.snapshot?.pinned),
    [library.snapshot?.revisions, library.snapshot?.pinned],
  );
  const pinnedId = library.snapshot?.pinned;

  const openAdvancedLibrary = () => {
    if (!remoteCatalog?.enabled) return;
    const { zh, en } = libraryCopy;
    setAdvancedState(undefined);
    setCoverSession(undefined);
    setCoverSeed(undefined);
    setAdvancedExample({
      id: TemplateSelection.Entry,
      defaultMode: PptExampleMode.Guided,
      defaultWorkflow: PptWorkflow.Generate,
      title: { zh: zh.pptTemplates, en: en.pptTemplates },
      description: { zh: zh.pptScenarioHint, en: en.pptScenarioHint },
      prompt: { zh: zh.pptLibraryPrompt, en: en.pptLibraryPrompt },
      customPrompt: { zh: zh.pptLibraryPrompt, en: en.pptLibraryPrompt },
      materials: [],
      previews: [],
      slideCount: 10,
      modelName: '',
      requiresMaterial: true,
    });
  };

  useEffect(() => {
    mountedRef.current = true;
    const reset = () => {
      preparationRef.current += 1;
      setPeekTarget(null);
      setAdvancedExample(null);
      setCoverExample(null);
      setCoverSeed(undefined);
      setCoverSession(undefined);
      setBusy(false);
      setImportError('');
    };
    const onFocusInput = (event: Event) => {
      if ((event as CustomEvent<{ clear?: boolean }>).detail?.clear) reset();
    };
    window.addEventListener(CoworkUiEvent.ShortcutNewSession, reset);
    window.addEventListener(CoworkUiEvent.FocusInput, onFocusInput);
    return () => {
      mountedRef.current = false;
      window.removeEventListener(CoworkUiEvent.ShortcutNewSession, reset);
      window.removeEventListener(CoworkUiEvent.FocusInput, onFocusInput);
    };
  }, []);

  useEffect(() => {
    preparationRef.current += 1;
    setPeekTarget(null);
    setAdvancedExample(null);
    setCoverExample(null);
    setBusy(false);
    setImportError('');
  }, [owner]);

  useEffect(() => {
    if (!cardMenuId) return undefined;
    const handleOutside = (event: MouseEvent) => {
      if (cardMenuRef.current && !cardMenuRef.current.contains(event.target as Node)) setCardMenuId(null);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCardMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [cardMenuId]);

  useEffect(() => {
    if (advancedTrigger > lastAdvancedRef.current) {
      lastAdvancedRef.current = advancedTrigger;
      if (remoteCatalog?.enabled) {
        openAdvancedLibrary();
      } else if (templateEnabled) {
        setSelectedTab(PptShelfTab.MyTemplates);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advancedTrigger, remoteCatalog?.enabled, templateEnabled]);

  const filterTabs = useMemo(() => {
    const base = showBuiltin
      ? PPT_TEMPLATE_FILTERS.map(filter => ({ id: filter.id, label: filter.label[language] }))
      : [{ id: PptShelfTab.All, label: t('homeShowcaseAllFilter') }];
    if (templateEnabled) {
      base.push({ id: PptShelfTab.MyTemplates, label: t('pptMyTemplatesTab') });
    }
    return base;
  }, [showBuiltin, language, templateEnabled]);

  const activeTab = filterTabs.some(tab => tab.id === selectedTab) ? selectedTab : PptShelfTab.All;

  const selectBuiltin = (example: HomeShowcaseExample) => {
    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Builtin,
      id: example.id,
      label: example.title[language],
      previewUrl: getShowcaseCoverImage(example.id),
      builtinExample: example,
      confirmOutline: false,
    };
    setPeekTarget(null);
    onSelectPptDraft(draft, buildPptStarterPrompt(draft, language));
  };

  const selectRemote = (example: PptExample) => {
    if (!remoteCatalog?.enabled) return;
    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Remote,
      id: example.id,
      label: example.title[language],
      previewUrl: example.previews[0]?.url,
      remoteCatalog,
      remoteExample: example,
      confirmOutline: example.defaultWorkflow === PptWorkflow.Outline,
    };
    setPeekTarget(null);
    onSelectPptDraft(draft, buildPptStarterPrompt(draft, language));
  };

  const selectLibraryRevision = (revision: TemplateRevision) => {
    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Library,
      id: revision.id,
      label: `${revision.name} v${revision.version}`,
      libraryRevision: revision,
      libraryProject: library.project,
      confirmOutline: false,
    };
    setPeekTarget(null);
    onSelectPptDraft(draft, buildPptStarterPrompt(draft, language));
  };

  const tryBuiltinDemo = async (example: HomeShowcaseExample) => {
    const request = ++preparationRef.current;
    setBusy(true);
    try {
      const result = await prepareHomeShowcaseDraft(
        example,
        {
          mode: ShowcaseRemixMode.Demo,
          language,
          customInput: '',
          selectedChoices: {},
          userFiles: [],
          useSampleFiles: true,
        },
        () => mountedRef.current && preparationRef.current === request,
      );
      if (!result) return;
      setPeekTarget(null);
      onDemoDraftReady(result.prompt);
      reportPromptTemplateAction({
        templateActionType: 'template_prompt_click',
        templateId: example.categoryId,
        templateName: t('homeCategoryPptx'),
        mappedSkillId: example.skillId,
        promptId: example.id,
        promptName: example.title[language],
        promptLength: result.prompt.length,
        params: { remixMode: ShowcaseRemixMode.Demo, hasUserFiles: false },
      });
    } finally {
      if (mountedRef.current && preparationRef.current === request) setBusy(false);
    }
  };

  const tryRemoteDemo = async (example: PptExample) => {
    if (!remoteCatalog?.enabled) return;
    const request = ++preparationRef.current;
    setBusy(true);
    try {
      const template = remoteCatalog.templates.find(item => item.id === example.templateId);
      const prompt = buildPptDirectPrompt(example.prompt[language], language, template?.file.name, undefined, example);
      const previous = await preparePptCreationDraft(
        remoteCatalog,
        example,
        {
          prompt,
          mode: PptExampleMode.Direct,
          workflow: PptWorkflow.Generate,
          useDemo: true,
          templateId: example.templateId,
          files: [],
        },
        () => mountedRef.current && preparationRef.current === request,
      );
      if (!previous) return;
      setPeekTarget(null);
      onDemoDraftReady(prompt);
      reportPromptTemplateAction({
        templateActionType: 'template_prompt_click',
        templateId: PptCreation.ActionId,
        templateName: t('pptCreationHeading'),
        mappedSkillId: PptCreation.ActionId,
        promptId: example.id,
        promptName: example.title[language],
        promptLength: prompt.length,
        params: {
          exampleId: example.id,
          exampleMode: PptExampleMode.Direct,
          exampleWorkflow: PptWorkflow.Generate,
          catalogVersion: remoteCatalog.version,
        },
      });
    } finally {
      if (mountedRef.current && preparationRef.current === request) setBusy(false);
    }
  };

  const applyAdvancedExample = async (example: PptExample, options: PptDraftOptions): Promise<boolean> => {
    if (!remoteCatalog?.enabled) return false;
    const request = ++preparationRef.current;
    setBusy(true);
    try {
      const previous = await preparePptCreationDraft(
        remoteCatalog,
        example,
        options,
        () => mountedRef.current && preparationRef.current === request,
      );
      if (!previous) return false;
      setAdvancedState(undefined);
      setCoverSession(undefined);
      setAdvancedExample(null);
      onDemoDraftReady(options.prompt);
      return true;
    } finally {
      if (mountedRef.current && preparationRef.current === request) setBusy(false);
    }
  };

  const handleQuickImport = async (file: File) => {
    setBusy(true);
    setImportError('');
    try {
      const base64Data = await readPptxFileAsBase64(file);
      const name = file.name
        .replace(/\.pptx$/i, '')
        .replace(/[^\p{L}\p{N} _()+-]/gu, ' ')
        .trim()
        .slice(0, 70) || 'Template';
      const result = await library.run({
        action: TemplateAction.Save,
        name,
        scope: TemplateScope.Personal,
        base64Data,
      });
      const saved = result?.revisions.find(
        rev => rev.scope === TemplateScope.Personal
          && rev.active
          && rev.name.normalize().toLowerCase() === name.normalize().toLowerCase(),
      );
      if (saved && mountedRef.current) {
        primeTemplateCoverFromBase64(coverSessionKey, saved, base64Data);
        selectLibraryRevision(saved);
      }
    } catch {
      if (mountedRef.current) setImportError(t('pptLibraryError'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const renderRemoteGrid = (examples: PptExample[]) => (
    <div className="[container-type:inline-size]" data-ppt-example-gallery>
      <div className={PPT_GRID_CLASS}>
        {examples.map(example => {
          const isSelected = selectedDraftId === example.id;
          return (
            <div
              key={example.id}
              className="group relative min-w-0"
            >
              <button
                type="button"
                disabled={busy}
                data-ppt-example={example.id}
                title={example.title[language]}
                onClick={() => selectRemote(example)}
                className={`block w-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4 focus-visible:ring-offset-background disabled:opacity-60 ${
                  isSelected ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''
                }`}
              >
                {example.previews[0] && (
                  <RemoteCoverImage
                    url={example.previews[0].url}
                    alt=""
                    fallbackSeed={example.title[language]}
                  />
                )}
                <p className="mt-2 truncate px-0.5 text-xs font-medium leading-5 text-foreground">
                  {example.title[language]}
                </p>
              </button>
              <PeekIconButton
                label={t('pptPeekSample')}
                disabled={busy}
                onClick={() => {
                  if (remoteCatalog) setPeekTarget({ kind: 'remote', catalog: remoteCatalog, example });
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderBuiltinGrid = (examples: HomeShowcaseExample[]) => (
    <div className="[container-type:inline-size]" data-ppt-example-gallery>
      <div className={PPT_GRID_CLASS}>
        {examples.map(example => {
          const isSelected = selectedDraftId === example.id;
          return (
            <div
              key={example.id}
              className="group relative min-w-0"
            >
              <button
                type="button"
                disabled={busy}
                data-showcase-example={example.id}
                title={example.title[language]}
                onClick={() => selectBuiltin(example)}
                className={`block w-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4 focus-visible:ring-offset-background disabled:opacity-60 ${
                  isSelected ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''
                }`}
              >
                <ShowcaseCardThumbnail example={example} aspectClassName="aspect-video" />
                <p className="mt-2 truncate px-0.5 text-xs font-medium leading-5 text-foreground">
                  {example.title[language]}
                </p>
              </button>
              <PeekIconButton
                label={t('pptPeekSample')}
                disabled={busy}
                onClick={() => setPeekTarget({ kind: 'builtin', example })}
              />
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderMyTemplatesGrid = () => (
    <div className="space-y-3" data-ppt-my-templates>
      <div className="[container-type:inline-size]">
        <div className={PPT_GRID_CLASS}>
          {libraryTemplates.map(revision => {
            const isPinned = pinnedId === revision.id;
            const isSelected = selectedDraftId === revision.id;
            const menuOpen = cardMenuId === revision.id;
            const meta = [
              t('pptCreationPages').replace('{count}', String(revision.pages)),
              `v${revision.version}`,
              ...(revision.scope === TemplateScope.Team ? [t('pptLibraryTeam')] : []),
            ].join(' · ');
            return (
              <div key={revision.id} className="group relative min-w-0">
                <button
                  type="button"
                  disabled={busy || library.busy}
                  data-ppt-library-template={revision.id}
                  title={`${revision.name} · ${meta}`}
                  onClick={() => selectLibraryRevision(revision)}
                  className="block w-full rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4 focus-visible:ring-offset-background disabled:opacity-60"
                >
                  {/* Full-bleed cover matching the sample gallery: real first slide with crafted miniature fallback. */}
                  <div
                    className={`relative aspect-video w-full overflow-hidden rounded-2xl bg-surface-raised transition-shadow duration-200 ${
                      isSelected
                        ? 'ring-2 ring-primary ring-offset-2 ring-offset-background'
                        : 'group-hover:shadow-card'
                    }`}
                  >
                    <div className="h-full w-full transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none">
                      <PptLibraryTemplateThumb
                        revision={revision}
                        project={library.project}
                        size={TemplateCoverSize.Card}
                      />
                    </div>
                    {isPinned && (
                      <span className="absolute left-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-primary/95 px-2 py-0.5 text-[11px] font-medium leading-4 text-primary-foreground shadow-subtle ring-1 ring-inset ring-white/15 backdrop-blur-sm">
                        <MapPinIcon aria-hidden="true" className="h-3 w-3" />
                        {t('pptPinned')}
                      </span>
                    )}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-black/[0.08] transition-colors duration-200 group-hover:ring-black/[0.14] dark:ring-white/[0.11] dark:group-hover:ring-white/[0.2]"
                    />
                  </div>
                  <p className="mt-2 truncate px-0.5 text-xs font-medium leading-5 text-foreground">
                    {revision.name}
                  </p>
                  <p className="truncate px-0.5 text-[11px] leading-4 tabular-nums text-secondary">
                    {meta}
                  </p>
                </button>

                {/* Single overflow menu replaces the stacked hover buttons. */}
                <div ref={menuOpen ? cardMenuRef : undefined} className="absolute right-2 top-2">
                  <button
                    type="button"
                    disabled={busy || library.busy}
                    title={t('artifactActionsMenu')}
                    aria-label={t('artifactActionsMenu')}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={event => {
                      event.stopPropagation();
                      setCardMenuId(menuOpen ? null : revision.id);
                    }}
                    className={`flex h-7 w-7 items-center justify-center rounded-full bg-black/50 text-white shadow-subtle ring-1 ring-inset ring-white/15 backdrop-blur-md transition-all duration-150 hover:bg-black/70 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
                      menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <EllipsisHorizontalIcon aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
                  </button>
                  {menuOpen && (
                    <div
                      role="menu"
                      className="absolute right-0 top-full z-30 mt-1.5 w-44 overflow-hidden rounded-xl border border-border bg-surface p-1 text-xs shadow-modal"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={event => {
                          event.stopPropagation();
                          setCardMenuId(null);
                          setPeekTarget({ kind: 'library', revision, library });
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-surface-raised"
                      >
                        <EyeIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-secondary" />
                        {t('pptPeekSample')}
                      </button>
                      {library.project && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={event => {
                            event.stopPropagation();
                            setCardMenuId(null);
                            void library.run({
                              action: TemplateAction.Pin,
                              ...(isPinned ? {} : { id: revision.id }),
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-surface-raised"
                        >
                          <MapPinIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-secondary" />
                          {isPinned ? t('pptUnpin') : t('pptPinHere')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {library.available && (
            <div className="min-w-0">
              <button
                type="button"
                disabled={busy || library.busy}
                onClick={() => importInputRef.current?.click()}
                className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-foreground/[0.15] bg-surface-raised/40 px-3 text-xs font-medium text-secondary transition-colors hover:border-primary/50 hover:bg-primary-muted/30 hover:text-primary disabled:opacity-50"
              >
                <ArrowUpTrayIcon aria-hidden="true" className="h-5 w-5" />
                <span>{busy ? t('pptMyTemplatesImporting') : t('pptMyTemplatesImportCard')}</span>
              </button>
              <p className="mt-2 truncate px-0.5 text-xs leading-5 text-secondary">
                {t('pptMyTemplatesImportSub')}
              </p>
              <input
                ref={importInputRef}
                type="file"
                accept=".pptx"
                className="hidden"
                aria-label={t('pptMyTemplatesImportCard')}
                onChange={event => {
                  const next = event.target.files?.[0];
                  event.target.value = '';
                  if (next) void handleQuickImport(next);
                }}
              />
            </div>
          )}
        </div>
      </div>

      {libraryTemplates.length === 0 && !library.busy && (
        <p className="text-xs text-secondary">{t('pptMyTemplatesEmpty')}</p>
      )}
      {importError && (
        <p role="alert" className="text-xs text-destructive">{importError}</p>
      )}
    </div>
  );

  // Header-level secondary action, mirroring "Browse all" on the style tabs.
  const manageTemplatesButton = activeTab === PptShelfTab.MyTemplates && remoteCatalog?.enabled ? (
    <button
      type="button"
      onClick={openAdvancedLibrary}
      data-ppt-manage-templates
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
    >
      <Cog6ToothIcon aria-hidden="true" className="h-3.5 w-3.5" />
      {t('pptMyTemplatesManage')}
    </button>
  ) : null;

  const renderGallery = () => {
    if (activeTab === PptShelfTab.MyTemplates) return renderMyTemplatesGrid();
    if (remoteCatalog?.enabled) return renderRemoteGrid(remoteCatalog.examples);
    if (showBuiltin) return renderBuiltinGrid(getBuiltinShowcaseExamples(HomeShowcaseCategoryId.Pptx, activeTab));
    return <PptGallerySkeleton />;
  };

  return (
    <div data-ppt-creation-home className="w-full">
      {!embedded && (
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-hidden" role="group">
            {filterTabs.map(tab => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={selected}
                  data-ppt-filter={tab.id}
                  onClick={() => setSelectedTab(tab.id)}
                  onMouseEnter={tab.id === PptShelfTab.MyTemplates && libraryTemplates.length > 0 ? preloadTemplateSlideCover : undefined}
                  onFocus={tab.id === PptShelfTab.MyTemplates && libraryTemplates.length > 0 ? preloadTemplateSlideCover : undefined}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-surface-raised text-foreground'
                      : 'text-secondary hover:bg-surface-raised/60 hover:text-foreground'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs text-secondary">
            {manageTemplatesButton}
            {onCollapse && (
              <button
                type="button"
                onClick={onCollapse}
                aria-label={t('coworkQuickActionCollapse')}
                className="inline-flex items-center gap-0.5 rounded-lg px-2 py-1 transition-colors hover:bg-surface-raised hover:text-foreground"
              >
                {t('coworkQuickActionCollapse')}
                <ChevronUpIcon aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {embedded && filterTabs.length > 1 && (
        <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-hidden" role="group">
          {filterTabs.map(tab => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={selected}
                data-ppt-filter={tab.id}
                onClick={() => setSelectedTab(tab.id)}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-surface-raised text-foreground'
                    : 'text-secondary hover:bg-surface-raised/60 hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {manageTemplatesButton && <div className="shrink-0">{manageTemplatesButton}</div>}
        </div>
      )}

      {renderGallery()}

      {peekTarget && (
        <PptSamplePeekModal
          target={peekTarget}
          busy={busy}
          onClose={() => setPeekTarget(null)}
          onUseStyle={() => {
            if (peekTarget.kind === 'builtin') selectBuiltin(peekTarget.example);
            else if (peekTarget.kind === 'remote') selectRemote(peekTarget.example);
            else selectLibraryRevision(peekTarget.revision);
          }}
          onTryDemo={
            peekTarget.kind === 'builtin'
              ? () => { void tryBuiltinDemo(peekTarget.example); }
              : peekTarget.kind === 'remote'
                ? () => { void tryRemoteDemo(peekTarget.example); }
                : undefined
          }
          onOpenCover={
            peekTarget.kind === 'remote' && peekTarget.example.cover
              ? () => {
                setCoverExample(peekTarget.example);
                setPeekTarget(null);
              }
              : undefined
          }
        />
      )}

      {advancedExample && remoteCatalog?.enabled && (
        <PptExampleDialog
          key={`${remoteCatalog.version}:${advancedExample.id}:${coverSeed ? 'cover' : 'example'}`}
          catalog={remoteCatalog}
          example={advancedExample}
          coverSeed={coverSeed}
          initialState={coverSeed ? undefined : advancedState}
          backLabel={coverSeed ? t('pptCoverBackToCover') : undefined}
          onBack={coverSeed
            ? () => {
              setCoverExample(advancedExample);
              setAdvancedExample(null);
              setCoverSeed(undefined);
            }
            : undefined}
          onCover={state => {
            setAdvancedState(state);
            setCoverExample(advancedExample);
            setAdvancedExample(null);
            setCoverSeed(undefined);
          }}
          onClose={() => {
            preparationRef.current += 1;
            setAdvancedExample(null);
            setCoverSeed(undefined);
            setAdvancedState(undefined);
            setCoverSession(undefined);
            setBusy(false);
          }}
          onUse={applyAdvancedExample}
        />
      )}

      {coverExample && remoteCatalog?.enabled && (
        <PptCoverWizard
          key={`${owner}:${remoteCatalog.version}:${coverExample.id}`}
          catalog={remoteCatalog}
          example={coverExample}
          initialSession={coverSession}
          onBack={session => {
            setCoverSession(session);
            setAdvancedExample(coverExample);
            setCoverExample(null);
          }}
          onClose={() => {
            setCoverExample(null);
            setCoverSession(undefined);
            setAdvancedState(undefined);
          }}
          onContinue={(seed, session) => {
            setCoverSession(session);
            setCoverSeed(seed);
            setAdvancedExample(coverExample);
            setCoverExample(null);
          }}
        />
      )}
    </div>
  );
};

export default PptShowcaseShelf;
