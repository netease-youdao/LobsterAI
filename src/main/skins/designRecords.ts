import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type Database from 'better-sqlite3';

import type { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { type SkinAssetSlot, SkinWorkflowKind } from '../../shared/skin/constants';
import type { SkinWorkflowSessionState } from './skinWorkflowRegistry';

export interface DesignAssetOrigin {
  designId: string;
  workflow: SkinWorkflowKind;
  role: SkinAssetSlot | PortraitAsset;
  revision: string;
}

export function portraitOrigin(state: SkinWorkflowSessionState, role: PortraitAsset, revision = state.conceptOrder?.callId): DesignAssetOrigin {
  if (!revision) throw new Error('This design needs a concept order first.');
  return { designId: state.designId, workflow: SkinWorkflowKind.CompanionPortrait, role, revision };
}

export function designFileKey(source: string): string {
  let file = source;
  if (source.startsWith('file:')) {
    try { file = fileURLToPath(source); } catch { return ''; }
  }
  if (!path.isAbsolute(file)) return '';
  const normalized = path.normalize(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Only the host records order provenance. Creative reference images may come from other designs. */
export class DesignRecords {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS design_workflows (session_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS design_image_outputs (
        design_id TEXT NOT NULL, workflow TEXT NOT NULL, revision TEXT NOT NULL, role TEXT NOT NULL,
        task_id TEXT NOT NULL, file_key TEXT NOT NULL, file_path TEXT NOT NULL,
        PRIMARY KEY (design_id, revision, role, task_id, file_key)
      )`);
  }

  load(sessionId: string): SkinWorkflowSessionState | null | undefined {
    const row = this.db.prepare('SELECT state FROM design_workflows WHERE session_id = ?').get(sessionId) as { state: string } | undefined;
    return row && JSON.parse(row.state);
  }

  save(sessionId: string, state: SkinWorkflowSessionState | null): void {
    this.db.prepare('INSERT OR REPLACE INTO design_workflows VALUES (?, ?)').run(sessionId, JSON.stringify(state, (key, value) => key === 'reviewing' ? undefined : value));
  }

  end(sessionId: string): void {
    this.db.prepare('DELETE FROM design_workflows WHERE session_id = ?').run(sessionId);
  }

  record(origin: DesignAssetOrigin | undefined, taskId: string, files: { filePath: string }[]): void {
    if (!origin || !files.length) return;
    const insert = this.db.prepare('INSERT OR IGNORE INTO design_image_outputs VALUES (?, ?, ?, ?, ?, ?, ?)');
    this.db.transaction(() => {
      for (const { filePath } of files) {
        const key = designFileKey(filePath);
        if (key) insert.run(origin.designId, origin.workflow, origin.revision, origin.role, taskId, key, filePath);
      }
    })();
  }

  latest(origin: DesignAssetOrigin): { taskId: string; sourcePath: string } | undefined {
    return this.db.prepare(`SELECT task_id AS taskId, file_path AS sourcePath FROM design_image_outputs
      WHERE design_id=? AND workflow=? AND revision=? AND role=? ORDER BY rowid DESC LIMIT 1`
    ).get(origin.designId, origin.workflow, origin.revision, origin.role) as { taskId: string; sourcePath: string } | undefined;
  }

  require(origin: DesignAssetOrigin, source: unknown): string {
    const matches = this.db.prepare(`SELECT file_key, file_path FROM design_image_outputs
      WHERE design_id=? AND workflow=? AND revision=? AND role=? ORDER BY rowid DESC`
    ).all(origin.designId, origin.workflow, origin.revision, origin.role) as Array<{ file_key: string; file_path: string }>;
    const key = typeof source === 'string' && designFileKey(source);
    const found = key && matches.find(row => row.file_key === key);
    if (found) return found.file_path;
    throw new Error(`Use the ${origin.role} output from this design and revision. ` + (matches.length
      ? 'Retry with the existing file: ' + matches[0].file_path
      : 'No matching file has been saved yet. Check the existing order before generating again.'));
  }
}
