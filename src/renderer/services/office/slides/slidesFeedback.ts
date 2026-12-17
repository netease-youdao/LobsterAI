import { SlidesEditType as Edit, SlidesShapeKind } from '../../../../shared/office/slides/slidesAgent';
import { PptPath, requirePptPath } from '../../../../shared/pptCreation/authoring';
import { compareProperty, type PropertyValue, RevisionStatus } from '../../../../shared/pptCreation/revision';
import { readSlides, type SlidesAgentEdit, type SlidesShapeSummary } from './slidesAgentOperations';
import { slideRefs, SlidesEditError } from './slidesDeck';
import { readSlideMetrics } from './slidesMetricBindings';
import type { SlidesPackage } from './slidesPackage';
import { ReviewStatus, type SlidesReview } from './slidesReview';
import { findShape, slideTree } from './slidesShapes';
import { descendants, el, named } from './slidesXml';

export const FeedbackField = {
  Text: 'text', Range: 'range', Notes: 'notes', Cell: 'cell', Color: 'color', X: 'x', Y: 'y', Width: 'width', Height: 'height',
} as const;
export type FeedbackField = typeof FeedbackField[keyof typeof FeedbackField];
const F = FeedbackField;
const bounds: FeedbackField[] = [F.X, F.Y, F.Width, F.Height];
export const isDimension = (field: FeedbackField) => bounds.includes(field);
const invalid = (): never => { throw new SlidesEditError('Recheck the selection, value or linked content.'); };
const fieldId = (page: number, shape: string) => page + '/' + shape;

export function feedbackSnapshot(pkg: SlidesPackage, revision: number) {
  const summary = readSlides(pkg);
  const targets = new Set(readSlideMetrics(pkg)?.targets.map(item => fieldId(item.slideId, 'shape' in item ? item.shape : F.Notes)));
  const pages = slideRefs(pkg).map(ref => {
    const page = summary.slides[ref.index];
    const tree = slideTree(pkg.xml(ref.part));
    const shapes = page.shapes.map(shape => {
      const fields: FeedbackField[] = [];
      const linked = targets.has(fieldId(ref.id, shape.id));
      let color: string | undefined;
      if (shape.text) {
        if (!linked) fields.push(F.Text, F.Range);
        const body = named(findShape(tree, shape.id), 'txBody');
        const colors = body && descendants(body, 'a:r').map(run => el(run, 'a:rPr', 'a:solidFill', 'a:srgbClr')?.getAttribute('val'));
        if (colors?.[0] && new Set(colors).size === 1 && /^[0-9a-f]{6}$/i.test(colors[0])) {
          fields.push(F.Color);
          color = '#' + colors[0].toUpperCase();
        }
      }
      if (shape.table && !linked) fields.push(F.Cell);
      if (!shape.group && shape.x !== undefined && shape.y !== undefined && shape.width && shape.height) {
        fields.push(F.X, F.Y);
        if (shape.kind !== SlidesShapeKind.Table && shape.kind !== SlidesShapeKind.Picture) fields.push(F.Width, F.Height);
      }
      return { ...shape, fields, linked, color };
    });
    return { id: ref.id, slide: page.slide, hidden: ref.hidden, notes: page.notes ?? '', notesLinked: targets.has(fieldId(ref.id, F.Notes)), shapes };
  });
  return { revision, pages, width: summary.slideWidth, height: summary.slideHeight };
}

export type FeedbackSnapshot = ReturnType<typeof feedbackSnapshot>;
export interface FeedbackSelection {
  slideId: number;
  shape: string;
  field: FeedbackField;
  row?: number;
  column?: number;
  find?: string;
}
export interface FeedbackRequest extends FeedbackSelection {
  id: string;
  signature: string;
  revision: number;
  originalPage: number;
  base: PropertyValue;
  incoming: PropertyValue;
}

function labelGuard(item: SlidesShapeSummary, target: FeedbackSelection) {
  const table = item.table;
  if (!table || !target.row || !target.column) return;
  return [table.length, table[0].length, table[target.row - 1]?.[0], table[0][target.column - 1]];
}

