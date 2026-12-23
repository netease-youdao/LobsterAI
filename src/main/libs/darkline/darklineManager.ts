import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  type DarklineExecuteRequest,
  DarklineExportFormat,
  DarklineOperation,
  type DarklineOperation as DarklineOperationValue,
  isDarklineWrite,
} from '../../../shared/darkline/constants';
import { stageDarklineWrite } from './darklineOutput';

const DEFAULT_TIMEOUT_MS = 120_000;
const OCR_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const CLI_ENV_VAR = 'DARKLINE_CLI_PATH';
export const DarklineErrorCode = {
  InvalidRequest: 'darkline/invalid-request',
  MissingExecutable: 'darkline/missing-executable',
  Timeout: 'darkline/timeout',
  Cancelled: 'darkline/cancelled',
  OutputLimit: 'darkline/output-limit',
  ProcessFailed: 'darkline/process-failed',
  WriteFailed: 'darkline/write-failed',
  InvalidJson: 'darkline/invalid-json',
  PathOutsideWorkspace: 'darkline/path-outside-workspace',
} as const;

export type DarklineErrorCode = typeof DarklineErrorCode[keyof typeof DarklineErrorCode];

export class DarklineError extends Error {
  readonly code: DarklineErrorCode;
  readonly details?: unknown;

  constructor(code: DarklineErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'DarklineError';
    this.code = code;
    this.details = details;
  }
}

export interface DarklineExecutionResult {
  operation: DarklineOperationValue;
  data: unknown;
  outputPath?: string;
}

export interface DarklineManagerOptions {
  executablePath?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
}

type PathMode = 'input' | 'output';

function resolveDarklineTarget(platform: NodeJS.Platform, architecture: string): string | undefined {
  if (platform === 'darwin' && architecture === 'arm64') return 'mac-arm64';
  if (platform === 'darwin' && architecture === 'x64') return 'mac-x64';
  if (platform === 'win32' && (architecture === 'x64' || architecture === 'arm64')) return `win-${architecture}`;
  if (platform === 'linux' && (architecture === 'x64' || architecture === 'arm64')) return `linux-${architecture}`;
  return undefined;
}

export function resolveBundledDarklineExecutable(
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
  resourcesPath: string | undefined = process.resourcesPath,
  workingDirectory: string = process.cwd(),
): string | undefined {
  const target = resolveDarklineTarget(platform, architecture);
  if (!target) return undefined;
  const executableName = platform === 'win32' ? 'darkline.exe' : 'darkline';
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'darkline', target, executableName) : undefined,
    !process.versions.electron || process.defaultApp
      ? path.join(workingDirectory, 'resources', 'darkline', target, executableName)
      : undefined,
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find(candidate => fs.existsSync(candidate));
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Resolve a user-supplied path while keeping it within the current session workspace. */
export function resolveDarklineWorkspacePath(
  workspaceDir: string,
  suppliedPath: string,
  mode: PathMode = 'input',
): string {
  const workspace = requireWorkspace(workspaceDir);
  const candidate = path.resolve(workspace, suppliedPath);
  const outside = () => new DarklineError(DarklineErrorCode.PathOutsideWorkspace, 'Path outside the session workspace.');
  try {
    const root = fs.realpathSync(workspace);
    if (!isPathInside(workspace, candidate) && !isPathInside(root, candidate)) throw outside();
    if (mode === 'input') {
      const file = fs.realpathSync(candidate);
      if (!isPathInside(root, file)) throw outside();
      if (path.extname(file).toLowerCase() !== '.pdf' || !fs.statSync(file).isFile()) {
        throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Expected a PDF file.');
      }
      return file;
    }
    const parent = fs.realpathSync(path.dirname(candidate));
    if (!isPathInside(root, parent)) throw outside();
    const output = path.join(parent, path.basename(candidate));
    if (fs.lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) throw outside();
    return output;
  } catch (error) {
    if (error instanceof DarklineError) throw error;
    throw new DarklineError(DarklineErrorCode.InvalidRequest, 'File or directory is unavailable.');
  }
}

function requireWorkspace(workspaceDir: string | undefined): string {
  if (!workspaceDir || !path.isAbsolute(workspaceDir)) {
    throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline requires an absolute session workspace.');
  }
  return path.resolve(workspaceDir);
}

function requireInput(request: DarklineExecuteRequest, workspaceDir: string): string {
  const filePath = request.filePath?.trim();
  if (!filePath) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline requires filePath.');
  return resolveDarklineWorkspacePath(workspaceDir, filePath, 'input');
}

