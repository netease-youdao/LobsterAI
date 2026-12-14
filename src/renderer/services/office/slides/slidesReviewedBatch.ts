import { SlidesEditType } from '../../../../shared/office/slides/slidesAgent';
import { SlidesEditError } from './slidesDeck';
import type { SlidesEditorSession } from './slidesEditorSession';
import type { MetricChange } from './slidesMetricBindings';
import { SlidesNumericReviewError } from './slidesNumericReview';

type Session = Pick<SlidesEditorSession, 'applyAgentEdits'>;

interface PendingReview {
  id: string;
  revision: number;
  edits: unknown;
  keep: string[];
  preserveLayout: boolean;
}

// A newer refusal replaces the previous token. Closing the editor releases its batch.
const pendingReviews = new WeakMap<Session, PendingReview>();
const previews = new WeakMap<Session, MetricChange & { revision: number }>();

export function recordMetricPreview(session: Session, revision: number, change?: MetricChange) {
  if (change) previews.set(session, { revision, key: change.key, expectedValue: change.expectedValue, value: change.value });
  else previews.delete(session);
}

// Tool arguments are JSON; edit properties are scalars. Key order may change on a retry.
function sameEditBatch(original: unknown, supplied: unknown): boolean {
  return Array.isArray(original) && Array.isArray(supplied) && original.length === supplied.length
    && original.every((edit, index) => {
      const copy = supplied[index];
      return edit && copy && typeof copy === 'object' && Object.keys(edit).length === Object.keys(copy).length
        && Object.keys(edit).every(key => Object.prototype.hasOwnProperty.call(copy, key) && edit[key] === copy[key]);
    });
}

export function applyReviewedBatch(session: Session, args: Record<string, unknown>, revision: number) {
  let edits = args.edits;
  let keep = Array.isArray(args.keepReferences) ? args.keepReferences.filter((key): key is string => typeof key === 'string') : [];
  let preserveLayout = args.preserveLayout !== false;
  const legacy = Array.isArray(edits) && edits.some(edit => edit?.type === SlidesEditType.ConfirmNumericReview);
  if (args.reviewId !== undefined || legacy) {
    const reviewId = legacy && Array.isArray(edits) && edits.length === 1 ? edits[0].reviewId : args.reviewId;
    const pending = pendingReviews.get(session);
    if (args.reviewId !== undefined && edits !== undefined && !sameEditBatch(pending?.edits, edits)) {
      throw new SlidesEditError('Send reviewId or edits independently. The supplied edits differ from the pending batch.');
    }
    if (!pending || reviewId !== pending.id || pending.revision !== revision
      || args.expectedRevision !== revision || !keep.length) {
      throw new SlidesEditError('Confirm one pending review with its exact reviewId, expectedRevision and keepReferences, or submit the full edit batch.');
    }
    edits = pending.edits;
    preserveLayout = pending.preserveLayout;
    keep = [...new Set([...pending.keep, ...keep])];
  }
  if (Array.isArray(edits) && edits.some(edit => edit?.type === SlidesEditType.SetMetric)) {
    const preview = previews.get(session);
    const [edit] = edits;
    if (edits.length !== 1 || !preview || preview.revision !== revision || args.expectedRevision !== revision
      || preview.key !== edit.metricKey || preview.expectedValue !== edit.expectedValue || preview.value !== edit.value) {
      throw new SlidesEditError('Call ppt_read with previewMetric for this exact update. Check the changes and supply the same expectedRevision.');
    }
  }
  try {
    const result = session.applyAgentEdits(edits, revision, keep, preserveLayout);
    pendingReviews.delete(session);
    previews.delete(session);
    return result;
  } catch (error) {
    if (!(error instanceof SlidesNumericReviewError)) throw error;
    const id = crypto.randomUUID();
    pendingReviews.set(session, { id, revision, edits, keep, preserveLayout });
    const confirmation = { expectedRevision: revision, reviewId: id };
    throw new SlidesEditError(`${error.message}\nIf every remaining value is unrelated, use ${JSON.stringify(confirmation)} `
      + 'with the same path and the verified keys in keepReferences. For a missed change, send the corrected full batch.');
  }
}
