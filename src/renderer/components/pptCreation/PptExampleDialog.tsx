import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpTrayIcon,
  ChevronDownIcon,
  ChevronUpIcon,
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
import { scenarioInstructions } from '../../../shared/pptCreation/scenarios';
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
import { DesignPreview, PptTemplatePicker, ScenarioPicker, type TemplateChoice, VersionPreview } from './PptTemplatePicker';
import { useRevisionFile, useTemplateLibrary } from './useTemplateLibrary';

const SLIDE_COUNT_PRESETS = [8, 10, 14] as const;

const inputClass = 'scrollbar-hidden min-h-10 w-full resize-none rounded-xl border border-border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-foreground/45 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50';

class InvalidStyle extends Error {}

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
  const [showFullPrompt, setShowFullPrompt] = useState(false);
  const [topic, setTopic] = useState(coverSeed ? `${coverSeed.fields.title}\n${coverSeed.fields.subtitle}` : (initialState?.topic ?? ''));
  const [audience, setAudience] = useState(coverSeed ? '' : (initialState?.audience ?? ''));
  const [preferredCount, setSlideCount] = useState(coverSeed ? example.slideCount : (initialState?.slideCount ?? example.slideCount));
  const [delivery, setDelivery] = useState<PptDelivery>(initialState?.delivery ?? PptDelivery.Auto);
  const entry = example.id === TemplateSelection.Entry;
  const [choice, setChoice] = useState<TemplateChoice>(initialState?.choice ?? {});
  const [workflow, setWorkflow] = useState<PptWorkflow>(coverSeed ? PptWorkflow.Generate : (initialState?.workflow ?? example.defaultWorkflow));
  const requested = workflow === PptWorkflow.Strict ? null : requestedSlideCount(topic);
  const slideCount = requested ?? preferredCount;
  const [preferences, setPreferences] = useState<PresentationPreferences>(initialState?.preferences ?? {});
  const [existingRoles, setExistingRoles] = useState<Record<string, MaterialRole>>(initialState?.existingRoles ?? {});
  const [files, setFiles] = useState<PptExampleDialogState['files']>(coverSeed ? [coverSeed.file] : (initialState?.files ?? []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const upload = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const draftAttachments = useSelector((state: RootState) => state.cowork.draftAttachments[PptCreation.HomeDraft]);
  const existing = draftAttachments ?? [];
  const materials = [...existing.map(file => ({ name: file.name, role: existingRoles[file.path] })), ...files];
  const editable = !coverSeed && workflow !== PptWorkflow.Strict && pptPathEnabled[PptPath.Template];
  const library = useTemplateLibrary(editable);
  const templateId = editable ? resolveTemplate(library.selection ?? initialState?.templateId, library.snapshot,
    workflow, materials, example.templateId ?? '') : '';
  const { revision, file: saved } = useRevisionFile(library, templateId);
  const selectedTemplate = catalog.templates.find(template => template.id === templateId);
  const locked = !!templateId || materials.some(f => f.role === MaterialRole.Template || f.role === MaterialRole.Original ||
    f.role === MaterialRole.Cover || f.role === MaterialRole.Current || isPptStyleFile(f.name));
  const picker = editable && <PptTemplatePicker key={library.key} library={library} catalog={catalog} id={templateId}
    selected={revision} read={readMaterial} expanded={entry && !revision} />;
  const showDelivery = pptPathEnabled[PptPath.New] && !coverSeed && !templateId && workflow !== PptWorkflow.Strict
    && slideCount <= NATIVE_SLIDE_LIMIT && ![...files, ...existing].some(file => file.name.toLowerCase().endsWith('.pptx'));
  const hasCustomInput = Boolean(entry || choice.role || templateId || topic.trim() || files.length > 0 || existing.length > 0 || coverSeed);
  const canSaveStyle = showDelivery && pptPathEnabled[PptPath.Template] && !materials.some(f => isPptStyleFile(f.name));

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => { mounted.current = false; previous?.focus(); };
  }, []);

  const addFiles = async (selected: File[]) => {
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
    const hasPpt = [...files, ...existing].some(file => file.name.toLowerCase().endsWith('.pptx'));
    const useUpload = templateId === TemplateSelection.Upload;
    if (!direct && (workflow === PptWorkflow.Strict || useUpload) && !hasPpt) {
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
        showDelivery && !hasPpt && example.slideCount <= NATIVE_SLIDE_LIMIT ? delivery : undefined)
      : buildPptCreationPrompt(example, {
        language,
        useDemo: false,
        topic,
        audience,
        slideCount,
        delivery: showDelivery ? delivery : undefined,
        workflow,
        templateName: selectedTemplate?.file.name ?? saved?.name,
        sourceDeck: false,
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
      const guide = scenarioInstructions(choice.role, choice.theme, locked, language);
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

  return (
    <Modal onClose={dismiss} onEscape={dismiss} className="non-draggable w-[min(1060px,94vw)] overflow-hidden rounded-3xl border border-border bg-surface shadow-modal">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ppt-example-title"
        data-ppt-example-dialog
        className="flex h-[min(760px,92vh)] flex-col overflow-hidden"
        onKeyDown={event => {
          if (event.key !== 'Tab') return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled):not([type=file]), textarea:not(:disabled), select:not(:disabled)'));
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first && last) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last && first) { event.preventDefault(); first.focus(); }
        }}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4 md:px-7">
          <div className="min-w-0">
            {onBack && backLabel ? (
              <button
                type="button"
                disabled={busy}
                onClick={onBack}
                className="group mb-1.5 inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-lg border border-border/80 bg-surface-raised/60 px-2.5 py-1 text-xs font-medium text-foreground/80 transition-colors hover:border-primary/40 hover:bg-primary-muted hover:text-primary disabled:opacity-40"
              >
                <ArrowLeftIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:-translate-x-0.5 motion-reduce:transition-none" />
                <span className="truncate">{backLabel}</span>
              </button>
            ) : (
              <p className="mb-1 text-xs font-medium text-primary">{t('pptStreamlinedBadge')}</p>
            )}
            <h2 id="ppt-example-title" className="text-lg font-semibold text-foreground">{example.title[language]}</h2>
            <p className="mt-0.5 max-w-3xl text-xs leading-5 text-foreground/70">
              {coverSeed ? t('pptCoverContinueHint') : example.description[language]}
            </p>
          </div>
          <button
            ref={close}
            type="button"
            disabled={busy}
            onClick={dismiss}
            aria-label={t('close')}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:opacity-40"
          >
            <XMarkIcon aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        <div className="scrollbar-hidden flex min-h-0 flex-1 flex-col overflow-y-auto md:grid md:grid-cols-[1.1fr_1fr] md:overflow-hidden">
          <div className="scrollbar-hidden min-h-0 min-w-0 shrink-0 bg-surface-raised/60 p-5 md:overflow-y-auto md:overscroll-contain md:p-6">
            {entry && <fieldset disabled={busy} className="mb-4">{picker}</fieldset>}
            {editable && !locked && <DesignPreview value={choice} />}
            {saved && revision ? <VersionPreview key={revision.id} library={library} selected={revision} data={saved.base64Data} /> : selectedTemplate ? <PptPreviewImage url={selectedTemplate.previewUrl}
              alt={selectedTemplate.title[language]} className="w-full rounded-lg border border-border" /> : !entry && (locked || !editable || !choice.role || !choice.theme) && <>
            <div data-ppt-example-preview className={coverSeed ? '' : 'md:flex md:h-full md:max-h-[calc(32vh+12rem)] md:flex-col'}>
              <div className="mb-3 flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-foreground/70">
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
                    className="flex min-h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
                  >
                    {t('pptCoverEntry')}
                    <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className={coverSeed ? '' : 'md:flex md:min-h-0 md:max-h-[32vh] md:flex-1 md:items-center md:justify-center'}>
                <PptPreviewImage
                  url={coverSeed ? `data:image/png;base64,${coverSeed.previewBase64}` : example.previews[slide].url}
                  alt={coverSeed ? coverSeed.fields.title : `${example.title[language]} · ${t('pptCreationPage').replace('{page}', String(example.previews[slide].slide))}`}
                  className={`mx-auto aspect-video max-h-[32vh] border border-border bg-surface shadow-card ${coverSeed ? '' : 'md:h-full md:max-h-full md:max-w-full'}`}
                />
              </div>
              {!coverSeed && (
                <div className="mt-3 flex shrink-0 gap-2" role="group" aria-label={t('pptCreationExamplePreview')}>
                  {example.previews.map((preview, index) => (
                    <button
                      type="button"
                      key={preview.slide}
                      onClick={() => setSlide(index)}
                      aria-pressed={slide === index}
                      aria-label={t('pptCreationPage').replace('{page}', String(preview.slide))}
                      className={`min-w-0 flex-1 rounded-xl border p-1.5 outline-none transition-colors ${
                        slide === index ? 'border-primary bg-primary-muted text-primary' : 'border-transparent text-foreground/65 hover:border-border hover:bg-surface'
                      }`}
                    >
                      <PptPreviewImage url={preview.url} alt="" className="aspect-video rounded-md" />
                      <span className="mt-1 block text-[11px] leading-4">
                        {t('pptCreationPage').replace('{page}', String(preview.slide))}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-foreground/70">
              <span className="rounded-md border border-border bg-surface px-2 py-0.5">
                {coverSeed ? t('pptCoverConfirmed') : t('pptCreationPages').replace('{count}', String(example.slideCount))}
              </span>
              <span>
                {t('pptCreationModel')}
                <span className="font-medium text-foreground">{modelPresetName(catalog.recommendedModelPreset)}</span>
              </span>
            </div>
            <p className="mt-3 text-[11px] leading-5 text-foreground/60">{t('pptCreationDemoHint')}</p>
            </>}
          </div>

          <div className="flex min-h-[24rem] min-w-0 shrink-0 flex-col border-t border-border p-5 md:min-h-0 md:border-l md:border-t-0 md:p-6">
            <div data-ppt-example-content className="scrollbar-hidden min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-0.5 pb-1">
              {editable && <fieldset disabled={busy}><ScenarioPicker value={choice} change={setChoice} constrained={locked} /></fieldset>}
              <label className="block text-xs font-semibold text-foreground">
                {t('pptCreationTopic')}
                <textarea
                  aria-label={t('pptCreationTopic')}
                  value={topic}
                  onChange={event => { setTopic(event.target.value); setError(''); }}
                  placeholder={t('pptCreationTopicPlaceholder')}
                  disabled={busy}
                  className={`${inputClass} mt-2 h-24 font-normal`}
                />
              </label>

              <div className="rounded-xl border border-border/80 bg-surface-raised/45 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-foreground">{t('pptCreationMaterials')}</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => upload.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:border-primary/40 hover:bg-primary-muted/60 disabled:opacity-50"
                  >
                    <ArrowUpTrayIcon aria-hidden="true" className="h-3.5 w-3.5" />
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
                {existing.length > 0 && (
                  <p className="mt-1.5 text-[11px] text-foreground/65">
                    {t('pptCreationExistingFiles').replace('{count}', String(existing.length))}
                  </p>
                )}
                {materials.map((file, index) => (
                  <div key={`${file.name}-${index}`} className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-surface pl-2.5 text-xs text-foreground/80">
                    <span className="min-w-0 truncate py-1.5">{file.name}</span>
                    {file !== coverSeed?.file && (
                      <select
                        className="ml-auto max-w-[48%] shrink-0 rounded-md border border-border bg-surface px-1.5 py-1"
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
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg hover:bg-destructive/10 hover:text-destructive"
                      >
                        <XMarkIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                <p className="mt-1.5 text-[11px] leading-4 text-foreground/60">{t('pptCreationFilesHint')}</p>
                {materials.some(file => pptImageType(file.name)) && (
                  <p className="mt-1 text-[11px] leading-4 text-foreground/70">{t('pptIllustrationHint')}</p>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <p className="mb-1.5 text-xs font-medium text-secondary">{t('pptCreationSlideCount')}</p>
                  {requested !== undefined && <p className="text-xs text-secondary">{t('pptCountFromBrief')}</p>}
                  {requested !== null && <div className="flex flex-wrap items-center gap-1.5">
                    {SLIDE_COUNT_PRESETS.map(preset => (
                      <button
                        key={preset}
                        type="button"
                        disabled={busy || requested !== undefined}
                        aria-pressed={slideCount === preset}
                        onClick={() => setSlideCount(preset)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          slideCount === preset
                            ? 'border-primary/45 bg-primary-muted/75 text-primary'
                            : 'border-border/80 bg-background text-foreground/80 hover:bg-surface-raised'
                        }`}
                      >
                        {t('pptStreamlinedPagesChip').replace('{count}', String(preset))}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={3}
                      max={40}
                      aria-label={t('pptCreationSlideCount')}
                      value={slideCount}
                      disabled={busy || requested !== undefined}
                      onChange={event => setSlideCount(Number(event.target.value))}
                      className="h-7 w-16 rounded-lg border border-border-input bg-background px-2 text-center text-xs text-foreground focus:border-primary focus:outline-none"
                    />
                  </div>}
                </div>

                <div>
                  <p className="mb-1.5 text-xs font-medium text-secondary">{t('pptCreationWorkflow')}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(coverSeed
                      ? [PptWorkflow.Generate, PptWorkflow.Outline]
                      : [PptWorkflow.Generate, PptWorkflow.Outline, PptWorkflow.Strict]
                    ).map(item => (
                      <button
                        key={item}
                        type="button"
                        disabled={busy}
                        aria-pressed={workflow === item}
                        onClick={() => setWorkflow(item)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          workflow === item
                            ? 'border-primary/45 bg-primary-muted/75 text-primary'
                            : 'border-border/80 bg-background text-foreground/80 hover:bg-surface-raised'
                        }`}
                      >
                        {t(item === PptWorkflow.Generate
                          ? 'pptCreationGenerate'
                          : item === PptWorkflow.Outline
                            ? 'pptCreationOutline'
                            : 'pptCreationStrict')}
                      </button>
                    ))}
                  </div>
                </div>

                {showDelivery && (
                  <fieldset>
                    <legend className="mb-1.5 text-xs font-medium text-secondary">{t('pptCreationDelivery')}</legend>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.values(PptDelivery).map(item => (
                        <button
                          key={item}
                          type="button"
                          disabled={busy}
                          aria-pressed={delivery === item}
                          onClick={() => setDelivery(item)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${delivery === item
                            ? 'border-primary/45 bg-primary-muted/75 text-primary'
                            : 'border-border/80 bg-background text-foreground/80 hover:bg-surface-raised'}`}
                        >
                          {t(item === PptDelivery.Auto ? 'pptCreationAuto' : item === PptDelivery.Talk ? 'pptCreationTalk' : 'pptCreationRead')}
                        </button>
                      ))}
                    </div>
                    {delivery !== PptDelivery.Auto && (
                      <p className="mt-1.5 text-[11px] leading-4 text-foreground/65">{t('pptCreationPilotHint')}</p>
                    )}
                  </fieldset>
                )}

                <details className="rounded-xl border border-border px-3 py-2.5 text-xs">
                  <summary className="cursor-pointer font-medium text-foreground/85">{t('pptMaterialMore')}</summary>
                  <fieldset className="mt-3 space-y-2.5" disabled={busy}>
                    <label className="block">{t('pptMaterialDecision')}
                      <input className={inputClass + ' mt-1 text-xs'} maxLength={240} value={preferences.decision ?? ''}
                        onChange={e => setPreferences({ ...preferences, decision: e.target.value })} />
                    </label>
                    <label className="block">{t('pptMaterialRequired')}
                      <textarea rows={3} className={inputClass + ' mt-1 text-xs'} maxLength={1500} value={preferences.required ?? ''}
                        onChange={e => setPreferences({ ...preferences, required: e.target.value })} />
                    </label>
                    {workflow !== PptWorkflow.Strict && <label className="flex items-center gap-2">
                      <input type="checkbox" checked={requested === undefined && !!preferences.flexible} disabled={requested !== undefined}
                        onChange={e => setPreferences({ ...preferences, flexible: e.target.checked })} />{t('pptMaterialFlexible')}
                    </label>}
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={!!preferences.pdf} onChange={e => setPreferences({ ...preferences, pdf: e.target.checked })} />{t('pptMaterialPdf')}
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={!!preferences.web} onChange={e => setPreferences({ ...preferences, web: e.target.checked })} />{t('pptMaterialWeb')}
                    </label>
                    {canSaveStyle && <label className="flex items-center gap-2">
                      <input type="checkbox" checked={!!preferences.saveStyle}
                        onChange={e => setPreferences({ ...preferences, saveStyle: e.target.checked })} />{t('pptStyleExport')}
                    </label>}
                    <p className="text-[11px] leading-4 text-foreground/60">{t('pptMaterialHint')}</p>
                  </fieldset>
                </details>
                {!entry && <fieldset disabled={busy}>{picker}</fieldset>}

                <div>
                  <button
                    type="button"
                    onClick={() => setShowFullPrompt(prev => !prev)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-secondary transition-colors hover:text-foreground"
                  >
                    {showFullPrompt ? t('pptStreamlinedHidePrompt') : t('pptStreamlinedCustomizePrompt')}
                    {showFullPrompt ? <ChevronUpIcon className="h-3.5 w-3.5" /> : <ChevronDownIcon className="h-3.5 w-3.5" />}
                  </button>
                  {showFullPrompt && (
                    <div className="mt-2 space-y-2">
                      <label className="block text-[11px] font-medium text-secondary">
                        {t('pptCreationAudience')}
                        <input
                          value={audience}
                          onChange={event => setAudience(event.target.value)}
                          disabled={busy}
                          className={`${inputClass} mt-1 h-8 py-1 text-xs`}
                        />
                      </label>
                      <textarea
                        aria-label={t('pptCreationPrompt')}
                        rows={4}
                        value={prompt}
                        onChange={event => { setPrompt(event.target.value); setPromptEdited(true); }}
                        disabled={busy}
                        className={`${inputClass} text-xs leading-5`}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div data-ppt-example-actions className="mt-4 shrink-0 space-y-2 border-t border-border/70 pt-3.5">
              {error && <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive">{error}</p>}
              <div className="flex flex-wrap gap-2">
                {coverSeed || hasCustomInput ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || library.busy || (requested === undefined && (!Number.isInteger(slideCount) || slideCount < 3 || slideCount > 40))}
                      onClick={() => void runSubmit(PptExampleMode.Guided)}
                      className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-action px-4 py-2.5 text-sm font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:opacity-50"
                    >
                      {busy ? t('pptCreationPreparing') : t(coverSeed ? 'pptCreationContinue' : entry ? 'pptPrepareDraft' : 'pptCreationFill')}
                      <ArrowRightIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    </button>
                    {!coverSeed && !entry && (
                      <button
                        type="button"
                        disabled={busy || !prompt.trim()}
                        onClick={() => void runSubmit(PptExampleMode.Direct)}
                        className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                      >
                        <SparklesIcon aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                        {t('pptStreamlinedTryDemo')}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy || !prompt.trim()}
                      onClick={() => void runSubmit(PptExampleMode.Direct)}
                      className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-action px-4 py-2.5 text-sm font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:opacity-50"
                    >
                      <SparklesIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                      {busy ? t('pptCreationPreparing') : t(promptEdited ? 'pptCreationFill' : 'pptStreamlinedTryDemo')}
                      <ArrowRightIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runSubmit(PptExampleMode.Guided)}
                      className="flex min-h-10 items-center justify-center rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                    >
                      {t('pptCreationFill')}
                    </button>
                  </>
                )}
              </div>
              <p className="text-[11px] leading-4 text-foreground/60">{t('pptCreationDraftHint')}</p>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