function requireOutput(request: DarklineExecuteRequest, workspaceDir: string): string {
  const outputPath = request.outputPath?.trim();
  if (!outputPath) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline requires outputPath.');
  const format = request.format ?? DarklineExportFormat.Markdown;
  const exporting = request.operation === DarklineOperation.Export;
  const extension = exporting ? '.' + format : '.pdf';
  if ((exporting && !Object.values(DarklineExportFormat).includes(format))
    || path.extname(outputPath).toLowerCase() !== extension
    || (process.platform === 'win32' && path.basename(outputPath).includes(':'))) {
    throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Invalid output format or file extension.');
  }
  return resolveDarklineWorkspacePath(workspaceDir, outputPath, 'output');
}

function appendIfPresent(args: string[], flag: string, value: string | number | undefined): void {
  if (value === undefined || value === '') return;
  args.push(flag, String(value));
}

function buildDarklineArguments(
  request: DarklineExecuteRequest,
  workspaceDir: string,
  pickedPdfs?: readonly string[],
): {
  args: string[];
  outputPath?: string;
} {
  const operation = request.operation;
  const input = operation === DarklineOperation.Merge
    ? undefined
    : requireInput(request, workspaceDir);
  const args = ['--json', '--quiet'];
  let outputPath: string | undefined;

  switch (operation) {
    case DarklineOperation.Info:
      args.push('info', input!);
      break;
    case DarklineOperation.Text:
      args.push('text', '--format', 'json');
      appendIfPresent(args, '--pages', request.pages);
      args.push(input!);
      break;
    case DarklineOperation.Ocr:
      args.push('ocr', '--force', '--threads', '2');
      appendIfPresent(args, '--pages', request.pages);
      args.push(input!);
      break;
    case DarklineOperation.Search:
      if (!request.query?.trim()) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline search requires query.');
      args.push('search');
      appendIfPresent(args, '--pages', request.pages);
      args.push('--', input!, request.query);
      break;
    case DarklineOperation.Export: {
      const format = request.format ?? DarklineExportFormat.Markdown;
      outputPath = requireOutput(request, workspaceDir);
      args.push('export', '--to', format, '--output', outputPath, input!);
      break;
    }
    case DarklineOperation.Diff: {
      const second = pickedPdfs?.[0] ?? (request.secondFilePath?.trim()
        ? resolveDarklineWorkspacePath(workspaceDir, request.secondFilePath)
        : undefined);
      if (!second) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline diff requires secondFilePath.');
      args.push('diff', input!, second);
      appendIfPresent(args, '--pages', request.pages);
      break;
    }
    case DarklineOperation.Merge: {
      const files = pickedPdfs
        ? [requireInput(request, workspaceDir), ...pickedPdfs]
        : (request.filePaths ?? []).map(file => resolveDarklineWorkspacePath(workspaceDir, file));
      if (files.length < 2) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline merge requires at least two filePaths.');
      outputPath = requireOutput(request, workspaceDir);
      args.push('merge', '--output', outputPath, ...files);
      break;
    }
    case DarklineOperation.Split:
      outputPath = requireOutput(request, workspaceDir);
      args.push('split', input!, '--output', outputPath);
      appendIfPresent(args, '--every', request.every);
      break;
    case DarklineOperation.Rotate:
      outputPath = requireOutput(request, workspaceDir);
      args.push('rotate', input!, '--output', outputPath);
      appendIfPresent(args, '--degrees', request.degrees ?? 90);
      appendIfPresent(args, '--pages', request.pages);
      break;
    default:
      throw new DarklineError(DarklineErrorCode.InvalidRequest, `Unsupported Darkline operation: ${operation}`);
  }
  return { args, outputPath };
}

