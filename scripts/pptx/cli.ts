import { extname } from 'node:path';
import { parseArgs } from 'node:util';

import { readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { previewSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import { ReviewStatus } from '../../src/renderer/services/office/slides/slidesReview';
import { PptPath, PptStyleFile, requirePptPath } from '../../src/shared/pptCreation/authoring';
import { validMetricKey, validMetricNumber } from '../../src/shared/pptCreation/metrics';
import { applyBrand } from './brand';
import { contactSheet, visualWorkspace } from './contact';
import { cleanTemplateCopy, finalizeCandidate, inspectDelivery, requireDelivery, workDirectory } from './delivery';
import { suggestSequence } from './direction';
import { verifyImageRights } from './evidence';
import { galleryEdge, imageBudget, normalizeIllustration, publishNew, publishStyle } from './files';
import { JobInputs, type PresentationJob, prepareJob } from './jobs';
import type { Illustration } from './layout';
import { createPresentation } from './nativeDeck';
import { openPresentation } from './nativePackage';
import { Kind, preparePlan, Theme } from './plan';
import { previewFailures, previewPresentation } from './preview';
import { expandRecipe } from './recipes';
import { proofStage, type ReflowPlan, reflowPlan } from './reflow';
import { restoreLinks } from './relink';
import { RevisionAction, revisionCommand, sha256 } from './revisions';
import { reviseImage } from './reviseImage';
import { type Origin, type SourceFile, TableFormat } from './sources';
import { applyStyle, exportStyle } from './style';
import { bindTemplate, prepareTemplate } from './template';
import { templateBrief } from './templateBrief';
import { inspectTemplate } from './templateInventory';
import { reviseMetric, testNativeEdits } from './verify';

const Action = { Work: 'work', Contact: 'contact', Draft: 'draft', Deliver: 'deliver', Inspect: 'inspect', Style: 'style', Create: 'create', Proof: 'proof', Relink: 'relink', Check: 'check', Changes: 'changes', Update: 'update', ReplaceImage: 'replace-image' } as const;
const usage = 'Use work DIRECTORY [--template TEMPLATE] [--pages N --source KEY=FILE --asset KEY=FILE --theme story|lesson|brief], draft PLAN FOLDER, deliver CANDIDATE NEW_FILE --sha256 DIGEST. '
  + 'For visual stories use work DIRECTORY --visual, contact FOLDER IMAGE [IMAGE ...], then draft PLAN FOLDER --asset KEY=FILE or draft NEW.pptx FOLDER --fresh. '
  + 'Check in memory with check FILE [--content | --read-page N] [--visual]. Keep all working files. '
  + 'See native.md for inspect, style, proof, create, merge, repair, relink, changes, update and replace-image.';

const numeric = (s: string) => {
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(s) || !validMetricNumber(Number(s))) throw new Error('Expected a finite decimal.');
  return Number(s);
};

async function readDocuments(inputs: JobInputs, sources: string[] = []) {
  const documents = new Map<string, Uint8Array>();
  for (const value of sources) {
    const split = value.indexOf('='), key = value.slice(0, split), file = value.slice(split + 1);
    if (split <= 0 || !validMetricKey(key) || !/\.(txt|md)$/i.test(file) || documents.has(key) || documents.size >= 10) {
      throw new Error('Supply each named UTF-8 text document with --source KEY=FILE.');
    }
    documents.set(key, await inputs.read(file, 2 * 1024 * 1024));
  }
  return documents;
}

async function readImages(inputs: JobInputs, files: string[] = [], required?: ReadonlySet<string>, story = false) {
  const assets = new Map<string, Illustration>();
  const hashes = new Map<string, string>();
  const edge = story ? galleryEdge(files.length) : undefined;
  let total = 0;
  for (const value of files) {
    const split = value.indexOf('=');
    const key = value.slice(0, split);
    if (split <= 0 || !validMetricKey(key) || (required && !required.has(key)) || assets.has(key)) throw new Error('Unknown or duplicate image key.');
    const supplied = await inputs.read(value.slice(split + 1), 20 * 1024 * 1024);
    hashes.set(key, sha256(supplied));
    const image = await normalizeIllustration(supplied, edge);
    total += image.png.length;
    if (total > imageBudget) throw new Error('Image budget exceeded. Use smaller images.');
    assets.set(key, image);
  }
  return { assets, hashes };
}

async function run() {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const timings: Record<string, number> = {};
  const inputs = new JobInputs();
  const { positionals: args, values: flags } = parseArgs({
    allowPositionals: true, allowNegative: false, options: {
      'template-copy': { type: 'boolean' }, content: { type: 'boolean' }, sha256: { type: 'string' }, picture: { type: 'string' },
      'read-page': { type: 'string' }, visual: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      pages: { type: 'string' }, notes: { type: 'string' }, talk: { type: 'boolean' }, fresh: { type: 'boolean' },
      template: { type: 'string' }, profile: { type: 'string' }, cover: { type: 'string' }, approved: { type: 'string' },
      source: { type: 'string', multiple: true }, theme: { type: 'string' },
      style: { type: 'string' },
      alternate: { type: 'string' }, pdf: { type: 'boolean' }, job: { type: 'string' },
      decisions: { type: 'string' }, save: { type: 'string' }, confirm: { type: 'string' },
      data: { type: 'string', multiple: true }, asset: { type: 'string', multiple: true }, preview: { type: 'string' }, expect: { type: 'string', multiple: true },
    },
  });
  const [action, input, output, target, from, to] = args;
  if (flags.picture !== undefined && (action !== Action.ReplaceImage || !/^[12]$/.test(flags.picture))) {
    throw new Error('Use --picture 1 or --picture 2 only with replace-image.');
  }
  if (flags.help && !args.length && Object.keys(flags).length === 1) return { usage };
  if (flags.help || (flags['read-page'] !== undefined && action !== Action.Check)) throw new Error(usage);
  if (action === Action.Contact) {
    if (!input || Object.keys(flags).length) throw new Error(usage);
    return contactSheet(input, args.slice(2));
  }
  if (flags.visual && action === Action.Work) {
    if (!input || args.length !== 2 || Object.keys(flags).length !== 1) throw new Error(usage);
    return visualWorkspace(input);
  }
  const drafting = action === Action.Draft;
  const refilled = flags['template-copy'];
  const freshDraft = drafting && !!flags.fresh;
  if (flags.visual && (action !== Action.Check || flags['read-page'])) throw new Error(usage);
  if ((refilled || freshDraft) && (!drafting || (refilled && freshDraft) || !input?.toLowerCase().endsWith('.pptx') || flags.template || flags.style
    || flags.profile || flags.asset || flags.source || flags.cover || flags.approved || flags.data)) throw new Error(usage);
  if (drafting && flags.preview !== undefined) throw new Error('draft chooses a new preview directory automatically. Omit --preview.');
  const options = { alternate: flags.alternate, pdf: flags.pdf, overview: flags.visual };
  if (Object.values(flags).some(value => value === '')) throw new Error(usage);
  if (((flags.pdf || flags.alternate) && !flags.preview && !drafting)
    || (flags.job && action !== Action.Create)) throw new Error('Use --job with create and --alternate or --pdf with --preview.');
  if (action === Action.Work) {
    const supported = new Set(['source', 'asset', 'theme', 'pages', 'talk', 'template']);
    if (!input || args.length !== 2 || Object.keys(flags).some(name => !supported.has(name))) throw new Error(usage);
    if (!Object.keys(flags).length) return workDirectory(input);
    if (flags.template) requirePptPath(PptPath.Template);
    const template = flags.template ? templateBrief(await inputs.read(flags.template)) : undefined;
    if (template && !flags.source && !flags.asset && !flags.theme) {
      if (flags.pages && !/^[1-9]\d?$/.test(flags.pages)) throw new Error(usage);
      await inputs.recheck();
      return { ...await workDirectory(input), template, requestedPages: flags.pages };
    }
    const documents = await readDocuments(inputs, flags.source);
    const { hashes, assets } = await readImages(inputs, flags.asset);
    const images = Array.from(assets, ([asset, { width, height }]) => ({ asset, width, height, sha256: hashes.get(asset)! }));
    const direction = suggestSequence(documents, images, flags.pages, flags.theme);
    await inputs.recheck();
    return { ...await workDirectory(input), direction, template };
  }
  if (flags.theme !== undefined) throw new Error('Use --theme only with work. Set theme in the plan when drafting.');
  const delivery = action === Action.Deliver;
  if (flags.sha256 !== undefined && (!delivery || flags.fresh || !/^[a-f0-9]{64}$/i.test(flags.sha256))) {
    throw new Error('Use --sha256 with deliver and the exact candidate digest, without --fresh.');
  }
  const contract = flags.pages || flags.notes || flags.talk || flags.expect || flags.content;
  if ((flags.fresh && !delivery && !drafting) || (contract && ![Action.Check, Action.Deliver, Action.Draft, Action.Create, Action.Proof,
    Action.Update, Action.ReplaceImage, Action.Relink].some(valid => valid === action))) throw new Error(usage);
  if (action === Action.Inspect && input && args.length === 2 && !Object.keys(flags).length) {
    return inspectTemplate(await inputs.read(input)).inventory;
  }
  if (action === Action.Style && input && output && args.length === 3 && !Object.keys(flags).length) {
    requirePptPath(PptPath.Template);
    const saved = exportStyle(expandRecipe(JSON.parse((await inputs.read(input, 1024 * 1024)).toString('utf8'))));
    const bytes = Buffer.from(JSON.stringify(saved, null, 2) + '\n');
    await inputs.recheck();
    await publishStyle(output, bytes);
    return { output, sha256: sha256(bytes), pages: saved.pages.length };
  }
  const styling = flags.template || flags.profile || flags.cover || flags.approved || flags.style;
  if ((styling && !drafting && action !== Action.Create && action !== Action.Proof) || (flags.style && flags.template) || (flags.profile && !flags.template)
    || Boolean(flags.cover) !== Boolean(flags.approved)) throw new Error(usage);
  if (action === RevisionAction.Merge || action === RevisionAction.Repair) {
    if (flags.asset || flags.expect || flags.source || flags.pdf || flags.alternate) throw new Error(usage);
    requirePptPath(PptPath.Revision);
    return revisionCommand(args, flags);
  }
  if (flags.decisions || flags.confirm || flags.save) throw new Error(usage);
  const changing = action === Action.Update || action === Action.ReplaceImage;
  const proof = action === Action.Proof;
  const creating = drafting || action === Action.Create || proof;
  const checking = action === Action.Check;
  const relink = action === Action.Relink;
  if (creating) requirePptPath(styling || refilled ? PptPath.Template : PptPath.New);
  if (changing || relink || action === Action.Changes) requirePptPath(PptPath.Revision);
  const count = checking || proof ? 2 : creating || delivery ? 3 : relink ? 4 : action === Action.Changes ? 5 : changing ? 6 : 0;
  if (!input || args.length !== count || (proof && !flags.preview)
    || (!creating && (flags.asset || flags.data || flags.source))
    || (flags.preview !== undefined && (action === Action.Changes || !flags.preview))) throw new Error(usage);
  const data = await inputs.read(input, creating && !refilled && !freshDraft ? 1024 * 1024 : undefined);
  if (checking) {
    const audit = inspectDelivery(openPresentation(data), { ...flags, readPage: flags['read-page'] });
    const stage = await proofStage(flags.preview);
    try {
      const visual = flags.preview ? await previewPresentation(data, stage.folder, false, options) : { status: ReviewStatus.Unchecked, font: undefined };
      await inputs.recheck();
      if (flags.preview && visual.status !== ReviewStatus.Unchecked) await stage.publish(() => inputs.recheck());
      const blocked = audit.blocked || Boolean((flags.preview && visual.status !== ReviewStatus.Passed) || (flags.alternate && !visual.font?.available));
      if (blocked) process.exitCode = 2;
      return { sha256: sha256(data), ...audit, blocked, visual };
    } finally { await stage.dispose?.(); }
  }
  if (action === Action.Changes) {
    const pkg = openPresentation(data);
    const preview = previewSlideMetrics(pkg, readSlides(pkg), { key: output, expectedValue: numeric(target), value: numeric(from) });
    if (!preview) throw new Error('No metric links. Review the individual locations instead.');
    if (preview.risks?.length) process.exitCode = 2;
    return { changes: preview.changes, risks: preview.risks };
  }
  if (delivery) {
    if (flags.sha256 && sha256(data) !== flags.sha256.toLowerCase()) {
      throw new Error('Candidate changed after review. Recheck it before publishing.');
    }
    const { bytes, removedPathCount } = finalizeCandidate(data, flags.fresh);
    const audit = requireDelivery(bytes, flags);
    const probes = testNativeEdits(bytes, true);
    const stage = await proofStage(flags.preview);
    try {
      const visual = await previewPresentation(bytes, stage.folder, false, options);
      if (visual.status !== ReviewStatus.Passed
        || (flags.alternate && !visual.font?.available)) {
        if (flags.preview && visual.status === ReviewStatus.Failed) await stage.publish(() => inputs.recheck());
        throw new Error('Not published. Review rendered pages: ' + JSON.stringify([...(visual.pages ?? []), ...(visual.font?.pages ?? [])]
          .filter(p => p.overflow.length || p.placeholders.length)) + (visual.reason ?? ''));
      }
      await inputs.recheck();
      await stage.publish(async () => {
        if (flags.preview) await inputs.recheck();
        await publishNew(output, bytes);
      });
      return { output, sha256: sha256(bytes), removedPathCount, probes, ...audit, visual };
    } finally { await stage.dispose?.(); }
  }
  let result;
  let brand, splits, evidence, permissions, language, layouts;
  let job: PresentationJob | undefined;
  let reflow: ReflowPlan | undefined;
  const adjustments: number[][] = [];
  let changed: number | undefined;
  let authorReminders: string[] = [];
  let origins: Origin[] | undefined;
  let restored: ReturnType<typeof restoreLinks>['restored'] | undefined;
  if (freshDraft) {
    result = finalizeCandidate(data, true);
    options.overview = true;
  } else if (refilled) {
    options.overview = true;
    const cleaned = cleanTemplateCopy(data);
    brand = cleaned.brand;
    result = cleaned;
  } else if (creating) {
    const documents = await readDocuments(inputs, flags.source);
    const expanded = expandRecipe(JSON.parse(data.toString('utf8')), documents);
    const inputPlan = flags.style ? applyStyle(expanded, JSON.parse((await inputs.read(flags.style, PptStyleFile.maxBytes)).toString('utf8'))) : expanded;
    const sources = new Map<string, SourceFile>();
    for (const arg of flags.data ?? []) {
      const split = arg.indexOf('=');
      const key = arg.slice(0, split), file = arg.slice(split + 1);
      const ext = extname(file).slice(1).toLowerCase();
      if (split <= 0 || !validMetricKey(key) || sources.has(key) || sources.size >= 5
        || !Object.prototype.hasOwnProperty.call((inputPlan as { tables?: object } | null)?.tables ?? {}, key)
        || (ext !== TableFormat.Csv && ext !== TableFormat.Workbook)) {
        throw new Error('Supply each named CSV or XLSX with --data KEY=FILE.');
      }
      sources.set(key, { format: ext, bytes: await inputs.read(file, 20 * 1024 * 1024) });
    }
    const donor = flags.template && await inputs.read(flags.template);
    const inline = donor && !flags.profile ? bindTemplate(donor, inputPlan) : undefined;
    const template = donor && flags.profile ? prepareTemplate(donor,
      JSON.parse((await inputs.read(flags.profile, 1024 * 1024)).toString('utf8'))) : inline?.template;
    const cover = flags.cover && flags.approved ? { bytes: await inputs.read(flags.cover), sha256: flags.approved } : undefined;
    const plan = preparePlan(inline?.plan ?? inputPlan, sources, template?.capacity, documents);
    options.overview = drafting && (!!template || (plan.theme === Theme.Story && !styling && !documents.size));
    authorReminders = plan.reminders;
    language = plan.language;
    timings.preparedMs = elapsed();
    if (plan.coverage.occurrences.length || plan.coverage.unconfirmed || plan.coverage.verified) evidence = plan.coverage;
    if (plan.splits.length) splits = plan.splits;
    if (cover) {
      const page = plan.pages[0];
      if (page.kind !== Kind.Cover || page.image || page.notes || page.source || page.body || page.kicker || page.title.includes('{{')) {
        throw new Error('Reserve page one for the confirmed cover with just kind and title.');
      }
    }
    origins = plan.origins.length ? plan.origins : undefined;
    const { hashes, assets } = await readImages(inputs, flags.asset, plan.assets, plan.theme === Theme.Story && !styling);
    const rights = verifyImageRights(plan, hashes);
    if (rights.length) permissions = rights;
    timings.assetsMs = elapsed() - timings.preparedMs;
    if (flags.job) {
      job = await prepareJob(flags.job, output, inputs, { options, flags: sha256(JSON.stringify(flags)) }, flags.preview);
      const previous = await job.recovered();
      if (previous) {
        const saved = requireDelivery(await inputs.read(output), flags);
        return { ...previous, report: saved.report, readback: saved.readback, reminders: [...authorReminders, ...saved.reminders], timings: { recoveredMs: elapsed() } };
      }
    }
    result = await createPresentation(plan, assets, template?.transform);
    layouts = result.layouts;
    if (cover || template) {
      const styled = await applyBrand(result.bytes, template, cover);
      brand = styled.brand;
      result = styled;
    } else if (result.alternatives.some(options => options.length)) {
      reflow = reflowPlan(plan, assets, result);
    }
  } else if (relink) {
    result = restoreLinks(data, await inputs.read(output));
    restored = result.restored;
  } else if (action === Action.Update) {
    result = reviseMetric(data, { key: target, expectedValue: numeric(from), value: numeric(to) });
    changed = result.changes.length;
  } else {
    result = reviseImage(data, numeric(target), await normalizeIllustration(await inputs.read(from, 20 * 1024 * 1024)), to,
      flags.picture === undefined ? undefined : Number(flags.picture));
  }
  const candidate = drafting ? await workDirectory(output) : undefined;
  if (candidate) {
    flags.preview = candidate.preview;
    flags.content = true;
  }
  const stage = await proofStage(flags.preview, job);
  try {
    const visualStart = elapsed();
    timings.writtenMs = visualStart - (timings.preparedMs ?? 0) - (timings.assetsMs ?? 0);
    const previewOptions = { ...options, language, job };
    const preview = (bytes: Uint8Array) => previewPresentation(bytes, stage.folder, proof, previewOptions);
    let lastStart = visualStart;
    let visual = await preview(result.bytes);
    while (reflow && visual.status === ReviewStatus.Failed && adjustments.length < 2) {
      const retry = await reflow([...(visual.pages ?? []), ...(visual.font?.pages ?? [])]);
      if (!retry) break;
      result = retry;
      layouts = retry.layouts;
      adjustments.push(retry.replaced);
      await stage.clear?.();
      lastStart = elapsed();
      visual = await preview(result.bytes);
    }
    const { bytes } = result;
    const { report, reminders, readback } = requireDelivery(bytes, { ...flags, visual: options.overview && !refilled && !flags.template });
    reminders.unshift(...authorReminders);
    timings.visualMs = elapsed() - visualStart;
    if (visual.firstPageMs) timings.firstPreviewMs = lastStart + visual.firstPageMs;
    await inputs.recheck();
    if ((flags.alternate && !visual.font?.available) || (flags.preview && visual.status === ReviewStatus.Unchecked)) {
      throw new Error('Could not render the requested preview. Check the browser and requested font.');
    }
    if (proof) {
      await stage.publish(() => inputs.recheck());
      if (visual.status !== ReviewStatus.Passed) process.exitCode = 2;
      return { proofOnly: true, timings, report, reminders, readback, visual, origins, brand, splits, evidence, permissions, layouts, adjustments };
    }
    if (visual.status === ReviewStatus.Failed) {
      if (flags.preview && !job) await stage.publish(() => inputs.recheck());
      const issues = previewFailures(bytes, [...(visual.pages ?? []), ...(visual.font?.pages ?? [])], freshDraft);
      const hint = freshDraft ? ' For outsidePt.top, add top padding or vertically center the line with room above and below. Height alone will not move top-aligned text.' : '';
      const tip = candidate ? ' Inspect ' + candidate.preview + '.' + hint + ' Fit all other edges or shorten copy, then draft again. ' : ' ';
      throw new Error('Preview found overflow or undrawn objects.' + tip + JSON.stringify(issues));
    }
    const probes = testNativeEdits(bytes, freshDraft);
    const destination = candidate?.draft ?? (relink ? target : output);
    const receipt = await job?.publish(bytes);
    if (!job) {
      await inputs.recheck();
      await stage.publish(async () => {
        if (flags.preview) await inputs.recheck();
        await publishNew(destination, bytes);
      });
    }
    timings.totalMs = elapsed();
    const handoff = (candidate || (changing && flags.content && flags.preview)) ? {
      preview: flags.preview,
      overview: visual.overview,
      guidance: (reminders.length ? 'Review the flagged items against the source and read the notes aloud. Fix mismatches. A verified paraphrase does not need another draft. ' : '')
        + 'Review readback.content and these rendered pages. Do not unpack files. '
        + (changing ? 'Revisions need a new work folder and the original as input. ' : 'To revise, run draft again and retain prior versions. ')
        + 'Publish this exact candidate once using deliver OUTPUT NEW_FILE --sha256 SHA256. Do not use --fresh or remove any file.',
    } : undefined;
    return { output: destination, sha256: sha256(bytes), reminders, handoff, timings, receipt, report, readback, probes, visual, changed, origins, restored, brand, splits, evidence, permissions, layouts, adjustments };
  } finally {
    await stage.dispose?.();
    await job?.cleanup();
  }
}

run().then(result => console.log(JSON.stringify(result)), (error: unknown) => {
  const message = (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
    ? 'Output already exists. Keep it. Run draft for another candidate, or choose a new destination. Never remove an existing file.'
    : error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ error: message.slice(0, 1800) }));
  process.exitCode = 1;
});
