import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { DarklineOperation } from '../../../shared/darkline/constants';
import {
  DarklineError,
  DarklineErrorCode,
  DarklineManager,
  resolveBundledDarklineExecutable,
  resolveDarklineWorkspacePath,
} from './darklineManager';
import { stageDarklineWrite } from './darklineOutput';

const tempDirs: string[] = [];

function makeWorkspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lobster-darkline-'));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, 'out'));
  writeFileSync(path.join(dir, 'input.pdf'), 'pdf');
  writeFileSync(path.join(dir, 'second.pdf'), 'pdf');
  return realpathSync(dir);
}

function makeFakeCli(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lobster-darkline-cli-'));
  tempDirs.push(dir);
  const script = path.join(dir, 'darkline');
  writeFileSync(script, `#!/bin/sh
case "$DARKLINE_TEST_MODE" in
  fail) echo "bad input" >&2; exit 7 ;;
  different) echo '{"schema":"reader.diff/2","identical":false,"changes":[{"kind":"delete"}]}'; exit 1 ;;
  invalid) echo "not json" ;;
  timeout) sleep 2 ;;
  large) yes x | head -c 5000 ;;
  *) echo '{"schema":"test","ok":true}' ;;
esac
`);
  chmodSync(script, 0o755);
  return script;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await import('node:fs/promises').then(fs => fs.rm(dir, { recursive: true, force: true }));
  }
});

describe('resolveDarklineWorkspacePath', () => {
  test('accepts inputs and outputs inside workspace', () => {
    const workspace = makeWorkspace();
    expect(resolveDarklineWorkspacePath(workspace, 'input.pdf')).toBe(path.join(workspace, 'input.pdf'));
    expect(resolveDarklineWorkspacePath(workspace, 'out/result.pdf', 'output')).toBe(path.join(workspace, 'out/result.pdf'));
  });

  test('handles workspace aliases and rejects escaping directories', () => {
    const root = makeWorkspace();
    const alias = path.join(makeWorkspace(), 'alias');
    symlinkSync(root, alias, 'junction');
    expect(resolveDarklineWorkspacePath(alias, 'input.pdf')).toBe(path.join(root, 'input.pdf'));
    expect(resolveDarklineWorkspacePath(alias, 'out/test.pdf', 'output')).toBe(path.join(root, 'out/test.pdf'));
    symlinkSync(makeWorkspace(), path.join(root, 'outside'), 'junction');
    expect(() => resolveDarklineWorkspacePath(alias, 'outside/file.pdf', 'output')).toThrowError(DarklineError);
  });

  test.skipIf(process.platform === 'win32')('rejects traversal and symlink escape', () => {
    const workspace = makeWorkspace();
    expect(() => resolveDarklineWorkspacePath(workspace, '../outside.pdf')).toThrowError(DarklineError);
    const outside = mkdtempSync(path.join(os.tmpdir(), 'lobster-darkline-outside-'));
    tempDirs.push(outside);
    writeFileSync(path.join(outside, 'secret.pdf'), 'secret');
    symlinkSync(path.join(outside, 'secret.pdf'), path.join(workspace, 'linked.pdf'));
    expect(() => resolveDarklineWorkspacePath(workspace, 'linked.pdf')).toThrowError(DarklineError);
    symlinkSync(path.join(outside, 'missing.pdf'), path.join(workspace, 'dangling.pdf'));
    expect(() => resolveDarklineWorkspacePath(workspace, 'dangling.pdf', 'output')).toThrowError(DarklineError);
  });
});

describe('resolveBundledDarklineExecutable', () => {
  test('finds the platform resource for a packaged target', () => {
    const workspace = makeWorkspace();
    const resources = path.join(workspace, 'resources');
    const executable = path.join(resources, 'darkline', 'mac-arm64', 'darkline');
    mkdirSync(path.dirname(executable), { recursive: true });
    writeFileSync(executable, 'binary');
    expect(resolveBundledDarklineExecutable('darwin', 'arm64', resources, workspace)).toBe(executable);
    expect(resolveBundledDarklineExecutable('win32', 'ia32', resources, workspace)).toBeUndefined();
  });

  test.each(['x64', 'arm64'])('resolves Windows %s executables', arch => {
    const workspace = makeWorkspace();
    const executable = path.join(workspace, 'darkline', 'win-' + arch, 'darkline.exe');
    mkdirSync(path.dirname(executable), { recursive: true });
    writeFileSync(executable, 'binary');
    expect(resolveBundledDarklineExecutable('win32', arch, workspace)).toBe(executable);
  });

  test('resolves Linux ARM64 resources when the package targets that architecture', () => {
    const workspace = makeWorkspace();
    const resources = path.join(workspace, 'resources');
    const executable = path.join(resources, 'darkline', 'linux-arm64', 'darkline');
    mkdirSync(path.dirname(executable), { recursive: true });
    writeFileSync(executable, 'binary');
    expect(resolveBundledDarklineExecutable('linux', 'arm64', resources, workspace)).toBe(executable);
  });
});

