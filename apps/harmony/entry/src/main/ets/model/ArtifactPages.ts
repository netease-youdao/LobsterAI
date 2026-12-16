import type { ArtifactHistory } from './ArtifactHistory';
import { compareRevision } from './ArtifactHistory.ts';

export interface ArtifactPage {
  rows: ArtifactHistory[];
  nextCursor: string | null;
  snapshotRevision: string;
}
export type ReadArtifactPage = (cursor: string | null) => Promise<ArtifactPage>;
export class StaleArtifactPage extends Error {}
type Operation = 'refresh' | 'more';

export class ArtifactPages {
  rows: ArtifactHistory[] = [];
  more = false;
  busy = false;
  error = '';
  refreshError = false;
  private cursor: string | null = null;
  private revision = '';
  private depth = 0;
  private disposed = false;
  private retryOperation: Operation = 'refresh';
  private seen = new Set<string>();

  dispose(): void { this.disposed = true; this.busy = false; }
  // The sheet may still be animating out, or a row may have been replaced before ArkUI unmounts its card.
  presentation(row:ArtifactHistory):()=>boolean {
    const key = JSON.stringify(row);
    return ():boolean => {
      if (this.disposed) return false;
      const latest = this.rows.find(item => item.id === row.id);
      return !!latest && JSON.stringify(latest) === key;
    };
  }
  retry(read: ReadArtifactPage, notify: () => void): Promise<void> {
    return this.load(this.retryOperation, read, notify);
  }

  async load(operation: Operation, read: ReadArtifactPage, notify: () => void): Promise<void> {
    if (this.disposed || this.busy || (operation === 'more' && !this.cursor)) { return; }
    this.busy = true;
    this.error = '';
    this.refreshError = false;
    notify();
    const refresh = operation === 'refresh';
    let cursor = refresh ? null : this.cursor;
    let revision = refresh ? '' : this.revision;
    const seen = refresh ? new Set<string>() : new Set<string>(this.seen);
    const rows = new Map<string,ArtifactHistory>();
    if (!refresh) { this.rows.forEach((row: ArtifactHistory) => rows.set(row.id,row)); }
    let depth = refresh ? 0 : this.depth;
    // Refresh the visible pages together. A failed refresh must leave the previous list and cursor usable.
    const target = refresh ? Math.max(1,this.depth) : this.depth + 1;
    try {
      do {
        const page = await read(cursor);
        if (this.disposed) { return; }
        if (!page.snapshotRevision || revision && revision !== page.snapshotRevision ||
          refresh && /^\d+$/.test(this.revision) && /^\d+$/.test(page.snapshotRevision) &&
            compareRevision(page.snapshotRevision,this.revision) < 0 ||
          page.nextCursor !== null && (!page.nextCursor || seen.has(page.nextCursor))) {
          throw new StaleArtifactPage('产物清单已更新，请刷新后重试。');
        }
        page.rows.forEach((row: ArtifactHistory) => {
          if (!row.id || !row.versions?.[0]) throw new Error('invalid artifact row');
          const previous = rows.get(row.id);
          if (!previous?.revision || (row.revision && compareRevision(row.revision,previous.revision) > 0)) { rows.set(row.id,row); }
        });
        revision = page.snapshotRevision;
        cursor = page.nextCursor;
        if (cursor) { seen.add(cursor); }
        depth++;
      } while (cursor && depth < target);
      this.rows = Array.from(rows.values()).sort((a: ArtifactHistory,b: ArtifactHistory) =>
        (a.versions[0].name ?? '').localeCompare(b.versions[0].name ?? '') || a.id.localeCompare(b.id));
      this.depth = depth;
      this.cursor = cursor;
      this.more = cursor !== null;
      this.seen = seen;
      this.revision = revision;
    } catch (e) {
      if (this.disposed) { return; }
      this.retryOperation = e instanceof StaleArtifactPage ? 'refresh' : operation;
      this.refreshError = operation === 'refresh';
      this.error = e instanceof StaleArtifactPage ? e.message : '产物列表加载失败';
    } finally {
      if (!this.disposed) { this.busy = false; notify(); }
    }
  }
}

// Read a new projection on refresh and keep subsequent cursors on the same snapshot.
export function localArtifactPages(project: () => ArtifactHistory[]): ReadArtifactPage {
  let snapshot: ArtifactHistory[] = [];
  let revision = 0;
  return async (cursor: string | null): Promise<ArtifactPage> => {
    let start = 0;
    if (cursor === null) { snapshot = project(); revision++; }
    else {
      const parts = cursor.split('/');
      start = Number(parts[1]);
      if (parts.length !== 2 || parts[0] !== String(revision) || !Number.isSafeInteger(start) || start <= 0 || start >= snapshot.length) {
        throw new StaleArtifactPage('产物清单已更新，请刷新后重试。');
      }
    }
    const end = start + 50;
    return {rows:snapshot.slice(start,end), nextCursor:end < snapshot.length ? revision + '/' + end : null, snapshotRevision:String(revision)};
  };
}
