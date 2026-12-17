import {
  AdjustmentsHorizontalIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpTrayIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DocumentTextIcon,
  FolderIcon,
  PlusIcon,
  RectangleStackIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { isPptStyleFile, matchesPptImage, NATIVE_SLIDE_LIMIT, PptDelivery, pptImageType, PptPath, pptPathEnabled, PptStyleFile } from '../../../shared/pptCreation/authoring';
import {
  PptAssetKind,
  type PptCatalog,
  PptCreation,
  PptCreationError,
  type PptExample,
  PptExampleMode,
  type PptPreparedFile,
  PptWorkflow,
} from '../../../shared/pptCreation/constants';
import { TemplateAction } from '../../../shared/pptCreation/library';
import {
  defaultMaterialRole, materialInstructions, MaterialRole, type MaterialUse, type PresentationPreferences, rolesForFile, validMaterialUses,
} from '../../../shared/pptCreation/materials';
import { scenarioInstructions, scenarios, visualStyles } from '../../../shared/pptCreation/scenarios';
import { i18nService } from '../../services/i18n';
import { modelPresetName } from '../../services/modelPresets';
import type { PptDraftOptions } from '../../services/pptCreationDraft';
import {
  buildCoverContinuationPrompt,
  buildPptCreationPrompt,
  buildPptDirectPrompt,
} from '../../services/pptCreationPrompt';
import { requestedSlideCount } from '../../services/pptSlideCount';
import { oneTimeUpload, resolveTemplate, TemplateSelection } from '../../services/pptTemplateSelection';
import type { RootState } from '../../store';
import Modal from '../common/Modal';
import type { PptCoverSeed } from './PptCoverWizard';
import { PptPreviewImage } from './PptExampleGallery';
import {
  DesignPreview,
  ScenarioInlineSelect,
  ScenarioPillGrid,
  StageTab,
  type TemplateChoice,
  TemplateLibraryStage,
  VersionPreview,
  VisualStyleCards,
} from './PptTemplatePicker';
import { useRevisionFile, useTemplateLibrary } from './useTemplateLibrary';

const SLIDE_COUNT_PRESETS = [8, 10, 14] as const;

const ExampleStageTab = {
  Sample: 'sample',
  Template: 'template',
} as const;
type ExampleStageTab = typeof ExampleStageTab[keyof typeof ExampleStageTab];

const inputClass = 'scrollbar-hidden min-h-9 w-full resize-none rounded-xl border border-border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-foreground/45 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50';

class InvalidStyle extends Error {}

function folderDisplayName(project: string): string {
  const normalized = project.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

async function readMaterial(file: File): Promise<PptPreparedFile> {
  if (isPptStyleFile(file.name)) {
    if (!pptPathEnabled[PptPath.Template] || !file.size || file.size > PptStyleFile.maxBytes) throw new InvalidStyle();
    try {
      const { parsePptStyle } = await import('../../../shared/pptCreation/style');
      const style = parsePptStyle(await file.text());
      // Only enums, colors, flags and geometry survive validation. Never forward arbitrary JSON.
      return { name: file.name, mimeType: PptStyleFile.mime, base64Data: btoa(JSON.stringify(style)) };
    } catch { throw new InvalidStyle(); }
  }
  const extension = file.name.split('.').pop()?.toLowerCase();
  const imageType = pptImageType(file.name);
  if (!file.size || file.size > PptCreation.MaxAssetBytes || (imageType
    ? !matchesPptImage(file.name, new Uint8Array(await file.slice(0, 8).arrayBuffer()))
    : !Object.values(PptAssetKind).includes(extension as PptAssetKind))) {
    throw new Error('Invalid PPT material');
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name, mimeType: imageType || file.type || 'application/octet-stream', base64Data: data };
}

export interface PptExampleDialogState {
  mode: PptExampleMode;
  slide: number;
  prompt: string;
  topic: string;
  audience: string;
  slideCount: number;
  delivery: PptDelivery;
  useDemo: boolean;
  templateId: string;
  workflow: PptWorkflow;
  files: (PptPreparedFile & MaterialUse)[];
  existingRoles?: Record<string, MaterialRole>;
  preferences?: PresentationPreferences;
  choice?: TemplateChoice;
}

export default function PptExampleDialog({ catalog, example, onClose, onUse, onCover, onBack, backLabel, coverSeed, initialState }: {
  catalog: PptCatalog; example: PptExample; onClose: () => void; onUse: (example: PptExample, options: PptDraftOptions) => Promise<boolean>;
  onCover?: (state: PptExampleDialogState) => void; onBack?: () => void; backLabel?: string;
  coverSeed?: PptCoverSeed; initialState?: PptExampleDialogState;
}) {
  const t = (key: string) => i18nService.t(key);
  const language = i18nService.getLanguage();
  const [slide, setSlide] = useState(() => Math.min(Math.max(initialState?.slide ?? 0, 0), Math.max(example.previews.length - 1, 0)));
  const [prompt, setPrompt] = useState(initialState?.prompt ?? example.prompt[language]);
  const [promptEdited, setPromptEdited] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [topic, setTopic] = useState(coverSeed ? `${coverSeed.fields.title}\n${coverSeed.fields.subtitle}` : (initialState?.topic ?? ''));
  const [audience, setAudience] = useState(coverSeed ? '' : (initialState?.audience ?? ''));
  const [preferredCount, setSlideCount] = useState(coverSeed ? example.slideCount : (initialState?.slideCount ?? example.slideCount));
  const [customCountOpen, setCustomCountOpen] = useState(() =>
    !SLIDE_COUNT_PRESETS.includes((coverSeed ? example.slideCount : (initialState?.slideCount ?? example.slideCount)) as 8 | 10 | 14),
  );
  const [delivery, setDelivery] = useState<PptDelivery>(initialState?.delivery ?? PptDelivery.Auto);
  const entry = example.id === TemplateSelection.Entry;
  const [choice, setChoice] = useState<TemplateChoice>(initialState?.choice ?? {});
  const [workflow, setWorkflow] = useState<PptWorkflow>(coverSeed ? PptWorkflow.Generate : (initialState?.workflow ?? example.defaultWorkflow));
  const requested = workflow === PptWorkflow.Strict ? null : requestedSlideCount(topic);
  const slideCount = requested ?? preferredCount;
  const [preferences, setPreferences] = useState<PresentationPreferences>(initialState?.preferences ?? {});
  const [existingRoles, setExistingRoles] = useState<Record<string, MaterialRole>>(initialState?.existingRoles ?? {});
  const [files, setFiles] = useState<PptExampleDialogState['files']>(coverSeed ? [coverSeed.file] : (initialState?.files ?? []));
  const [stageOverride, setStageOverride] = useState<StageTab | null>(null);
  const [exampleTab, setExampleTab] = useState<ExampleStageTab>(ExampleStageTab.Sample);
  const [importing, setImporting] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState<File | undefined>();
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const upload = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const draftAttachments = useSelector((state: RootState) => state.cowork.draftAttachments[PptCreation.HomeDraft]);
  const existing = draftAttachments ?? [];
  const materials = [...existing.map(file => ({ name: file.name, role: existingRoles[file.path] })), ...files];
  const hasAttachedPptx = [...files, ...existing].some(file => file.name.toLowerCase().endsWith('.pptx'));
  const editable = !coverSeed && workflow !== PptWorkflow.Strict && pptPathEnabled[PptPath.Template];
  const library = useTemplateLibrary(editable);
  const templateId = editable ? resolveTemplate(library.selection ?? initialState?.templateId, library.snapshot,
    workflow, materials, example.templateId ?? '') : '';
  const { revision, file: saved } = useRevisionFile(library, templateId);
  const selectedTemplate = catalog.templates.find(template => template.id === templateId);
  const locked = !!templateId || materials.some(f => f.role === MaterialRole.Template || f.role === MaterialRole.Original ||
    f.role === MaterialRole.Cover || f.role === MaterialRole.Current || isPptStyleFile(f.name));
  const showDelivery = pptPathEnabled[PptPath.New] && !coverSeed && !templateId && workflow !== PptWorkflow.Strict
    && slideCount <= NATIVE_SLIDE_LIMIT && !hasAttachedPptx;
  const hasCustomInput = Boolean(entry || choice.role || templateId || topic.trim() || files.length > 0 || existing.length > 0 || coverSeed);
  const canSaveStyle = showDelivery && pptPathEnabled[PptPath.Template] && !materials.some(f => isPptStyleFile(f.name));

  const activeStageTab: StageTab = stageOverride ?? (templateId ? StageTab.Template : StageTab.Design);
  const showInlineScenario = editable && (
    entry
      ? (activeStageTab === StageTab.Template || locked)
      : true
  );

  const advancedSetCount = [
    audience.trim(),
    preferences.decision?.trim(),
    preferences.required?.trim(),
    requested === undefined && preferences.flexible ? 'flexible' : '',
    preferences.pdf ? 'pdf' : '',
    preferences.web ? 'web' : '',
    canSaveStyle && preferences.saveStyle ? 'saveStyle' : '',
    promptEdited ? 'prompt' : '',
  ].filter(Boolean).length;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => { mounted.current = false; previous?.focus(); };
  }, []);

  const addFiles = async (selected: File[]) => {
    if (!selected.length) return;
    if (files.length + selected.length > PptCreation.MaxAttachments) { setError(t('pptCreationInvalidFile')); return; }
    setBusy(true); setError('');
    try {
      const prepared = await Promise.all(selected.map(readMaterial));
      if (mounted.current) setFiles(previous => [...previous, ...prepared]);
    } catch (e) { if (mounted.current) setError(t(e instanceof InvalidStyle ? 'pptStyleInvalid' : 'pptCreationInvalidFile')); }
    finally { if (mounted.current) setBusy(false); }
  };

  const runSubmit = async (submitMode: PptExampleMode) => {
    if (busy) return;
    const direct = submitMode === PptExampleMode.Direct;
    const useDemo = direct;
    if (!direct && templateId.startsWith(TemplateSelection.Library) && !saved) {
      setError(t('pptPinMissing'));
      return;
    }
    const activeFiles = saved ? [...files, { ...saved, role: MaterialRole.Template }] : files;
    const attachmentCount = existing.length + (direct ? 0 : activeFiles.length)
      + (useDemo ? example.materials.length : 0) + ((direct ? example.templateId : selectedTemplate?.id) ? 1 : 0);
    if (attachmentCount > PptCreation.MaxAttachments) { setError(t('pptCreationInvalidFile')); return; }
    if (!direct && !topic.trim() && !files.length && !existing.length) { setError(t('pptCreationNeedContent')); return; }
    const useUpload = templateId === TemplateSelection.Upload;
    if (!direct && (workflow === PptWorkflow.Strict || useUpload) && !hasAttachedPptx) {
      setError(t('pptCreationNeedPpt'));
      return;
    }
    const chosen = useUpload ? oneTimeUpload(materials) : saved ? [...materials, { name: saved.name, role: MaterialRole.Template }] : materials;
    if (!direct && (!chosen || !validMaterialUses(chosen, workflow, !!selectedTemplate, !!coverSeed, useUpload))) {
      setError(t('pptRoleConflict'));
      return;
    }
    if (!direct && !topic.trim() && chosen?.length && chosen.every(f => f.role === MaterialRole.Template || isPptStyleFile(f.name))) {
      setError(t('pptNoSlideData'));
      return;
    }
    let text = direct
      ? buildPptDirectPrompt(prompt, language, catalog.templates.find(template => template.id === example.templateId)?.file.name,
        showDelivery && !hasAttachedPptx && example.slideCount <= NATIVE_SLIDE_LIMIT ? delivery : undefined,
        promptEdited ? undefined : example)
      : buildPptCreationPrompt(example, {
        language,
        useDemo: false,
        topic,
        audience,
        slideCount,
        delivery: showDelivery ? delivery : undefined,
        workflow,
        templateName: selectedTemplate?.file.name ?? chosen?.find(file => file.role === MaterialRole.Template)?.name,
        templateId: selectedTemplate?.id,
        explicitScenario: Boolean(choice.role && editable),
        sourceDeck: chosen?.some(file => file.role === MaterialRole.Original || file.role === MaterialRole.Current),
      });
    if (coverSeed && files.includes(coverSeed.file)) {
      text = buildCoverContinuationPrompt(text, coverSeed.file.name, language);
    }
    if (!text) return;
    const instructions = direct
      ? materialInstructions([], { pdf: preferences.pdf, web: preferences.web,
        saveStyle: canSaveStyle && !example.templateId && example.slideCount <= NATIVE_SLIDE_LIMIT && preferences.saveStyle }, language, PptWorkflow.Generate)
      : materialInstructions(chosen!, {
        ...preferences, flexible: requested === undefined && preferences.flexible, saveStyle: canSaveStyle && preferences.saveStyle,
      }, language, workflow);
    if (instructions) text += '\n\n' + instructions;

    if (!direct && editable) {
      const guide = scenarioInstructions(choice.role, choice.style, locked, language);
      if (guide) text += '\n\n' + guide;
    }
    setBusy(true); setError('');
    try {
      if (!direct && saved && revision) {
        const fresh = await library.run({ action: TemplateAction.Read, scope: revision.scope, id: revision.id });
        if (!mounted.current) return;
        if (!fresh?.file || fresh.file.base64Data !== saved.base64Data) {
          setError(t('pptPinMissing'));
          return;
        }
      }
      const applied = await onUse(example, {
        prompt: text,
        project: library.project,
        mode: submitMode,
        workflow: direct ? PptWorkflow.Generate : workflow,
        useDemo,
        templateId: direct ? example.templateId : selectedTemplate?.id,
        files: direct ? [] : activeFiles,
        illustrationPaths: existing.filter(file => existingRoles[file.path] === MaterialRole.Illustration).map(file => file.path),
      });
      if (applied && !direct && revision) void library.run({ action: TemplateAction.Use, id: revision.id });
      if (mounted.current) {
        if (applied) onClose();
        else setError(t('pptCreationDraftChanged'));
      }
    } catch (failure) {
      console.warn('[PptCreation] Could not prepare draft:', failure);
      if (mounted.current) {
        setError(t(failure instanceof Error && failure.message === PptCreationError.ModelUnavailable ? 'pptCreationModelUnavailable' : 'pptCreationPrepareFailed'));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const dismiss = () => { if (!busy) onClose(); };

  const openImport = (dropped?: File) => {
    setPendingImportFile(dropped);
    setImporting(true);
    if (entry) setStageOverride(StageTab.Template);
    else setExampleTab(ExampleStageTab.Template);
  };

  const closeImport = () => {
    setImporting(false);
    setPendingImportFile(undefined);
  };

  const sourceLabel = workflow === PptWorkflow.Strict
    ? t('pptStrictModeTitle')
    : revision
      ? `${revision.name} v${revision.version}`
      : selectedTemplate
        ? selectedTemplate.title[language]
        : templateId === TemplateSelection.Upload
          ? t('pptOneTimeUploadCard')
          : '';
  const scenarioLabel = choice.role && workflow !== PptWorkflow.Strict ? scenarios[choice.role].title[language] : '';
  const styleLabel = choice.style && !locked ? visualStyles[choice.style][language] : '';
  const recipeLabel = (sourceLabel ? [sourceLabel, scenarioLabel] : [scenarioLabel, styleLabel]).filter(Boolean).join(' · ')
    || (entry ? t('pptRecipeAutoStyle') : example.title[language]);
  const recommendedModel = modelPresetName(catalog.recommendedModelPreset);

  const guidedDisabled = busy || library.busy || (requested === undefined && (!Number.isInteger(slideCount) || slideCount < 3 || slideCount > 40));

  const renderTemplateStage = () => (
    <TemplateLibraryStage
      library={library}
      catalog={catalog}
      id={templateId}
      selected={revision}
      savedData={saved?.base64Data}
      hasAttachedPptx={hasAttachedPptx}
      read={readMaterial}
      importing={importing}
      pendingImportFile={pendingImportFile}
      onStartImport={openImport}
      onCloseImport={closeImport}
    />
  );

  return (
    <Modal onClose={dismiss} onEscape={dismiss} className="non-draggable w-[min(1080px,94vw)] overflow-hidden rounded-3xl border border-border bg-surface shadow-modal">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ppt-example-title"
        data-ppt-example-dialog
        className="flex h-[min(760px,90vh)] flex-col overflow-hidden"
        onKeyDown={event => {
          if (event.key !== 'Tab') return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type=file]), textarea:not(:disabled), select:not(:disabled)'));
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first && last) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last && first) { event.preventDefault(); first.focus(); }
        }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-5 py-3.5 md:px-6">
          <div className="min-w-0">
            {onBack && backLabel && (
              <button
                type="button"
                disabled={busy}
                onClick={onBack}
                className="group mb-1 inline-flex min-h-6 max-w-full items-center gap-1 rounded-lg border border-border/80 bg-surface-raised/60 px-2 py-0.5 text-xs font-medium text-foreground/80 transition-colors hover:border-primary/40 hover:bg-primary-muted hover:text-primary disabled:opacity-40"
              >
                <ArrowLeftIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:-translate-x-0.5 motion-reduce:transition-none" />
                <span className="truncate">{backLabel}</span>
              </button>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="ppt-example-title" className="text-base font-semibold tracking-tight text-foreground md:text-lg">
                {entry ? t('pptDialogTitle') : example.title[language]}
              </h2>
              {(entry || library.available) && (
                <span
                  title={library.project || t('pptNoProject')}
                  className="inline-flex max-w-[260px] items-center gap-1.5 rounded-full border border-border/80 bg-surface-raised px-2.5 py-0.5 text-[11px] font-medium text-secondary"
                >
                  <FolderIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {library.project ? `${t('pptCurrentFolder')} · ${folderDisplayName(library.project)}` : t('pptUnboundFolder')}
                  </span>
                </span>
              )}
            </div>
            {!entry && (
              <p className="mt-0.5 line-clamp-1 max-w-2xl text-xs text-secondary">
                {coverSeed ? t('pptCoverContinueHint') : example.description[language]}
              </p>
            )}
          </div>
          <button
            ref={close}
            type="button"
            disabled={busy}
            onClick={dismiss}
            aria-label={t('close')}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-40"
          >
            <XMarkIcon aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        {/* Main Studio Split */}
        <div className="scrollbar-hidden flex min-h-0 flex-1 flex-col overflow-y-auto md:grid md:grid-cols-[48fr_52fr] md:overflow-hidden">
          {/* Left Pane: Visual & Template Stage */}
          <div className="scrollbar-hidden min-h-0 min-w-0 shrink-0 bg-surface-raised/55 p-5 md:overflow-y-auto md:overscroll-contain md:p-6">
            {workflow === PptWorkflow.Strict ? (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-2xl border border-border/80 bg-surface p-6 text-center shadow-card">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-primary-muted text-primary">
                  <DocumentTextIcon aria-hidden="true" className="h-6 w-6" />
                </div>
                <p className="text-sm font-semibold text-foreground">{t('pptStrictModeTitle')}</p>
                <p className="mt-1.5 max-w-xs text-xs leading-5 text-secondary">{t('pptStrictModeDesc')}</p>
                <div className={`mt-4 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                  hasAttachedPptx
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                }`}>
                  {t(hasAttachedPptx ? 'pptStrictModeReady' : 'pptStrictModeNeedPpt')}
                </div>
                {!hasAttachedPptx && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => upload.current?.click()}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
                  >
                    <ArrowUpTrayIcon aria-hidden="true" className="h-3.5 w-3.5" />
                    {t('pptUploadDeckBtn')}
                  </button>
                )}
              </div>
            ) : entry ? (
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-xl border border-border/80 bg-surface-raised p-0.5">
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={activeStageTab === StageTab.Design}
                      onClick={() => {
                        setImporting(false);
                        setStageOverride(StageTab.Design);
                        if (templateId) library.select('');
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all disabled:opacity-50 ${
                        activeStageTab === StageTab.Design
                          ? 'bg-surface text-foreground shadow-subtle'
                          : 'text-secondary hover:text-foreground'
                      }`}
                    >
                      <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      {t('pptStageDesignTab')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={activeStageTab === StageTab.Template}
                      onClick={() => {
                        setImporting(false);
                        setStageOverride(StageTab.Template);
                      }}
                      className={`relative inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all disabled:opacity-50 ${
                        activeStageTab === StageTab.Template
                          ? 'bg-surface text-foreground shadow-subtle'
                          : 'text-secondary hover:text-foreground'
                      }`}
                    >
                      <RectangleStackIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      {t('pptStageTemplateTab')}
                      {Boolean(templateId || library.snapshot?.pinned) && (
                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </button>
                  </div>
                  {library.available && (
                    <button
                      type="button"
                      disabled={busy || library.busy}
                      onClick={() => (importing ? closeImport() : openImport())}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                        importing
                          ? 'border-primary/40 bg-primary-muted/60 text-primary'
                          : 'border-border bg-surface text-foreground/85 hover:border-primary/40 hover:text-primary'
                      }`}
                    >
                      <PlusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      {t('pptImportBtn')}
                    </button>
                  )}
                </div>

                {activeStageTab === StageTab.Design ? (
                  <div className="space-y-3.5">
                    <DesignPreview value={choice} />
                    <ScenarioPillGrid value={choice} change={setChoice} disabled={busy} />
                    <VisualStyleCards value={choice} change={setChoice} disabled={busy} />
                  </div>
                ) : (
                  renderTemplateStage()
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {editable && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex rounded-xl border border-border/80 bg-surface-raised p-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={exampleTab === ExampleStageTab.Sample}
                        onClick={() => {
                          setImporting(false);
                          setExampleTab(ExampleStageTab.Sample);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all disabled:opacity-50 ${
                          exampleTab === ExampleStageTab.Sample
                            ? 'bg-surface text-foreground shadow-subtle'
                            : 'text-secondary hover:text-foreground'
                        }`}
                      >
                        <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        {t('pptStageSampleTab')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={exampleTab === ExampleStageTab.Template}
                        onClick={() => {
                          setImporting(false);
                          setExampleTab(ExampleStageTab.Template);
                        }}
                        className={`relative inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all disabled:opacity-50 ${
                          exampleTab === ExampleStageTab.Template
                            ? 'bg-surface text-foreground shadow-subtle'
                            : 'text-secondary hover:text-foreground'
                        }`}
                      >
                        <RectangleStackIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        {t('pptStageTemplateTab')}
                        {Boolean(templateId) && (
                          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-primary" />
                        )}
                      </button>
                    </div>
                    {library.available && (
                      <button
                        type="button"
                        disabled={busy || library.busy}
                        onClick={() => (importing ? closeImport() : openImport())}
                        className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-foreground/85 transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
                      >
                        <PlusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        {t('pptImportBtn')}
                      </button>
                    )}
                  </div>
                )}

                {editable && exampleTab === ExampleStageTab.Template ? (
                  renderTemplateStage()
                ) : saved && revision ? (
                  <VersionPreview key={revision.id} library={library} selected={revision} data={saved.base64Data} />
                ) : selectedTemplate ? (
                  <PptPreviewImage
                    url={selectedTemplate.previewUrl}
                    alt={selectedTemplate.title[language]}
                    className="aspect-video w-full rounded-2xl border border-border/80 bg-surface shadow-card"
                  />
                ) : (
                  <>
                    <div data-ppt-example-preview className={coverSeed ? '' : 'md:flex md:flex-col'}>
                      <div className="mb-2.5 flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-foreground/75">
                          {t(coverSeed ? 'pptCoverConfirmed' : 'pptCreationExamplePreview')}
                        </p>
                        {example.cover && onCover && !coverSeed && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onCover({
                              mode: PptExampleMode.Guided,
                              slide,
                              prompt,
                              topic,
                              audience,
                              slideCount,
                              delivery,
                              useDemo: false,
                              templateId,
                              choice,
                              workflow,
                              preferences,
                              existingRoles,
                              files,
                            })}
                            className="flex min-h-7 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
                          >
                            {t('pptCoverEntry')}
                            <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <PptPreviewImage
                        url={coverSeed ? `data:image/png;base64,${coverSeed.previewBase64}` : example.previews[slide].url}
                        alt={coverSeed ? coverSeed.fields.title : `${example.title[language]} · ${t('pptCreationPage').replace('{page}', String(example.previews[slide].slide))}`}
                        className="mx-auto aspect-video w-full rounded-2xl border border-border/80 bg-surface shadow-card"
                      />
                      {!coverSeed && example.previews.length > 1 && (
                        <div className="mt-3 flex shrink-0 gap-2" role="group" aria-label={t('pptCreationExamplePreview')}>
                          {example.previews.map((preview, index) => (
                            <button
                              type="button"
                              key={preview.slide}
                              onClick={() => setSlide(index)}
                              aria-pressed={slide === index}
                              aria-label={t('pptCreationPage').replace('{page}', String(preview.slide))}
                              className={`min-w-0 flex-1 rounded-xl border p-1 outline-none transition-colors ${
                                slide === index
                                  ? 'border-primary bg-primary-muted/70 text-primary'
                                  : 'border-transparent text-foreground/65 hover:border-border hover:bg-surface'
                              }`}
                            >
                              <PptPreviewImage url={preview.url} alt="" className="aspect-video rounded-md" />
                              <span className="mt-1 block text-[10px] leading-4">
                                {t('pptCreationPage').replace('{page}', String(preview.slide))}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <p className="text-[11px] leading-5 text-secondary">{t('pptCreationDemoHint')}</p>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Pane: Content Brief & Compact Controls */}
          <div className="scrollbar-hidden flex min-h-[24rem] min-w-0 shrink-0 flex-col border-t border-border bg-surface p-5 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:border-l md:border-t-0 md:p-6">
            <div data-ppt-example-content className="space-y-4">
              {/* Unified Hero Composer Card (Topic + Integrated Attachment Dock) */}
              <div>
                <label htmlFor="ppt-topic-textarea" className="mb-2 block text-xs font-semibold text-foreground">
                  {t('pptCreationTopic')}
                </label>
                <div
                  onDragOver={event => {
                    if (busy) return;
                    event.preventDefault();
                    setComposerDragOver(true);
                  }}
                  onDragLeave={() => setComposerDragOver(false)}
                  onDrop={event => {
                    event.preventDefault();
                    setComposerDragOver(false);
                    if (busy) return;
                    const dropped = Array.from(event.dataTransfer.files ?? []);
                    if (dropped.length) void addFiles(dropped);
                  }}
                  className={`overflow-hidden rounded-2xl border bg-background shadow-composer transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15 ${
                    composerDragOver ? 'border-primary bg-primary-muted/20' : 'border-border-input'
                  }`}
                >
                  <textarea
                    id="ppt-topic-textarea"
                    aria-label={t('pptCreationTopic')}
                    value={topic}
                    onChange={event => { setTopic(event.target.value); setError(''); }}
                    onKeyDown={event => {
                      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !guidedDisabled) {
                        event.preventDefault();
                        void runSubmit(PptExampleMode.Guided);
                      }
                    }}
                    placeholder={t('pptCreationTopicPlaceholder')}
                    disabled={busy}
                    className="scrollbar-hidden h-28 w-full resize-none bg-transparent px-3.5 pb-2 pt-3 text-sm leading-6 text-foreground placeholder:text-foreground/45 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 md:h-32"
                  />

                  {/* Integrated Attachment Dock */}
                  <div className="border-t border-border/70 bg-surface-raised/35 px-3 py-2.5">
                    {existing.length > 0 && (
                      <p className="mb-1.5 text-[11px] text-secondary">
                        {t('pptCreationExistingFiles').replace('{count}', String(existing.length))}
                      </p>
                    )}

                    {materials.length > 0 && (
                      <div className="mb-2 space-y-1.5">
                        {materials.map((file, index) => (
                          <div
                            key={`${file.name}-${index}`}
                            className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface px-2.5 py-1 text-xs text-foreground/85"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <DocumentTextIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
                              <span className="truncate font-medium">{file.name}</span>
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {file !== coverSeed?.file && (
                                <select
                                  className="max-w-[140px] rounded-lg border border-border/80 bg-surface-raised/60 px-2 py-0.5 text-[11px] text-foreground focus:border-primary focus:outline-none"
                                  disabled={busy || isPptStyleFile(file.name)}
                                  aria-label={t('pptMaterialRole').replace('{name}', file.name)}
                                  value={file.role ?? defaultMaterialRole(file.name)}
                                  onChange={event => {
                                    const role = event.target.value as MaterialRole;
                                    if (index < existing.length) setExistingRoles(prev => ({ ...prev, [existing[index].path]: role }));
                                    else setFiles(items => items.map((item, i) => i === index - existing.length ? { ...item, role } : item));
                                    setError('');
                                  }}
                                >
                                  {rolesForFile(file.name).filter(role => role !== MaterialRole.Illustration
                                    || (!existing[index]?.imageEdit && !existing[index]?.path.startsWith('inline:')))
                                    .map(role => <option key={role} value={role}>{t('pptMaterialRole_' + role)}</option>)}
                                </select>
                              )}
                              {index >= existing.length && file !== coverSeed?.file && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={t('pptCreationRemoveFile').replace('{name}', file.name)}
                                  onClick={() => setFiles(items => items.filter((_, position) => position !== index - existing.length))}
                                  className="flex h-6 w-6 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <XMarkIcon aria-hidden="true" className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <p
                        title={t('pptCreationFilesHint')}
                        className="min-w-0 truncate text-[11px] text-secondary"
                      >
                        {composerDragOver ? t('pptComposerDropActive') : t('pptComposerDropHint')}
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => upload.current?.click()}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary-muted/50 hover:text-primary disabled:opacity-50"
                      >
                        <PlusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        {t('pptCreationAddFiles')}
                      </button>
                      <input
                        ref={upload}
                        type="file"
                        multiple
                        accept={'.pptx,.docx,.xlsx,.pdf,.txt,.csv,.md,.jpg,.jpeg,.png' + (pptPathEnabled[PptPath.Template] ? ',' + PptStyleFile.suffix : '')}
                        className="hidden"
                        aria-label={t('pptCreationAddFiles')}
                        onChange={event => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}
                      />
                    </div>
                    {materials.some(file => pptImageType(file.name)) && (
                      <p className="mt-1.5 text-[11px] leading-4 text-secondary">{t('pptIllustrationHint')}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Optional Narrative Scenario Row when in Template or Example mode */}
              {showInlineScenario && (
                <ScenarioInlineSelect value={choice} change={setChoice} disabled={busy} />
              )}

              {/* Compact 3-Row Parameter Controls */}
              <div className="space-y-3">
                {/* Row 1: Target Slide Count */}
                {requested !== null && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="w-16 shrink-0 text-xs font-medium text-secondary">
                      {t('pptSlideCountTarget')}
                    </span>
                    {requested !== undefined ? (
                      <p className="min-w-0 flex-1 text-right text-xs text-secondary">
                        {t('pptCountFromBrief')}
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {SLIDE_COUNT_PRESETS.map(preset => {
                          const active = !customCountOpen && slideCount === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              disabled={busy}
                              aria-pressed={active}
                              onClick={() => {
                                setCustomCountOpen(false);
                                setSlideCount(preset);
                              }}
                              className={`h-8 rounded-xl border px-3 text-xs font-medium transition-colors disabled:opacity-50 ${
                                active
                                  ? 'border-primary bg-primary text-white shadow-subtle'
                                  : 'border-border/80 bg-surface text-foreground/85 hover:border-primary/40 hover:bg-surface-raised'
                              }`}
                            >
                              {t('pptStreamlinedPagesChip').replace('{count}', String(preset))}
                            </button>
                          );
                        })}
                        {customCountOpen ? (
                          <div className="inline-flex h-8 items-center gap-1 rounded-xl border border-primary bg-primary-muted/40 px-2">
                            <input
                              type="number"
                              min={3}
                              max={40}
                              aria-label={t('pptCreationSlideCount')}
                              value={slideCount}
                              disabled={busy}
                              onChange={event => setSlideCount(Number(event.target.value))}
                              className="w-12 bg-transparent text-center text-xs font-medium text-primary focus:outline-none"
                            />
                            <span className="text-[11px] text-primary/80">
                              {t('pptStreamlinedPagesChip').replace('{count}', '').trim()}
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={false}
                            onClick={() => setCustomCountOpen(true)}
                            className="h-8 rounded-xl border border-border/80 bg-surface px-3 text-xs font-medium text-foreground/80 transition-colors hover:border-primary/40 hover:bg-surface-raised disabled:opacity-50"
                          >
                            {t('pptSlideCountCustom')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Row 2: Workflow */}
                <div className="flex items-center justify-between gap-3">
                  <span className="w-16 shrink-0 text-xs font-medium text-secondary">
                    {t('pptCreationWorkflow')}
                  </span>
                  <div className={`grid flex-1 rounded-xl border border-border/80 bg-surface-raised/70 p-0.5 ${
                    coverSeed ? 'grid-cols-2' : 'grid-cols-3'
                  }`}>
                    {(coverSeed
                      ? [PptWorkflow.Generate, PptWorkflow.Outline]
                      : [PptWorkflow.Generate, PptWorkflow.Outline, PptWorkflow.Strict]
                    ).map(item => {
                      const active = workflow === item;
                      const labelKey = item === PptWorkflow.Generate
                        ? 'pptCreationGenerate'
                        : item === PptWorkflow.Outline
                          ? 'pptWorkflowOutlineShort'
                          : 'pptWorkflowStrictShort';
                      const hintKey = item === PptWorkflow.Outline
                        ? 'pptCreationOutlineHint'
                        : item === PptWorkflow.Strict
                          ? 'pptCreationStrictHint'
                          : undefined;
                      return (
                        <button
                          key={item}
                          type="button"
                          disabled={busy}
                          aria-pressed={active}
                          title={hintKey ? t(hintKey) : undefined}
                          onClick={() => setWorkflow(item)}
                          className={`h-7 truncate rounded-lg px-2 text-xs font-medium transition-all disabled:opacity-50 ${
                            active
                              ? 'bg-surface text-foreground shadow-subtle'
                              : 'text-secondary hover:text-foreground'
                          }`}
                        >
                          {t(labelKey)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 3: Content Density (formerly Delivery / Use case) */}
                {showDelivery && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="w-16 shrink-0 text-xs font-medium text-secondary">
                        {t('pptDeliveryDensity')}
                      </span>
                      <div role="group" aria-label={t('pptDeliveryDensity')} className="grid flex-1 grid-cols-3 rounded-xl border border-border/80 bg-surface-raised/70 p-0.5">
                        {Object.values(PptDelivery).map(item => {
                          const active = delivery === item;
                          const labelKey = item === PptDelivery.Auto
                            ? 'pptDeliveryAuto'
                            : item === PptDelivery.Talk
                              ? 'pptDeliveryTalk'
                              : 'pptDeliveryRead';
                          return (
                            <button
                              key={item}
                              type="button"
                              disabled={busy}
                              aria-pressed={active}
                              onClick={() => setDelivery(item)}
                              className={`h-7 truncate rounded-lg px-2 text-xs font-medium transition-all disabled:opacity-50 ${
                                active
                                  ? 'bg-surface text-foreground shadow-subtle'
                                  : 'text-secondary hover:text-foreground'
                              }`}
                            >
                              {t(labelKey)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {delivery !== PptDelivery.Auto && (
                      <p className="pl-[76px] text-[11px] leading-4 text-secondary">
                        {t('pptCreationPilotHint')}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Unified Collapsible Drawer: Advanced Preferences & Full Prompt */}
              <div className="rounded-xl border border-border/80 bg-surface-raised/25">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen(prev => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-medium text-foreground/85 transition-colors hover:text-foreground"
                >
                  <span className="inline-flex items-center gap-2">
                    <AdjustmentsHorizontalIcon aria-hidden="true" className="h-4 w-4 text-secondary" />
                    <span>{t('pptAdvancedDrawerTitle')}</span>
                    {advancedSetCount > 0 && (
                      <span className="rounded-full bg-primary-muted px-2 py-0.5 text-[10px] font-medium text-primary">
                        {t('pptAdvancedCountBadge').replace('{count}', String(advancedSetCount))}
                      </span>
                    )}
                  </span>
                  {advancedOpen
                    ? <ChevronUpIcon aria-hidden="true" className="h-4 w-4 text-secondary" />
                    : <ChevronDownIcon aria-hidden="true" className="h-4 w-4 text-secondary" />}
                </button>

                {advancedOpen && (
                  <fieldset disabled={busy} className="space-y-3 border-t border-border/70 px-3.5 py-3 text-xs">
                    <div className="space-y-2.5">
                      <p className="text-[11px] font-semibold text-secondary">{t('pptAdvancedSectionContent')}</p>
                      <label className="block text-foreground/85">
                        {t('pptCreationAudience')}
                        <input
                          value={audience}
                          onChange={event => setAudience(event.target.value)}
                          className={`${inputClass} mt-1`}
                        />
                      </label>
                      <label className="block text-foreground/85">
                        {t('pptMaterialDecision')}
                        <input
                          maxLength={240}
                          value={preferences.decision ?? ''}
                          onChange={e => setPreferences({ ...preferences, decision: e.target.value })}
                          className={`${inputClass} mt-1`}
                        />
                      </label>
                      <label className="block text-foreground/85">
                        {t('pptMaterialRequired')}
                        <textarea
                          rows={2}
                          maxLength={1500}
                          value={preferences.required ?? ''}
                          onChange={e => setPreferences({ ...preferences, required: e.target.value })}
                          className={`${inputClass} mt-1`}
                        />
                      </label>
                    </div>

                    <div className="space-y-2 border-t border-border/60 pt-2.5">
                      <p className="text-[11px] font-semibold text-secondary">{t('pptAdvancedSectionOutput')}</p>
                      {workflow !== PptWorkflow.Strict && (
                        <label className="flex items-center gap-2 text-foreground/85">
                          <input
                            type="checkbox"
                            checked={requested === undefined && !!preferences.flexible}
                            disabled={requested !== undefined}
                            onChange={e => setPreferences({ ...preferences, flexible: e.target.checked })}
                          />
                          {t('pptMaterialFlexible')}
                        </label>
                      )}
                      <label className="flex items-center gap-2 text-foreground/85">
                        <input
                          type="checkbox"
                          checked={!!preferences.pdf}
                          onChange={e => setPreferences({ ...preferences, pdf: e.target.checked })}
                        />
                        {t('pptMaterialPdf')}
                      </label>
                      <label className="flex items-center gap-2 text-foreground/85">
                        <input
                          type="checkbox"
                          checked={!!preferences.web}
                          onChange={e => setPreferences({ ...preferences, web: e.target.checked })}
                        />
                        {t('pptMaterialWeb')}
                      </label>
                      {canSaveStyle && (
                        <label className="flex items-center gap-2 text-foreground/85">
                          <input
                            type="checkbox"
                            checked={!!preferences.saveStyle}
                            onChange={e => setPreferences({ ...preferences, saveStyle: e.target.checked })}
                          />
                          {t('pptStyleExport')}
                        </label>
                      )}
                      <p className="text-[11px] leading-4 text-secondary">{t('pptMaterialHint')}</p>
                    </div>

                    <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                      <p className="text-[11px] font-semibold text-secondary">{t('pptAdvancedSectionPrompt')}</p>
                      <textarea
                        aria-label={t('pptCreationPrompt')}
                        rows={3}
                        value={prompt}
                        onChange={event => { setPrompt(event.target.value); setPromptEdited(true); }}
                        className={`${inputClass} leading-5`}
                      />
                    </div>
                  </fieldset>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Full-Width Sticky Recipe Footer */}
        <div data-ppt-example-actions className="shrink-0 border-t border-border bg-surface px-5 py-3 md:px-6">
          {error && (
            <p role="alert" className="mb-2.5 rounded-xl bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex min-w-0 flex-1 items-center gap-2 text-xs text-secondary">
              <span className="truncate font-medium text-foreground">{recipeLabel}</span>
              {recommendedModel && (
                <span className="hidden shrink-0 items-center gap-2 lg:inline-flex">
                  <span aria-hidden="true" className="text-border">·</span>
                  <span>{t('pptCreationModel')}{recommendedModel}</span>
                </span>
              )}
            </p>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {coverSeed || hasCustomInput ? (
                <>
                  {!coverSeed && !entry && (
                    <button
                      type="button"
                      disabled={busy || !prompt.trim()}
                      onClick={() => void runSubmit(PptExampleMode.Direct)}
                      className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                    >
                      <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                      {t('pptStreamlinedTryDemo')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={guidedDisabled}
                    title={t('pptShortcutHint')}
                    onClick={() => void runSubmit(PptExampleMode.Guided)}
                    className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-action px-5 py-2 text-sm font-medium text-action-foreground shadow-subtle transition-colors hover:bg-action-hover disabled:opacity-50"
                  >
                    {busy ? t('pptCreationPreparing') : t(coverSeed ? 'pptCreationContinue' : entry ? 'pptPrepareDraft' : 'pptCreationFill')}
                    <ArrowRightIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runSubmit(PptExampleMode.Guided)}
                    className="flex min-h-10 items-center justify-center rounded-xl border border-border bg-surface px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                  >
                    {t('pptCreationFill')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !prompt.trim()}
                    onClick={() => void runSubmit(PptExampleMode.Direct)}
                    className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-action px-5 py-2 text-sm font-medium text-action-foreground shadow-subtle transition-colors hover:bg-action-hover disabled:opacity-50"
                  >
                    <SparklesIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    {busy ? t('pptCreationPreparing') : t(promptEdited ? 'pptCreationFill' : 'pptStreamlinedTryDemo')}
                    <ArrowRightIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