describe('DarklineManager', () => {
  test('builds a confined export command', () => {
    const workspace = makeWorkspace();
    const manager = new DarklineManager({ executablePath: makeFakeCli() });
    const args = manager.buildArguments({
      operation: DarklineOperation.Export,
      filePath: 'input.pdf',
      outputPath: 'out/result.md',
      format: 'md',
    }, workspace);
    expect(args).toEqual([
      '--json', '--quiet', 'export', '--to', 'md', '--output', path.join(workspace, 'out/result.md'), path.join(workspace, 'input.pdf'),
    ]);
  });

  test('protects search terms that look like CLI options', () => {
    const args = new DarklineManager().buildArguments({
      operation: DarklineOperation.Search, filePath: 'input.pdf', query: '--help',
    }, makeWorkspace());
    expect(args.at(-3)).toBe('--');
    expect(args.at(-1)).toBe('--help');
  });
});

// The CLI fixture uses a POSIX shell. The filesystem and argument tests run on Windows too.
describe.skipIf(process.platform === 'win32')('Darkline subprocess', () => {
  test('runs the local CLI and parses JSON', async () => {
    const workspace = makeWorkspace();
    const manager = new DarklineManager({ executablePath: makeFakeCli() });
    await expect(manager.execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .resolves.toMatchObject({ operation: DarklineOperation.Info, data: { ok: true } });
  });

  test('treats exit 1 as a change report only for diff', async () => {
    const workspace = makeWorkspace();
    const manager = new DarklineManager({ executablePath: makeFakeCli(), env: { DARKLINE_TEST_MODE: 'different' } });
    await expect(manager.execute({
      operation: DarklineOperation.Diff, filePath: 'input.pdf', secondFilePath: 'second.pdf',
    }, workspace)).resolves.toMatchObject({ data: { identical: false } });
    await expect(manager.execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.ProcessFailed });
  });

  test('reports missing executable, nonzero exit, invalid JSON, timeout and output limits', async () => {
    const workspace = makeWorkspace();
    const missing = new DarklineManager({ executablePath: path.join(workspace, 'missing-darkline') });
    await expect(missing.execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.MissingExecutable });

    const cli = makeFakeCli();
    await expect(new DarklineManager({ executablePath: cli, env: { DARKLINE_TEST_MODE: 'fail' } })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.ProcessFailed });
    await expect(new DarklineManager({ executablePath: cli, env: { DARKLINE_TEST_MODE: 'invalid' } })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.InvalidJson });
    await expect(new DarklineManager({ executablePath: cli, timeoutMs: 20, env: { DARKLINE_TEST_MODE: 'timeout' } })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.Timeout });
    await expect(new DarklineManager({ executablePath: cli, maxOutputBytes: 100, env: { DARKLINE_TEST_MODE: 'large' } })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace))
      .rejects.toMatchObject({ code: DarklineErrorCode.OutputLimit });
  });

  test('honours cancellation', async () => {
    const workspace = makeWorkspace();
    const controller = new AbortController();
    const promise = new DarklineManager({ executablePath: makeFakeCli(), env: { DARKLINE_TEST_MODE: 'timeout' } })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: DarklineErrorCode.Cancelled });

    const alreadyCancelled = new AbortController();
    alreadyCancelled.abort();
    await expect(new DarklineManager({ executablePath: makeFakeCli() })
      .execute({ operation: DarklineOperation.Info, filePath: 'input.pdf' }, workspace, alreadyCancelled.signal))
      .rejects.toMatchObject({ code: DarklineErrorCode.Cancelled });
  });
});

describe('stageDarklineWrite', () => {
  test('accepts JSON export with empty stdout only when the file was written', async () => {
    const target = path.join(makeWorkspace(), 'out', 'data.json');
    const result = await stageDarklineWrite(target, async (cwd, name) => {
      writeFileSync(path.join(cwd, name), '{}');
      return null;
    });
    expect(result.outputPath).toBe(target);
    expect(readFileSync(target, 'utf8')).toBe('{}');
    await expect(stageDarklineWrite(target, async () => null)).rejects.toThrow();
  });

  test('keeps existing split files and reports actual destinations', async () => {
    const dir = path.join(makeWorkspace(), 'out');
    const existing = path.join(dir, 'part-1.pdf');
    writeFileSync(existing, 'original');
    const result = await stageDarklineWrite(path.join(dir, 'part-{n}.pdf'), async cwd => {
      const outputs = ['part-1.pdf', 'part-2.pdf'].map(file => ({ path: file }));
      for (const item of outputs) writeFileSync(path.join(cwd, item.path), 'copy');
      return { outputs };
    });
    expect(readFileSync(existing, 'utf8')).toBe('original');
    expect(readFileSync(result.outputPath, 'utf8')).toBe('copy');
    expect(result.data.outputs?.map(item => item.path)).toEqual([
      path.join(dir, 'part-1 (2).pdf'), path.join(dir, 'part-2.pdf'),
    ]);
    expect(readdirSync(dir)).toHaveLength(3);
  });

  test('rolls back previously published parts if another part is missing', async () => {
    const dir = path.join(makeWorkspace(), 'out');
    await expect(stageDarklineWrite(path.join(dir, 'part-{n}.pdf'), async cwd => {
      writeFileSync(path.join(cwd, 'part-1.pdf'), 'copy');
      return { outputs: [{ path: 'part-1.pdf' }, { path: 'missing.pdf' }] };
    })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
