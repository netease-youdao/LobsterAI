import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod';

import { readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { inspectChartPoint, repairChartPoint } from '../../src/renderer/services/office/slides/slidesChartData';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { readSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import type { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { planReconciliation } from '../../src/renderer/services/office/slides/slidesReconcile';
import { ReviewStatus } from '../../src/renderer/services/office/slides/slidesReview';
import { findShape, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { validMetricKey } from '../../src/shared/pptCreation/metrics';
import { RevisionChoice } from '../../src/shared/pptCreation/revision';
import { publishNew } from './files';
import { JobInputs } from './jobs';
import { openPresentation } from './nativePackage';
import { previewPresentation } from './preview';
import { proofStage } from './reflow';
import { type SourceFile, sourceResolver, TableFormat } from './sources';
import { assertReady, testNativeEdits } from './verify';

export const RevisionAction = { Merge: 'merge', Repair: 'repair' } as const;
const policy = z.strictObject({
  locks: z.array(z.int().positive()).optional(), choices: z.record(z.string(), z.enum(RevisionChoice)).optional(), partial: z.boolean().optional(),
});
const label = z.string().trim().min(1).max(180);
const selection = z.strictObject({
  slide: z.int().positive(), shape: z.string().regex(/^\d+$/), series: z.int().positive(), point: z.int().positive(),
  name: label, category: label, unit: label.optional(), table: z.string().refine(validMetricKey),
  key: label, row: label, column: label, sheet: label.optional(), filter: z.record(label, label).optional(), unitColumn: label.optional(),
});

export function planRepair(pkg: SlidesPackage, request: unknown, file: SourceFile) {
  const target = selection.parse(request);
  const { slide, shape, series, point, name, category, unit, table, key, row, column, sheet, filter, unitColumn } = target;
  const expected = readSlides(pkg);
  const selected = expected.slides[slide - 1]?.shapes.find(item => item.id === shape)?.chart?.[series - 1];
  const datum = selected?.points.find(p => p.point === point);
  if (!selected || selected.name !== name || !datum || datum.category !== category) throw new Error('Chart identity or axis mismatch.');
  const { part } = slideRefs(pkg)[slide - 1];
  const element = findShape(slideTree(pkg.xml(part)), shape);
  const previous = inspectChartPoint(pkg, part, element, series, point);
  if (previous.cache === previous.worksheet) throw new Error('No cache disagreement at this point. Use a normal linked edit.');
  const reader = sourceResolver({ [table]: { key, filter, sheet, unitColumn } }, new Map([[table, file]]));
  const value = reader.resolve('repair', { table, row, column }, unit);
  if (value === null) throw new Error('A verified number is required for repair.');
  const preview = { slide, shape, series, point, name, category, previous, value, origin: reader.origins[0] };
  const apply = () => pkg.transaction(() => {
    repairChartPoint(pkg, part, element, series, point, value, previous);
    datum.value = value;
    if (!isDeepStrictEqual(readSlides(pkg), expected)) throw new Error('Unexpected change outside the selected point.');
  });
  return { preview, apply };
}

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/** A confirmation covers the input bytes, decisions, and exact resolved changes. Never rely on a previously written candidate. */
export async function revisionCommand(args: string[], flags: {
  data?: string[]; decisions?: string; confirm?: string; save?: string; preview?: string;
}) {
  const [action, base, current, incoming] = args;
  const merge = action === RevisionAction.Merge;
  if (args.length !== (merge ? 4 : 3) || (merge ? flags.data : flags.decisions || flags.data?.length !== 1)
    || Boolean(flags.save) !== Boolean(flags.confirm) || (!flags.save && flags.preview)) {
    throw new Error('Preview merge BASE CURRENT NEXT [--decisions FILE] or repair CURRENT SELECTION --data KEY=FILE. Then add --confirm TOKEN --save NEW.pptx.');
  }
  const inputs = new JobInputs();
  const read = (path: string, max?: number) => inputs.read(path, max);
  const json = async (path: string) => JSON.parse((await read(path, 1024 * 1024)).toString('utf8'));
  const working = openPresentation(await read(merge ? current : base), true);
  async function repair() {
    const request = selection.parse(await json(current));
    const [argument] = flags.data!;
    if (!argument.startsWith(request.table + '=')) throw new Error('Supply the requested table by name.');
    const file = argument.slice(request.table.length + 1);
    const format = extname(file).slice(1).toLowerCase();
    if (format !== TableFormat.Csv && format !== TableFormat.Workbook) throw new Error('Expected confirmed CSV or XLSX.');
    return planRepair(working, request, { format, bytes: await read(file, 20 * 1024 * 1024) });
  }
  const pending = merge ? planReconciliation(openPresentation(await read(base)), working, openPresentation(await read(incoming)),
    flags.decisions ? policy.parse(await json(flags.decisions)) : {}) : await repair();
  const digests = inputs.manifest();
  const token = sha256(JSON.stringify([action, digests, pending.preview]));
  const summary = { preview: pending.preview, digests, token };
  if (!flags.save) return summary;
  if (flags.confirm !== token) throw new Error('Stale confirmation. Read the changed sources and review again.');
  pending.apply();
  const bytes = working.toBytes();
  const saved = openPresentation(bytes, true);
  if (!isDeepStrictEqual(readSlides(saved), readSlides(working))) throw new Error('Changes did not round-trip.');
  const report = assertReady(saved, readSlideMetrics(working)?.targets.length ?? 0);
  const probes = testNativeEdits(bytes);
  const stage = await proofStage(flags.preview);
  try {
    const visual = await previewPresentation(bytes, stage.folder);
    if (visual.status === ReviewStatus.Failed || (flags.preview && visual.status !== ReviewStatus.Passed)) {
      throw new Error('Revision could not pass visual checks. Check the content and local browser.');
    }
    await inputs.recheck();
    const destination = flags.save;
    await stage.publish(async () => {
      if (flags.preview) await inputs.recheck();
      await publishNew(destination, bytes);
    });
    return { ...summary, report, probes, visual, output: destination, sha256: sha256(bytes) };
  } finally { await stage.dispose?.(); }
}
