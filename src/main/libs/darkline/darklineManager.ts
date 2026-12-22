import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  type DarklineExecuteRequest,
  DarklineExportFormat,
  DarklineOperation,
  type DarklineOperation as DarklineOperationValue,
} from '../../../shared/darkline/constants';

const DEFAULT_TIMEOUT_MS = 120_000;
const OCR_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const CLI_ENV_VAR = 'DARKLINE_CLI_PATH';
const WRITE_OPERATIONS = new Set<DarklineOperationValue>([
  DarklineOperation.Export,
  DarklineOperation.Merge,
  DarklineOperation.Split,
  DarklineOperation.Rotate,
]);

export const DarklineErrorCode = {
  InvalidRequest: 'darkline/invalid-request',
  MissingExecutable: 'darkline/missing-executable',
  Timeout: 'darkline/timeout',
  Cancelled: 'darkline/cancelled',
  OutputLimit: 'darkline/output-limit',
  ProcessFailed: 'darkline/process-failed',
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
    path.join(workingDirectory, 'resources', 'darkline', target, executableName),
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
  const root = path.resolve(workspaceDir);
  const candidate = path.resolve(root, suppliedPath);
  if (!isPathInside(root, candidate)) {
    throw new DarklineError(
      DarklineErrorCode.PathOutsideWorkspace,
      `Darkline path is outside the session workspace: ${suppliedPath}`,
    );
  }

  if (mode === 'input') {
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      throw new DarklineError(DarklineErrorCode.InvalidRequest, `Darkline input does not exist: ${suppliedPath}`);
    }
    if (!isPathInside(root, realCandidate)) {
      throw new DarklineError(
        DarklineErrorCode.PathOutsideWorkspace,
        `Darkline input resolves outside the session workspace: ${suppliedPath}`,
      );
    }
    return realCandidate;
  }

  const parent = path.dirname(candidate);
  try {
    const realParent = fs.realpathSync(parent);
    if (!isPathInside(root, realParent)) {
      throw new DarklineError(
        DarklineErrorCode.PathOutsideWorkspace,
        `Darkline output resolves outside the session workspace: ${suppliedPath}`,
      );
    }
    if (fs.existsSync(candidate)) {
      const realCandidate = fs.realpathSync(candidate);
      if (!isPathInside(root, realCandidate)) {
        throw new DarklineError(
          DarklineErrorCode.PathOutsideWorkspace,
          `Darkline output resolves outside the session workspace: ${suppliedPath}`,
        );
      }
    }
  } catch (error) {
    if (error instanceof DarklineError) throw error;
    throw new DarklineError(DarklineErrorCode.InvalidRequest, `Darkline output directory does not exist: ${parent}`);
  }
  return candidate;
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
  return resolveDarklineWorkspacePath(workspaceDir, outputPath, 'output');
}

function appendIfPresent(args: string[], flag: string, value: string | number | undefined): void {
  if (value === undefined || value === '') return;
  args.push(flag, String(value));
}

function buildDarklineArguments(request: DarklineExecuteRequest, workspaceDir: string): {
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
      args.push('ocr', '--force');
      appendIfPresent(args, '--pages', request.pages);
      args.push(input!);
      break;
    case DarklineOperation.Search:
      if (!request.query?.trim()) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline search requires query.');
      args.push('search', input!, request.query);
      appendIfPresent(args, '--pages', request.pages);
      break;
    case DarklineOperation.Export: {
      const format = request.format ?? DarklineExportFormat.Markdown;
      outputPath = requireOutput(request, workspaceDir);
      args.push('export', '--to', format, '--output', outputPath, input!);
      break;
    }
    case DarklineOperation.Diff:
      if (!request.secondFilePath?.trim()) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline diff requires secondFilePath.');
      args.push('diff', input!, resolveDarklineWorkspacePath(workspaceDir, request.secondFilePath, 'input'));
      appendIfPresent(args, '--pages', request.pages);
      break;
    case DarklineOperation.Merge: {
      const files = request.filePaths?.length ? request.filePaths : request.filePath ? [request.filePath] : [];
      if (files.length < 2) throw new DarklineError(DarklineErrorCode.InvalidRequest, 'Darkline merge requires at least two filePaths.');
      outputPath = requireOutput(request, workspaceDir);
      args.push('merge', '--output', outputPath, ...files.map(file => resolveDarklineWorkspacePath(workspaceDir, file, 'input')));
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
  ): Promise<DarklineExecutionResult> {
    const root = requireWorkspace(workspaceDir);
    const { args, outputPath } = buildDarklineArguments(request, root);
    const executable = this.options.executablePath
      || process.env[CLI_ENV_VAR]
      || resolveBundledDarklineExecutable()
      || 'darkline';
    const timeoutMs = request.operation === DarklineOperation.Ocr
      ? Math.max(this.options.timeoutMs, OCR_TIMEOUT_MS)
      : this.options.timeoutMs;
    const run = () => this.run(executable, args, root, timeoutMs, signal);
    const data = WRITE_OPERATIONS.has(request.operation)
      ? await this.runSerializedWrite(run)
      : await run();
    return { operation: request.operation, data, ...(outputPath ? { outputPath } : {}) };
  }

  private async runSerializedWrite(factory: () => Promise<unknown>): Promise<unknown> {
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
      child.stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > this.options.maxOutputBytes) {
          child.kill();
          finishReject(new DarklineError(DarklineErrorCode.OutputLimit, `Darkline output exceeded ${this.options.maxOutputBytes} bytes.`));
          return;
        }
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 8_000) stderr += chunk.toString('utf8');
      });
      child.once('error', error => {
        const code = (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? DarklineErrorCode.MissingExecutable
          : DarklineErrorCode.ProcessFailed;
        finishReject(new DarklineError(code, `Darkline process failed: ${error.message}`, { stderr }));
      });
      child.once('close', (code, signalName) => {
        if (settled) return;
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