function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch (error) {
    try {
      return trimmed.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as unknown);
    } catch {
      throw new DarklineError(DarklineErrorCode.InvalidJson, 'Darkline returned invalid JSON.', {
        stdout: trimmed.slice(0, 2_000),
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export class DarklineManager {
  private readonly options: Required<Pick<DarklineManagerOptions, 'timeoutMs' | 'maxOutputBytes'>> & DarklineManagerOptions;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(options: DarklineManagerOptions = {}) {
    this.options = {
      ...options,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: options.maxOutputBytes ?? MAX_OUTPUT_BYTES,
    };
  }

  buildArguments(request: DarklineExecuteRequest, workspaceDir: string): string[] {
    return buildDarklineArguments(request, requireWorkspace(workspaceDir)).args;
  }

  async execute(
    request: DarklineExecuteRequest,
    workspaceDir: string | undefined,
    signal?: AbortSignal,
    // Only the main-process file picker supplies these, independently of renderer and agent input.
    pickedPdfs?: readonly string[],
  ): Promise<DarklineExecutionResult> {
    const root = requireWorkspace(workspaceDir);
    const executable = this.options.executablePath || process.env[CLI_ENV_VAR] || resolveBundledDarklineExecutable();
    if (!executable) throw new DarklineError(DarklineErrorCode.MissingExecutable, 'Darkline is unavailable.');
    const timeoutMs = request.operation === DarklineOperation.Ocr
      ? Math.max(this.options.timeoutMs, OCR_TIMEOUT_MS)
      : this.options.timeoutMs;
    const execute = async (): Promise<DarklineExecutionResult> => {
      if (signal?.aborted) throw new DarklineError(DarklineErrorCode.Cancelled, 'Darkline operation was cancelled.');
      // Resolve paths after any queued writes, including changes to symlinks while waiting.
      const { args, outputPath } = buildDarklineArguments(request, root, pickedPdfs);
      const run = (cwd: string) => this.run(executable, args, cwd, timeoutMs, request.operation, signal);
      if (!outputPath) return { operation: request.operation, data: await run(root) };
      try {
        const result = await stageDarklineWrite(outputPath, async (cwd, name) => {
          args[args.indexOf('--output') + 1] = name;
          return run(cwd);
        }, signal);
        return { operation: request.operation, ...result };
      } catch (error) {
        if (error instanceof DarklineError) throw error;
        if (signal?.aborted) throw new DarklineError(DarklineErrorCode.Cancelled, 'Darkline operation was cancelled.');
        throw new DarklineError(DarklineErrorCode.WriteFailed, 'Could not save Darkline output.');
      }
    };
    return isDarklineWrite(request.operation) ? this.runSerializedWrite(execute) : execute();
  }

  private async runSerializedWrite<T>(factory: () => Promise<T>): Promise<T> {
    const previous = this.writeTail;
    let release!: () => void;
    this.writeTail = new Promise<void>(resolve => {
      release = resolve;
    });
    await previous;
    try {
      return await factory();
    } finally {
      release();
    }
  }

  private run(
    executable: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    operation: DarklineOperationValue,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DarklineError(DarklineErrorCode.Cancelled, 'Darkline operation was cancelled.'));
        return;
      }
      let child;
      try {
        child = spawn(executable, args, {
          cwd,
          shell: false,
          windowsHide: true,
          env: { ...process.env, ...this.options.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(new DarklineError(DarklineErrorCode.MissingExecutable, `Unable to start Darkline: ${String(error)}`));
        return;
      }

      let stdout = '';
      let stderr = '';
      let outputBytes = 0;
      let settled = false;
      const timer = setTimeout(() => {
        child.kill();
        finishReject(new DarklineError(DarklineErrorCode.Timeout, `Darkline timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      const abort = () => {
        child.kill();
        finishReject(new DarklineError(DarklineErrorCode.Cancelled, 'Darkline operation was cancelled.'));
      };
      const finishReject = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(error);
      };
      const finishResolve = (value: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(value);
      };

      signal?.addEventListener('abort', abort, { once: true });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (settled) return;
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > this.options.maxOutputBytes) {
          child.kill();
          finishReject(new DarklineError(DarklineErrorCode.OutputLimit, `Darkline output exceeded ${this.options.maxOutputBytes} bytes.`));
          return;
        }
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (!settled && stderr.length < 8_000) stderr += chunk.toString('utf8');
      });
      child.once('error', error => {
        const code = (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? DarklineErrorCode.MissingExecutable
          : DarklineErrorCode.ProcessFailed;
        finishReject(new DarklineError(code, `Darkline process failed: ${error.message}`, { stderr }));
      });
      child.once('close', (code, signalName) => {
        if (settled) return;
        // Like diff(1), Darkline returns 1 for differences as well as reporting them in JSON.
        if (operation === DarklineOperation.Diff && code === 1) {
          try {
            const report = JSON.parse(stdout);
            if (report?.schema === 'reader.diff/2' && report.identical === false && Array.isArray(report.changes)) {
              finishResolve(report);
              return;
            }
          } catch {
            // Preserve the normal CLI error when the process did not produce a report.
          }
        }
        if (code !== 0) {
          finishReject(new DarklineError(
            DarklineErrorCode.ProcessFailed,
            `Darkline exited with code ${code ?? 'unknown'}${signalName ? ` (${signalName})` : ''}.`,
            { stderr: stderr.trim().slice(0, 8_000), stdout: stdout.trim().slice(0, 2_000), exitCode: code },
          ));
          return;
        }
        try {
          finishResolve(parseJsonOutput(stdout));
        } catch (error) {
          finishReject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  }
}

export { DEFAULT_TIMEOUT_MS as DARKLINE_DEFAULT_TIMEOUT_MS, MAX_OUTPUT_BYTES as DARKLINE_MAX_OUTPUT_BYTES };
