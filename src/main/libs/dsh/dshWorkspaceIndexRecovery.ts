import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { assertProfileDirectory, profileFileStat, readProfileFile, writeProfileFile } from './dshProfileFiles';
import { profileRecoveryDirectory } from './dshProfileRecovery';

export const DSH_STORAGES_DIR_NAME = 'storages';
export const DSH_WORKSPACE_STORAGE_FILENAME = 'workspace.json';
export const DSH_AGENT_WORKSPACES_STATE_FILENAME = 'lobsterai-agent-workspaces.json';

const LEGACY_DOMAINS = [DSH_WORKSPACE_STORAGE_FILENAME, 'schedule.json'] as const;

// DSH serializes its unit header first. Read only the header on normal v3 boots.
// Nonstandard key order goes through the full check before the first conversion.
function isCurrentStorage(file: string): boolean {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const header = Buffer.alloc(256);
    const bytes = fs.readSync(fd, header, 0, header.length, 0);
    return /^\s*\{\s*"unit"\s*:\s*\{\s*"name"\s*:\s*"(?:workspace|schedule)"\s*,\s*"version"\s*:\s*3\s*\}/.test(
      header.toString('utf8', 0, bytes),
    );
  } finally {
    fs.closeSync(fd);
  }
}

/** Keep the pre-0.4 JSON indexes before DSH rewrites them. Never restore over newer data. */
export function preserveLegacyWorkspaceStorage(dshHomeDir: string, profileDir: string): void {
  const storages = path.join(dshHomeDir, DSH_STORAGES_DIR_NAME);
  assertProfileDirectory(dshHomeDir);
  assertProfileDirectory(storages);
  const recovery = profileRecoveryDirectory(profileDir);
  for (const name of LEGACY_DOMAINS) {
    const file = path.join(storages, name);
    if (!profileFileStat(file) || isCurrentStorage(file)) continue;
    for (const dir of [path.dirname(profileDir), profileDir, recovery]) assertProfileDirectory(dir);
    const backup = path.join(recovery, 'pre-v3-' + name + '.bak');
    if (profileFileStat(backup)) continue;
    const image = readProfileFile(file, Number.MAX_SAFE_INTEGER);
    if (!image) continue;
    let unit;
    try {
      unit = JSON.parse(image.data.toString('utf8'))?.unit;
    } catch {
      // Keep the original corruption diagnostic and quarantine flow.
      continue;
    }
    if (unit?.name !== path.basename(name, '.json') || ![1, 2].includes(unit.version)) continue;
    fs.mkdirSync(recovery, { recursive: true, mode: 0o700 });
    writeProfileFile(backup, image.data, null);
  }
}

export const WorkspaceIndexQuarantineReason = {
  Quarantined: 'quarantined',
  Missing: 'missing',
  NotAFile: 'not_a_file',
  Failed: 'failed',
} as const;
export type WorkspaceIndexQuarantineReason =
  typeof WorkspaceIndexQuarantineReason[keyof typeof WorkspaceIndexQuarantineReason];

export interface WorkspaceIndexQuarantineResult {
  quarantined: boolean;
  reason: WorkspaceIndexQuarantineReason;
  backupPath?: string;
  errorCode?: string;
}

const WORKSPACE_STORAGE_FAILURE_PATTERNS: readonly RegExp[] = [
  /workspace \(@deepseek-ai\/dsh-workspace\):\s*(?:Error:\s*workspace domain is inconsistent:|DomainError:\s*domain ['"]workspace['"]:|SyntaxError:)/i,
  /\[workspace-registry\]\s*(?:Error:\s*workspace domain is inconsistent:|DomainError:\s*domain ['"]workspace['"]:|SyntaxError:)/i,
];

const SESSION_CONTROLLER_UNAVAILABLE_PATTERN =
  /active Service ["']sessionController["'] is unavailable/i;

/**
 * Matches only explicit `@deepseek-ai/dsh-workspace` storage corruption or
 * structural domain inconsistency diagnostics emitted on host stderr.
 */
export function isWorkspaceRegistryStorageFailure(line: string): boolean {
  if (!line) return false;
  return WORKSPACE_STORAGE_FAILURE_PATTERNS.some(pattern => pattern.test(line));
}

export function isSessionControllerUnavailableError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? '');
  return SESSION_CONTROLLER_UNAVAILABLE_PATTERN.test(text);
}

/**
 * Atomically backs up and quarantines a corrupted or inconsistent
 * `<dshHomeDir>/storages/workspace.json` so DSH can re-bootstrap the workspace
 * index losslessly from `sessions/` on the next startup. Never deletes chats.
 */
export function backupAndQuarantineWorkspaceIndex(
  dshHomeDir: string,
  profileDir: string,
): WorkspaceIndexQuarantineResult {
  try {
    assertProfileDirectory(dshHomeDir);
    const storagesDir = path.join(dshHomeDir, DSH_STORAGES_DIR_NAME);
    assertProfileDirectory(storagesDir);
    const workspaceFile = path.join(storagesDir, DSH_WORKSPACE_STORAGE_FILENAME);

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(workspaceFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { quarantined: false, reason: WorkspaceIndexQuarantineReason.Missing };
      }
      throw error;
    }
    if (!stat.isFile()) {
      return { quarantined: false, reason: WorkspaceIndexQuarantineReason.NotAFile };
    }

    assertProfileDirectory(path.dirname(profileDir));
    assertProfileDirectory(profileDir);
    const recoveryDir = profileRecoveryDirectory(profileDir);
    assertProfileDirectory(recoveryDir);
    fs.mkdirSync(recoveryDir, { recursive: true, mode: 0o700 });

    const backupPath = path.join(
      recoveryDir,
      `workspace-${Date.now()}-${randomUUID()}.json.bak`,
    );
    fs.renameSync(workspaceFile, backupPath);
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(backupPath, 0o600);
      } catch {
        // Preserve existing mode when chmod is restricted.
      }
    }

    // Clear the empty-agent-directory registration cache so configured agent
    // workspaces without sessions are re-registered cleanly after bootstrap.
    const agentWorkspacesState = path.join(dshHomeDir, DSH_AGENT_WORKSPACES_STATE_FILENAME);
    try {
      const stateStat = fs.lstatSync(agentWorkspacesState);
      if (stateStat.isFile()) {
        fs.unlinkSync(agentWorkspacesState);
      }
    } catch {
      // Optional cache file; ignore missing or inaccessible state.
    }

    return {
      quarantined: true,
      reason: WorkspaceIndexQuarantineReason.Quarantined,
      backupPath,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    console.warn('[DshStartup] Failed to quarantine workspace index:', code);
    return {
      quarantined: false,
      reason: WorkspaceIndexQuarantineReason.Failed,
      errorCode: code,
    };
  }
}
