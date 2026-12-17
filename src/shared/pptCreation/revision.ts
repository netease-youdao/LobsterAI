/** Compare only the property addressed by an edit. The enclosing shape may have moved in the meantime. */
export const RevisionStatus = {
  Apply: 'apply', Preserve: 'preserve', Converged: 'converged', Conflict: 'conflict', Locked: 'locked', Held: 'held',
} as const;
export type RevisionStatus = typeof RevisionStatus[keyof typeof RevisionStatus];
export const RevisionChoice = { Current: 'current', Incoming: 'incoming' } as const;
export type RevisionChoice = typeof RevisionChoice[keyof typeof RevisionChoice];
export type PropertyValue = string | number;
export interface RevisionPolicy {
  /** One-based slide positions in the current file, never in the incoming file. */
  locks?: number[];
  choices?: Record<string, RevisionChoice>;
  partial?: boolean;
}
export interface RevisionItem {
  id: string;
  slide: number;
  shape?: string;
  name?: string;
  property: string;
  base: PropertyValue;
  current: PropertyValue;
  incoming: PropertyValue;
  group?: string;
  status: RevisionStatus;
  resolved?: RevisionChoice;
}

export function compareProperty(base: PropertyValue, current: PropertyValue, incoming: PropertyValue): RevisionStatus {
  if (current === incoming) return RevisionStatus.Converged;
  if (base === current) return RevisionStatus.Apply;
  if (base === incoming) return RevisionStatus.Preserve;
  return RevisionStatus.Conflict;
}

/** Mixed old and new values are not a valid revision of a linked group. A hold propagates in both directions. */
export function decideRevision(rows: RevisionItem[], policy: RevisionPolicy, slideCount: number) {
  const locks = new Set(policy.locks ?? []);
  if ([...locks].some(n => !Number.isSafeInteger(n) || n < 1 || n > slideCount)) throw new Error('Unknown page lock.');
  const undecided = new Set(Object.keys(policy.choices ?? {}));
  const blocked = new Set<string>();
  const changing = new Set(rows.filter(r => r.group && r.base !== r.incoming).map(r => r.group));
  for (const row of rows) {
    if (row.current === row.incoming) continue;
    if (row.group && changing.has(row.group) && row.status === RevisionStatus.Preserve) row.status = RevisionStatus.Conflict;
    if (locks.has(row.slide)) row.status = RevisionStatus.Locked;
    if (row.status === RevisionStatus.Conflict && undecided.has(row.id)) {
      const choice = policy.choices![row.id];
      if (!Object.values(RevisionChoice).includes(choice)) throw new Error('Unknown conflict decision.');
      row.status = choice === RevisionChoice.Incoming ? RevisionStatus.Apply : RevisionStatus.Preserve;
      row.resolved = choice;
      undecided.delete(row.id);
    }
    if (row.group && row.status !== RevisionStatus.Apply) blocked.add(row.group);
  }
  if (undecided.size) throw new Error('A conflict decision is stale or refers to a protected item.');
  for (const row of rows) if (row.status === RevisionStatus.Apply && row.group && blocked.has(row.group)) row.status = RevisionStatus.Held;
  const count = (status: RevisionStatus) => rows.filter(row => row.status === status).length;
  const conflicts = count(RevisionStatus.Conflict);
  const applying = count(RevisionStatus.Apply);
  return { rows, conflicts, applying, held: count(RevisionStatus.Held), canApply: applying > 0 && (!conflicts || policy.partial === true) };
}