function inspect(snapshot: FeedbackSnapshot, target: FeedbackSelection) {
  const page = snapshot.pages.find(p => p.id === target.slideId);
  if (!page || page.hidden || snapshot.pages.some(other => other !== page && other.id === page.id)) return invalid();
  const { shape, field, row, column } = target;
  if (field === F.Notes) {
    if (page.notesLinked || shape) return invalid();
    return { slide: page.slide, signature: F.Notes, value: page.notes };
  }
  const item = page.shapes.find(s => s.id === shape);
  if (!item || !item.fields.includes(field)) return invalid();
  const signature = JSON.stringify([item.kind, item.name, item.group, item.placeholder, labelGuard(item, target)]);
  const value = field === F.Cell ? item.table?.[(row ?? 0) - 1]?.[(column ?? 0) - 1] : field === F.Range ? item.text : item[field];
  if (value === undefined) return invalid();
  return { slide: page.slide, signature, value };
}

/** Store the old property with the intent, never update that baseline when the dialog reopens. */
export function proposeFeedback(snapshot: FeedbackSnapshot, target: FeedbackSelection, text: string): FeedbackRequest {
  const { slide, signature, value: base } = inspect(snapshot, target);
  const { field, find, row, column } = target;
  const incoming = isDimension(field) ? Number(text) : field === F.Color ? text.toUpperCase() : text;
  if (base === incoming || text.length > 8192 || /[\u0000-\u0008\u000b-\u001f]/.test(text)) return invalid();
  if (typeof incoming === 'number' && (!text.trim() || !Number.isFinite(incoming) || incoming < 0
    || incoming > (field === F.X || field === F.Width ? snapshot.width : snapshot.height)
    || (!incoming && (field === F.Width || field === F.Height)))) return invalid();
  if (field === F.Color && !/^#[0-9a-f]{6}$/i.test(text)) return invalid();
  if (field === F.Range && (!find || find.includes('\n') || text.includes('\n') || text === find ||
    typeof base !== 'string' || base.indexOf(find) < 0 || base.indexOf(find) !== base.lastIndexOf(find))) return invalid();
  const id = [target.slideId, target.shape, field === F.Range ? F.Text : field, row, column].join('/');
  return { ...target, id, signature, revision: snapshot.revision, originalPage: slide, base, incoming };
}

function toEdit(r: FeedbackRequest, slide: number): SlidesAgentEdit {
  const { field, shape, row, column, incoming } = r;
  switch (field) {
    case F.Notes: return { type: Edit.SetNotes, slide, text: incoming };
    case F.Text: return { type: Edit.SetText, slide, shape, text: incoming };
    case F.Range: return { type: Edit.ReplaceText, slide, shape, find: r.find, replace: incoming };
    case F.Color: return { type: Edit.FormatText, slide, shape, color: incoming };
    case F.Cell: return { type: Edit.SetTableCell, slide, shape, row, column, text: incoming };
    default: return { type: Edit.SetBounds, slide, shape, [field]: incoming };
  }
}

export function reviewFeedback(snapshot: FeedbackSnapshot, requests: readonly FeedbackRequest[], locked: readonly number[], partial = false) {
  requirePptPath(PptPath.Revision);
  if (requests.length > 100 || new Set(requests.map(r => r.id)).size !== requests.length) return invalid();
  const rows = requests.map(request => {
    let status: RevisionStatus = RevisionStatus.Conflict;
    let slide = request.originalPage;
    let current: PropertyValue | undefined;
    try {
      const fresh = inspect(snapshot, request);
      current = fresh.value;
      slide = fresh.slide;
      if (fresh.signature === request.signature && (!request.shape.includes('@') || request.revision === snapshot.revision)) {
        const desired = request.field === F.Range ? String(request.base).replace(request.find!, () => String(request.incoming)) : request.incoming;
        status = compareProperty(request.base, current, desired);
      }
    } catch { /* A removed, regrouped or relinked object stays on the conflict list. */ }
    if (locked.includes(request.slideId)) status = RevisionStatus.Locked;
    return { request, slide, status, current };
  });
  const conflicts = rows.filter(row => row.status === RevisionStatus.Conflict).length;
  const edits = !partial && conflicts ? [] : rows.filter(row => row.status === RevisionStatus.Apply).map(row => toEdit(row.request, row.slide));
  return { rows, edits, conflicts, revision: snapshot.revision };
}

/** Do not force an unrelated, unsupported chart to be rewritten to accept an independent change. */
export function verifyFeedback(before: SlidesReview, after: SlidesReview) {
  const failures = (report: SlidesReview) => report.issues.filter(i => i.status === ReviewStatus.Failed).map(i => JSON.stringify(i));
  const initial = new Set(failures(before));
  if (after.issueCount > after.issues.length || failures(after).some(key => !initial.has(key))) {
    throw new SlidesEditError('The proposed edits would introduce an invalid slide or break a data binding.');
  }
}
