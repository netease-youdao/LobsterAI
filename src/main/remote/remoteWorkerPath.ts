import fs from 'fs';
import path from 'path';

export const RemoteWorkerFile = {
  FileSnapshot: 'remoteFileSnapshotWorker.cjs',
  WorkbookPreview: 'remoteWorkbookPreviewWorker.js',
  Projection: 'remoteProjectionWorker.js',
  LiveProjection: 'remoteLiveProjectionWorker.js',
  Network: 'remoteNetworkWorker.js',
  DisplayHealth: 'remoteDisplayHealthWorker.js',
  DisplaySupervisor: 'remoteDisplaySupervisorWorker.js',
  ProcessSupervisor: 'remoteProcessSupervisorWorker.cjs',
  SecurityJournal: 'remoteSecurityJournalWorker.js',
  OsCryptKeyBackup: 'remoteOsCryptKeyBackupWorker.js',
  ImportSnapshot: 'remoteImportSnapshotWorker.js',
  HistoryGuard: 'remoteHistoryGuardWorker.cjs',
} as const;

/** Vite emits workers beside main.js; tsc emits them beside their unbundled callers.
 * Node worker_threads uses real paths, so packaged workers are explicitly unpacked. */
export function remoteWorkerPath(filename: typeof RemoteWorkerFile[keyof typeof RemoteWorkerFile], directory = __dirname, developmentApp = process.defaultApp === true): string {
  const physical = directory.replace(/([\\/][^\\/]+\.asar)(?=[\\/]|$)/u, '$1.unpacked');
  const bundled = path.join(physical, filename);
  // A dev rebuild can leave only the tsc output while Electron is still running.
  // Resolve file workers at launch so subsequent captures can recover in that window.
  if (developmentApp && physical === directory && path.basename(directory) === 'dist-electron'
    && (filename === RemoteWorkerFile.FileSnapshot || filename === RemoteWorkerFile.WorkbookPreview)
    && !fs.existsSync(bundled)) {
    const compiled = path.join(directory, 'main', 'remote', filename);
    if (fs.existsSync(compiled)) return compiled;
  }
  return bundled;
}
