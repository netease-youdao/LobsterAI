/**
 * Pure helpers for `@lobsterai/dsh-bundle`'s delivery witness plugin.
 * Zero DSH peer imports so Vitest can test them directly.
 */

import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

export const DELIVER_FILE_TOOL = 'lobster_deliver_file';
export const DSH_ARTIFACTS_DIR_KEY = 'DSH_ARTIFACTS_DIR';
export const DELIVERY_WITNESS_BRIDGE_PATH = '/dsh-bridge/delivery-witness';
export const COWORK_TEMP_DIR_NAME = '.cowork-temp';
export const COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME = 'run-artifacts';
export const SAFE_RUN_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;
export const MAX_WITNESS_TARGETS = 16;

export const WITNESSED_MUTATION_TOOLS = new Set([
  'write',
  'edit',
  'apply_patch',
  'mcp__lobster-word__word_edit',
  'mcp__lobster-excel__excel_edit',
  'mcp__lobster-ppt__ppt_edit',
]);

const PATCH_PATH_RE = /^\*\*\* (?:(?:Update|Add) File|Move to):\s+(.+)$/gmu;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;

function resolveCandidate(rawPath, workdir) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || /^(?:\/\/|\\\\)/u.test(trimmed)) return null;
  if (isAbsolute(trimmed)) return resolve(trimmed);
  if (typeof workdir !== 'string' || !workdir.trim() || !isAbsolute(workdir.trim())) return null;
  return resolve(workdir.trim(), trimmed);
}

/**
 * Extract concrete destination file paths targeted by a native mutation or Office edit tool.
 * Never parses shell commands or trusts arbitrary stdout.
 * @param {string} toolName
 * @param {unknown} args
 * @param {string | undefined} workdir
 * @returns {string[]}
 */
export function extractMutationTargetPaths(toolName, args, workdir) {
  if (!WITNESSED_MUTATION_TOOLS.has(toolName) || !args || typeof args !== 'object' || Array.isArray(args)) {
    return [];
  }
  const record = /** @type {Record<string, unknown>} */ (args);
  const paths = new Set();
  if (toolName === 'apply_patch') {
    const patchText = typeof record.input === 'string'
      ? record.input
      : typeof record.patch === 'string'
        ? record.patch
        : '';
    PATCH_PATH_RE.lastIndex = 0;
    let match;
    while ((match = PATCH_PATH_RE.exec(patchText)) !== null && paths.size < MAX_WITNESS_TARGETS) {
      const candidate = resolveCandidate(match[1], workdir);
      if (candidate) paths.add(candidate);
    }
    return [...paths];
  }
  const raw = typeof record.file_path === 'string'
    ? record.file_path
    : typeof record.path === 'string'
      ? record.path
      : undefined;
  const candidate = resolveCandidate(raw, workdir);
  if (candidate) paths.add(candidate);
  return [...paths];
}

function assertPlainDirIfExists(dirPath) {
  try {
    const stat = lstatSync(dirPath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

/**
 * Lazily create `<workspaceDir>/.cowork-temp/run-artifacts/<runId>` with symlink checks
 * and a `.gitignore` marker so staging drafts remain writable across sandbox backends
 * (macOS Seatbelt, Linux bwrap/Landlock, and Windows workspace-write).
 * @param {string} workspaceDir
 * @param {string} runId
 * @returns {string | null}
 */
export function ensureRunArtifactsDir(workspaceDir, runId) {
  if (typeof workspaceDir !== 'string' || !workspaceDir.trim() || !isAbsolute(workspaceDir.trim())) {
    return null;
  }
  if (typeof runId !== 'string' || !SAFE_RUN_ID_RE.test(runId)) {
    return null;
  }
  try {
    const rootStat = lstatSync(workspaceDir);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null;
    const canonicalRoot = typeof realpathSync.native === 'function'
      ? realpathSync.native(workspaceDir)
      : realpathSync(workspaceDir);
    const tempRoot = join(canonicalRoot, COWORK_TEMP_DIR_NAME);
    const artifactsRoot = join(tempRoot, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME);
    const runDir = join(artifactsRoot, runId);
    if (!assertPlainDirIfExists(tempRoot) || !assertPlainDirIfExists(artifactsRoot) || !assertPlainDirIfExists(runDir)) {
      return null;
    }
    mkdirSync(tempRoot, { recursive: true });
    try {
      writeFileSync(join(tempRoot, '.gitignore'), '*\n', { flag: 'wx', encoding: 'utf8' });
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    return assertPlainDirIfExists(runDir) ? runDir : null;
  } catch {
    return null;
  }
}

export function formatStatIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}
