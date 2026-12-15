import { SlidesEditType } from '../../../../shared/office/slides/slidesAgent';
import {
  displayMetric,
  type MetricCatalog,
  MetricDisplay,
  validMetricNumber,
} from '../../../../shared/pptCreation/metrics';
import type { SlidesSummary } from './slidesAgentOperations';
import { slideRefs } from './slidesDeck';
import { previewSlideMetrics, readSlideMetrics, type SlideMetrics } from './slidesMetricBindings';
import type { SlidesPackage } from './slidesPackage';

export const InlineLinkedMetricResultStatus = {
  Applied: 'applied',
  Blocked: 'blocked',
  Stale: 'stale',
} as const;
export type InlineLinkedMetricResultStatus =
  typeof InlineLinkedMetricResultStatus[keyof typeof InlineLinkedMetricResultStatus];

export interface LinkedInputLocation {
  slideId: number;
  shapeId: string;
  /** 0-based table cell indices as tracked by SlidesEditorSession. */
  cell?: { row: number; column: number };
}

export interface LinkedInputTarget {
  key: string;
  label: string;
  unit?: string;
  expectedValue: number;
  prefix: string;
  suffix: string;
  otherTargetCount: number;
  affectedSlides: number;
}

export interface PendingLinkedMetricUpdate {
  key: string;
  label: string;
  unit?: string;
  expectedValue: number;
  value: number;
  otherTargetCount: number;
  affectedSlides: number;
  afterRevision: number;
}

const EDITABLE_INPUT_MODES = new Set<MetricDisplay>([
  MetricDisplay.Plain,
  MetricDisplay.Fixed,
  MetricDisplay.Quantity,
]);

export function dependentMetricKeys(catalog: MetricCatalog, rootKey: string): Set<string> {
  const affected = new Set<string>([rootKey]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const [key, def] of Object.entries(catalog)) {
      if (affected.has(key)) continue;
      if (def.inputs?.some(inputKey => affected.has(inputKey))) {
        affected.add(key);
        expanded = true;
      }
    }
  }
  return affected;
}

function countOtherLinkedTargets(plan: SlideMetrics, editedTarget: SlideMetrics['targets'][number], rootKey: string) {
  const affected = dependentMetricKeys(plan.catalog, rootKey);
  let otherTargetCount = 0;
  const slideIds = new Set<number>([editedTarget.slideId]);
  for (const target of plan.targets) {
    if (target === editedTarget) continue;
    if (target.spans.some(span => affected.has(span.key))) {
      otherTargetCount += 1;
      slideIds.add(target.slideId);
    }
  }
  return { otherTargetCount, affectedSlides: slideIds.size };
}

/**
 * Check if the text box or table cell about to be edited maps cleanly to a single
 * linked input metric that has at least one other bound location in the deck.
 */
export function findLinkedInputAtLocation(
  pkg: SlidesPackage,
  summary: SlidesSummary,
  location: LinkedInputLocation,
): LinkedInputTarget | undefined {
  let plan: SlideMetrics | undefined;
  try {
    plan = readSlideMetrics(pkg);
  } catch {
    return undefined;
  }
  if (!plan) return undefined;

  const target = plan.targets.find(item => {
    if (item.slideId !== location.slideId) return false;
    if (location.cell) {
      return item.type === SlidesEditType.SetTableCell
        && item.shape === location.shapeId
        && item.row === location.cell.row + 1
        && item.column === location.cell.column + 1;
    }
    return item.type === SlidesEditType.SetText && item.shape === location.shapeId;
  });
  if (!target || target.spans.length !== 1) return undefined;

  const [span] = target.spans;
  const def = plan.catalog[span.key];
  if (!def || def.op || !EDITABLE_INPUT_MODES.has(span.mode)) return undefined;

  let preview;
  try {
    preview = previewSlideMetrics(pkg, summary);
  } catch {
    return undefined;
  }
  const currentInput = preview?.inputs.find(item => item.key === span.key);
  if (!currentInput) return undefined;

  const refs = slideRefs(pkg);
  const slideRef = refs.find(ref => ref.id === location.slideId);
  const slide = slideRef ? summary.slides[slideRef.index] : undefined;
  const shape = slide?.shapes.find(item => item.id === location.shapeId);
  const currentText = location.cell
    ? shape?.table?.[location.cell.row]?.[location.cell.column]
    : shape?.text;
  if (typeof currentText !== 'string') return undefined;

  const oldRendered = displayMetric(currentInput.value, def, span.mode, plan.language);
  if (!currentText.startsWith(oldRendered, span.gap)) return undefined;

  const { otherTargetCount, affectedSlides } = countOtherLinkedTargets(plan, target, span.key);
  if (otherTargetCount <= 0) return undefined;

  return {
    key: span.key,
    label: currentInput.label,
    unit: currentInput.unit,
    expectedValue: currentInput.value,
    prefix: currentText.slice(0, span.gap),
    suffix: currentText.slice(span.gap + oldRendered.length),
    otherTargetCount,
    affectedSlides,
  };
}

/**
 * Parse a newly typed finite numeric value from an edited shape/cell text while
 * verifying the surrounding literal prefix and suffix remained untouched.
 */
export function extractEditedMetricNumber(
  target: LinkedInputTarget,
  nextText: string,
): number | undefined {
  if (!nextText.startsWith(target.prefix) || !nextText.endsWith(target.suffix)) return undefined;
  const start = target.prefix.length;
  const end = nextText.length - target.suffix.length;
  if (end < start) return undefined;

  const raw = nextText.slice(start, end).trim();
  const normalized = raw.replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return undefined;

  const parsed = Number(normalized);
  if (!validMetricNumber(parsed) || parsed === target.expectedValue) return undefined;
  return parsed;
}
