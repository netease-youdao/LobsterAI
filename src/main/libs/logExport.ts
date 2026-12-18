import fs from 'fs';
import { pipeline } from 'stream/promises';
import yazl from 'yazl';

export type LogArchiveEntry = {
  archiveName: string;
  filePath: string;
};

export type ExportLogsZipInput = {
  outputPath: string;
  entries: LogArchiveEntry[];
  timeoutMs?: number;
};

export type ExportLogsZipResult = {
  missingEntries: string[];
};

export const DEFAULT_LOG_EXPORT_TIMEOUT_MS = 120_000;
const STREAM_CLOSE_WAIT_MS = 2_000;

function waitForStreamClose(stream: fs.WriteStream): Promise<void> {
  if (stream.closed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallback);
      resolve();
    };
    const fallback = setTimeout(finish, STREAM_CLOSE_WAIT_MS);
    stream.once('close', finish);
    stream.once('error', finish);
  });
}

export async function exportLogsZip(input: ExportLogsZipInput): Promise<ExportLogsZipResult> {
  const zipFile = new yazl.ZipFile();
  const missingEntries: string[] = [];
  const readStreams: fs.ReadStream[] = [];
  const timeoutMs = typeof input.timeoutMs === 'number' && input.timeoutMs > 0
    ? input.timeoutMs
    : DEFAULT_LOG_EXPORT_TIMEOUT_MS;

  // Defensive: propagate ZipFile-level errors into the output stream so
  // pipeline() can reject immediately instead of hanging until timeout.
  // Cast needed because @types/yazl types outputStream as NodeJS.ReadableStream,
  // but the runtime value is a PassThrough which has destroy().
  zipFile.on('error', (err) => {
    (zipFile.outputStream as unknown as { destroy(err: Error): void }).destroy(err as Error);
  });

  for (const entry of input.entries) {
    try {
      // Single stat call: avoids redundant existsSync + statSync and reduces the
      // TOCTOU window compared to calling stat twice.
      const stat = fs.statSync(entry.filePath);
      if (stat.isFile()) {
        // Snapshot the file at its current size using a bounded read stream.
        // This avoids yazl's stat-vs-read race condition when the file is being
        // actively written to (e.g. the current-day log file or cowork.log during
        // an active session). yazl.addFile() stats the file eagerly but reads it
        // lazily; if more bytes are appended between stat and read, yazl emits a
        // size-mismatch error that pipeline() cannot catch, leaving a corrupt zip.
        const { size } = stat;
        if (size > 0) {
          const readStream = fs.createReadStream(entry.filePath, { start: 0, end: size - 1 });
          readStreams.push(readStream);
          zipFile.addReadStream(readStream, entry.archiveName);
        } else {
          zipFile.addBuffer(Buffer.alloc(0), entry.archiveName);
        }
        continue;
      }
    } catch {
      // File does not exist or became inaccessible — treat as missing
    }
    missingEntries.push(entry.archiveName);
    zipFile.addBuffer(Buffer.alloc(0), entry.archiveName);
  }

  const outputStream = fs.createWriteStream(input.outputPath);

  const pipelinePromise = pipeline(zipFile.outputStream, outputStream);
  zipFile.end();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Log export timed out')), timeoutMs);
  });

  try {
    await Promise.race([pipelinePromise, timeoutPromise]);
  } catch (err) {
    // Destroy read/zip/write streams and wait for the output fd to close before
    // unlinking. On Windows, calling unlinkSync immediately after destroy() races
    // the async fd close, fails with EBUSY, and leaves a corrupt partial zip on disk.
    for (const readStream of readStreams) {
      readStream.destroy();
    }
    (zipFile.outputStream as unknown as { destroy(): void }).destroy();
    outputStream.destroy();
    pipelinePromise.catch(() => {});
    await waitForStreamClose(outputStream);
    try { fs.unlinkSync(input.outputPath); } catch { /* ignore cleanup errors */ }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  return { missingEntries };
}
