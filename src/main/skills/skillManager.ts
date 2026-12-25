import { execSync, spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import { app, BrowserWindow, session } from 'electron';
import extractZip from 'extract-zip';
import fs from 'fs';
import path from 'path';

import { ComputerUseSkillId } from '../../shared/computerUse/constants';
import { isCliConnectorId } from '../../shared/mcp/cliConnector';
import {
  CoreSkillId,
  EMAIL_SKILL_CONFIG_DIR_NAME,
  SkillLoadIssue,
} from '../../shared/skills/constants';
import { SkinPackSkillId } from '../../shared/skin/kit';
import { isComputerUseKitInstalled } from '../computerUse/computerUseKit';
import { cpRecursiveSync } from '../fsCompat';
import { t } from '../i18n';
import { getElectronNodeRuntimePath } from '../libs/coworkUtil';
import { withReadOnlyGitKeychain } from '../libs/macGitKeychain';
import { resolveNodeRuntimeForSpawn } from '../libs/nodeRuntime';
import { appendPythonRuntimeToEnv } from '../libs/pythonRuntime';
import { mergeReports,scanMultipleSkillDirs } from '../libs/skillSecurity/skillSecurityScanner';
import type { SecurityReportAction,SkillSecurityReport } from '../libs/skillSecurity/skillSecurityTypes';
import {
  isSkinPackKitInstalled,
  syncSkinCreatorSkillOnStartup,
} from '../skins/skinPackSkillResources';
import { SqliteStore } from '../sqliteStore';
import { removeRetiredBundledSkills, removeRetiredSkillEntries, RETIRED_BUNDLED_SKILL_IDS } from './retiredBundledSkills';
import {
  createSkillChangeBatch,
  type SkillChangeBatch,
  SkillChangeSource,
  SkillWatchDiagnostics,
  SkillWatchScope,
} from './skillChangeDiagnostics';
import { loadSkillFrontmatterYaml } from './skillFrontmatter';
import { resolveSkillInstallTarget, resolveWithin } from './skillInstallTarget';
import { readSkillWatchSnapshot, type SkillWatchSnapshot } from './skillWatchSnapshot';

/**
 * Resolve the user's login shell PATH on macOS/Linux.
 * Packaged Electron apps on macOS don't inherit the user's shell profile,
 * so node/npm won't be in PATH unless we resolve it explicitly.
 */
function resolveUserShellPath(): string | null {
  if (process.platform === 'win32') return null;

  try {
    const shell = process.env.SHELL || '/bin/bash';
    // Use non-interactive login shell to avoid side effects in interactive startup scripts.
    const result = execSync(`${shell} -lc 'echo __PATH__=$PATH'`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env },
    });
    const match = result.match(/__PATH__=(.+)/);
    return match ? match[1].trim() : null;
  } catch (error) {
    console.warn('[skills] Failed to resolve user shell PATH:', error);
    return null;
  }
}

/**
 * Check if a command exists in the given environment.
 */
function hasCommand(command: string, env: NodeJS.ProcessEnv): boolean {
  const isWin = process.platform === 'win32';
  const checker = isWin ? 'where' : 'which';
  // On Windows, use shell: true so cmd.exe resolves PATH correctly
  // (avoids issues with duplicated PATH/Path keys in env)
  const result = spawnSync(checker, [command], {
    stdio: 'pipe',
    env,
    shell: isWin,
    timeout: 5000,
  });
  if (result.status !== 0) {
    console.log(`[skills] hasCommand('${command}'): not found (status=${result.status}, error=${result.error?.message || 'none'})`);
  }
  return result.status === 0;
}

/**
 * Normalize the PATH key in an env object on Windows.
 * Windows env vars are case-insensitive, but JS objects are case-sensitive.
 * After spreading process.env, the key might be "Path" or "PATH".
 * We normalize to "PATH" to avoid issues with duplicate keys.
 */
function normalizePathKey(env: Record<string, string | undefined>): void {
  if (process.platform !== 'win32') return;

  const pathKeys = Object.keys(env).filter(k => k.toLowerCase() === 'path');
  if (pathKeys.length <= 1) return;

  // Merge all PATH-like values (separated by ;), then remove duplicates
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const key of pathKeys) {
    const value = env[key];
    if (!value) continue;
    for (const entry of value.split(';')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const normalized = trimmed.toLowerCase().replace(/[\\/]+$/, '');
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      merged.push(trimmed);
    }
    if (key !== 'PATH') {
      delete env[key];
    }
  }
  env.PATH = merged.join(';');
}

const EMAIL_ADDRESS_LOG_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function redactEmailValueForLog(value: string): string {
  return value.replace(EMAIL_ADDRESS_LOG_PATTERN, email => {
    const [local, domain] = email.split('@');
    if (!domain) return '[redacted-email]';
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}${local.length > 2 ? '***' : '*'}@${domain}`;
  });
}

function buildSafeEmailConnectivityConfigForLog(
  config: Record<string, string>
): Record<string, string> {
  const safeConfig = { ...config };
  const secretKeys = ['IMAP_PASS', 'SMTP_PASS'];
  const emailKeys = ['IMAP_USER', 'SMTP_USER', 'SMTP_FROM'];

  secretKeys.forEach(key => {
    if (safeConfig[key]) safeConfig[key] = '***';
  });
  emailKeys.forEach(key => {
    if (safeConfig[key]) safeConfig[key] = redactEmailValueForLog(safeConfig[key]);
  });

  return safeConfig;
}

/**
 * Resolve the latest Windows system PATH from the registry.
 * When an Electron app is launched from Start Menu or Explorer,
 * process.env.PATH may be stale (missing tools installed after Explorer started).
 */
function resolveWindowsRegistryPath(): string | null {
  if (process.platform !== 'win32') return null;

  try {
    const machinePath = execSync(
      'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" /v Path',
      { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const userPath = execSync(
      'reg query "HKCU\\Environment" /v Path',
      { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }
    );

    const extract = (output: string): string => {
      const match = output.match(/Path\s+REG_(?:EXPAND_)?SZ\s+(.+)/i);
      return match ? match[1].trim() : '';
    };

    const combined = [extract(machinePath), extract(userPath)].filter(Boolean).join(';');
    return combined || null;
  } catch {
    return null;
  }
}

function isWindowsDeletePermissionError(error: unknown): boolean {
  if (process.platform !== 'win32') return false;
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

function tryWindowsDeleteFallbackAsync(targetDir: string): Promise<{ success: boolean; detail?: string }> {
  if (process.platform !== 'win32') return Promise.resolve({ success: false, detail: 'not-windows' });

  return new Promise<void>(resolve => setTimeout(resolve, 50)).then(() => {
    const escapedPath = targetDir.replace(/"/g, '""');
    const command = `icacls "${escapedPath}" /reset /t /c >nul 2>&1 & attrib -r -s -h "${escapedPath}" /s /d >nul 2>&1 & rmdir /s /q "${escapedPath}"`;

    return new Promise<{ success: boolean; detail?: string }>((resolve) => {
      let settled = false;
      const settle = (result: { success: boolean; detail?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const child = spawn('cmd.exe', ['/d', '/s', '/c', command], {
        stdio: 'pipe',
        windowsHide: true,
      });

      let stderr = '';
      let stdout = '';
      child.stderr?.on('data', (data: Buffer) => { stderr += data.toString('utf-8'); });
      child.stdout?.on('data', (data: Buffer) => { stdout += data.toString('utf-8'); });

      const timer = setTimeout(() => {
        child.kill();
        settle({ success: false, detail: 'timeout' });
      }, 10000);

      child.on('close', () => {
        clearTimeout(timer);
        if (!fs.existsSync(targetDir)) {
          settle({ success: true });
        } else {
          const detail = stderr.trim() || stdout.trim() || 'unknown';
          settle({ success: false, detail });
        }
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        settle({ success: false, detail: err.message });
      });
    });
  });
}

function normalizeWindowsSkillDirectoryAttrs(targetDir: string): { success: boolean; detail?: string } {
  if (process.platform !== 'win32') return { success: true };

  const escapedPath = targetDir.replace(/"/g, '""');
  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `attrib -r -s -h "${escapedPath}" /s /d`], {
    stdio: 'pipe',
    windowsHide: true,
    timeout: 10000,
  });

  if (result.status === 0) {
    return { success: true };
  }

  const stderr = result.stderr?.toString('utf-8').trim();
  const stdout = result.stdout?.toString('utf-8').trim();
  const detail = stderr || stdout || result.error?.message || `status=${result.status ?? 'null'}`;
  return { success: false, detail };
}

/**
 * Build an environment for spawning skill scripts.
 * Merges the user's shell PATH with the current process environment.
 */
function buildSkillEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };

  // Normalize PATH key casing on Windows to avoid duplicate PATH/Path issues
  normalizePathKey(env);

  // Ensure HOME is available for tools (e.g. clawhub CLI) that persist state
  // under the user's home directory. Without this, some runtimes may resolve
  // to root ("/.clawhub") in packaged apps.
  if (!env.HOME) {
    env.HOME = app.getPath('home');
    console.debug('[skills] HOME was unset; using Electron user home directory');
  }
  if (process.platform === 'win32' && !env.USERPROFILE) {
    env.USERPROFILE = env.HOME;
    console.debug('[skills] USERPROFILE was unset; aligned with HOME for skill subprocesses');
  }

  if (app.isPackaged) {
    if (process.platform === 'win32') {
      // On Windows, merge the latest PATH from the registry to pick up
      // tools installed after the Electron app (or Explorer) was started.
      const registryPath = resolveWindowsRegistryPath();
      if (registryPath) {
        const currentPath = env.PATH || '';
        const seen = new Set(currentPath.toLowerCase().split(';').map(s => s.trim().replace(/[\\/]+$/, '')).filter(Boolean));
        const extra: string[] = [];
        for (const entry of registryPath.split(';')) {
          const trimmed = entry.trim();
          if (!trimmed) continue;
          const key = trimmed.toLowerCase().replace(/[\\/]+$/, '');
          if (!seen.has(key)) {
            seen.add(key);
            extra.push(trimmed);
          }
        }
        if (extra.length > 0) {
          env.PATH = currentPath ? `${currentPath};${extra.join(';')}` : extra.join(';');
          console.log('[skills] Merged registry PATH entries for skill scripts');
        }
      }

      // Append common Windows Node.js installation paths as fallback
      const commonWinPaths = [
        'C:\\Program Files\\nodejs',
        'C:\\Program Files (x86)\\nodejs',
        `${env.APPDATA || ''}\\npm`,
        `${env.LOCALAPPDATA || ''}\\Programs\\nodejs`,
      ].filter(Boolean);

      const pathSet = new Set((env.PATH || '').toLowerCase().split(';').map(s => s.trim().replace(/[\\/]+$/, '')));
      const missingPaths = commonWinPaths.filter(p => !pathSet.has(p.toLowerCase().replace(/[\\/]+$/, '')));
      if (missingPaths.length > 0) {
        env.PATH = env.PATH ? `${env.PATH};${missingPaths.join(';')}` : missingPaths.join(';');
      }
    } else {
      // Resolve user's shell PATH to find npm/node (macOS/Linux)
      const userPath = resolveUserShellPath();
      if (userPath) {
        env.PATH = userPath;
        console.log('[skills] Resolved user shell PATH for skill scripts');
      } else {
        // Fallback: append common node installation paths
        const commonPaths = [
          '/usr/local/bin',
          '/opt/homebrew/bin',
          `${env.HOME}/.nvm/current/bin`,
          `${env.HOME}/.volta/bin`,
          `${env.HOME}/.fnm/current/bin`,
        ];
        env.PATH = [env.PATH, ...commonPaths].filter(Boolean).join(':');
        console.log('[skills] Using fallback PATH for skill scripts');
      }
    }
  }

  // Expose Electron executable so skill scripts can run JS with ELECTRON_RUN_AS_NODE
  // even when system Node.js is not installed.
  env.LOBSTERAI_ELECTRON_PATH = getElectronNodeRuntimePath();
  appendPythonRuntimeToEnv(env);

  // Re-normalize after appendPythonRuntimeToEnv may have added a PATH key
  normalizePathKey(env);

  return env;
}

export type SkillRecord = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  connectorInstalled?: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  canDisable: boolean;
  modelInvocable: boolean;
  userInvocable: boolean;
  updatedAt: number;
  prompt: string;
  skillPath: string;
  version?: string;
  loadIssue?: SkillLoadIssue;
};

export type SkillDownloadOptions = {
  skipSecurityScan?: boolean;
  expectedSha256?: string;
};

type SkillStateMap = Record<string, { enabled: boolean; connectorInstalled?: boolean }>;

function nextSkillState(id: string, enabled: boolean, previous?: SkillStateMap[string], disconnectConnector = false): SkillStateMap[string] {
  // Enabled connectors are already installed. Remember membership when paused,
  // while leaving untouched bundled skills and explicitly disconnected ones out.
  if (!enabled && !disconnectConnector && isCliConnectorId(id) && (previous?.enabled || previous?.connectorInstalled)) {
    return { enabled, connectorInstalled: true };
  }
  return { enabled };
}

type EmailConnectivityCheckCode = 'imap_connection' | 'smtp_connection';
type EmailConnectivityCheckLevel = 'pass' | 'fail';
type EmailConnectivityVerdict = 'pass' | 'fail';

type EmailConnectivityCheck = {
  code: EmailConnectivityCheckCode;
  level: EmailConnectivityCheckLevel;
  message: string;
  durationMs: number;
};

type EmailConnectivityTestResult = {
  testedAt: number;
  verdict: EmailConnectivityVerdict;
  checks: EmailConnectivityCheck[];
};

export interface EmailSkillAccountConfig {
  id: string;
  name: string;
  enabled: boolean;
  provider?: string;
  email: string;
  password?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  imapRejectUnauthorized?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpRejectUnauthorized?: boolean;
  smtpFrom?: string;
  mailbox?: string;
  requireSendConfirmation?: boolean;
}

export interface EmailSkillAccountsConfig {
  version: 1;
  defaultAccountId: string;
  accounts: EmailSkillAccountConfig[];
}

type SkillDefaultConfig = {
  order?: number;
  enabled?: boolean;
  alwaysEnabled?: boolean;
};

type SkillsConfig = {
  version: number;
  description?: string;
  defaults: Record<string, SkillDefaultConfig>;
};

export interface OpenClawSkillStatusEntry {
  name: string;
  description: string;
  source: string;
  bundled: boolean;
  filePath: string;
  baseDir: string;
  skillKey: string;
  disabled?: boolean;
}

const SKILLS_DIR_NAME = 'SKILLs';
const SKILL_FILE_NAME = 'SKILL.md';
const SKILL_META_FILE_NAME = '_meta.json';
const SKILLS_CONFIG_FILE = 'skills.config.json';
const SKILL_STATE_KEY = 'skills_state';
const WATCH_DEBOUNCE_MS = 250;

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const parseFrontmatter = (
  raw: string,
  // Only used to name the file in the parse warning.
  sourcePath?: string,
): {
  frontmatter: Record<string, unknown>;
  content: string;
  // A frontmatter block exists but is not a YAML mapping, even after the
  // description repair. OpenClaw skips such a skill.
  invalidFrontmatter: boolean;
} => {
  const normalized = raw.replace(/^\uFEFF/, '');
  const match = normalized.match(FRONTMATTER_RE);
  if (!match) {
    return { frontmatter: {}, content: normalized, invalidFrontmatter: false };
  }

  let frontmatter: Record<string, unknown> = {};
  let invalidFrontmatter = false;
  try {
    const parsed = loadSkillFrontmatterYaml(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      frontmatter = parsed as Record<string, unknown>;
    } else if (parsed !== null && parsed !== undefined) {
      invalidFrontmatter = true;
    }
  } catch (e) {
    invalidFrontmatter = true;
    console.warn(`[skills] Failed to parse YAML frontmatter${sourcePath ? ` in ${sourcePath}` : ''}:`, e);
  }

  const content = normalized.slice(match[0].length);
  return { frontmatter, content, invalidFrontmatter };
};

/**
 * The checks OpenClaw's skill loader applies before it loads a SKILL.md:
 * parseable frontmatter and a non-empty description.
 */
const resolveSkillLoadIssue = (
  frontmatter: Record<string, unknown>,
  invalidFrontmatter: boolean,
): SkillLoadIssue | undefined => {
  if (invalidFrontmatter) return SkillLoadIssue.InvalidFrontmatter;
  const description = frontmatter.description;
  if (description === undefined || description === null || String(description).trim() === '') {
    return SkillLoadIssue.MissingDescription;
  }
  return undefined;
};

const isTruthy = (value?: unknown): boolean => {
  if (value === true) return true;
  if (!value) return false;
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === '1';
};

const parseFrontmatterBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return undefined;
};

const extractDescription = (content: string): string => {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.replace(/^#+\s*/, '');
  }
  return '';
};

const DEFAULT_SKILL_FOLDER_NAME = 'skill';

/** Folder-safe form of `name`, or '' when nothing usable is left. */
const sanitizeFolderName = (name: string): string => {
  return name.replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
};

const normalizeFolderName = (name: string): string => {
  return sanitizeFolderName(name) || DEFAULT_SKILL_FOLDER_NAME;
};

const isZipFile = (filePath: string): boolean => path.extname(filePath).toLowerCase() === '.zip';

/**
 * Prefixes of the temp directories that archives and packages are extracted into.
 * A skill directory carrying one of these names is the temp root itself, so its name
 * is random. Git and upgrade temp roots never hold SKILL.md directly and are not listed.
 */
const SkillTempDirPrefix = {
  Zip: 'lobsterai-skill-zip-',
  Npm: 'lobsterai-skill-npm-',
  Clawhub: 'lobsterai-skill-clawhub-',
} as const;

/** Directory inside a remote zip's temp root that the archive is extracted into. */
const REMOTE_ZIP_EXTRACT_DIR = 'remote-skill';

type InstallFolderNameHints = {
  /** Directories created while downloading or extracting; their names say nothing about the skill. */
  extractionRoots: string[];
  /** Name taken from the source itself: zip file, URL, npm package or ClawHub slug. */
  sourceName?: string;
};

const isTempExtractionRoot = (skillDir: string, extractionRoots: readonly string[]): boolean => {
  const baseName = path.basename(skillDir);
  if (Object.values(SkillTempDirPrefix).some(prefix => baseName.startsWith(prefix))) {
    return true;
  }
  const resolvedDir = path.resolve(skillDir);
  return extractionRoots.some(root => path.resolve(root) === resolvedDir);
};

const readSkillMetaFile = (skillDir: string): Record<string, unknown> | null => {
  try {
    const raw = fs.readFileSync(path.join(skillDir, SKILL_META_FILE_NAME), 'utf8');
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
};

const readFrontmatterName = (skillDir: string): unknown => {
  try {
    const skillFile = path.join(skillDir, SKILL_FILE_NAME);
    return parseFrontmatter(fs.readFileSync(skillFile, 'utf8'), skillFile).frontmatter.name;
  } catch {
    return undefined;
  }
};

const toFolderNameCandidate = (value: unknown): string => {
  return typeof value === 'string' || typeof value === 'number' ? sanitizeFolderName(String(value)) : '';
};

/**
 * Pick the folder name, which is also the skill id, for installing `skillDir`.
 * A directory with a real name keeps it. When SKILL.md sat at the archive root, the
 * directory is one of our temp extraction roots with a random name, so fall back to
 * the `_meta.json` slug, then the frontmatter name, then the source name.
 */
const resolveInstallFolderName = (skillDir: string, hints: InstallFolderNameHints): string => {
  if (!isTempExtractionRoot(skillDir, hints.extractionRoots)) {
    return normalizeFolderName(path.basename(skillDir));
  }
  return toFolderNameCandidate(readSkillMetaFile(skillDir)?.slug)
    || toFolderNameCandidate(readFrontmatterName(skillDir))
    || toFolderNameCandidate(hints.sourceName)
    || DEFAULT_SKILL_FOLDER_NAME;
};

/** Whether both directories carry a `_meta.json` for the same published release. */
/** Digest of a skill directory's relative file names and contents. Local zips
 * usually carry no release metadata, so identical content is what makes them
 * the same skill. */
const skillContentDigest = (dir: string): string | null => {
  const files: string[] = [];
  const walk = (current: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  };
  walk(dir);
  if (files.length === 0) return null;
  files.sort();
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(path.relative(dir, file).split(path.sep).join('/'));
    hash.update('\0');
    try {
      hash.update(fs.readFileSync(file));
    } catch {
      return null;
    }
    hash.update('\0');
  }
  return hash.digest('hex');
};

const sameSkillContent = (a: string, b: string): boolean => {
  const digestA = skillContentDigest(a);
  const digestB = skillContentDigest(b);
  return digestA !== null && digestA === digestB;
};

const isSameSkillRelease = (incomingDir: string, existingDir: string): boolean => {
  const incoming = readSkillMetaFile(incomingDir);
  const existing = readSkillMetaFile(existingDir);
  // Local zips carry no _meta.json. Without metadata on either side, identical
  // content is the only evidence that this is the same skill (issue #776).
  if (!incoming || !existing) return sameSkillContent(incomingDir, existingDir);
  if (typeof incoming.slug !== 'string' || !incoming.slug) return false;
  if (typeof incoming.version !== 'string' || !incoming.version) return false;
  return incoming.slug === existing.slug
    && incoming.version === existing.version
    && incoming.ownerId === existing.ownerId;
};

/**
 * Pick the directory under `root` to install `skillDir` into. A name taken by another
 * skill gets a numeric suffix. A name taken by the same release is reported as already
 * installed, so importing the same package again does not create a duplicate.
 */
const resolveInstallTarget = (
  root: string,
  folderName: string,
  skillDir: string,
  reservedIds?: ReadonlySet<string>,
): { targetDir: string; alreadyInstalled: boolean } =>
  resolveSkillInstallTarget(root, folderName, reservedIds, dir => isSameSkillRelease(skillDir, dir));

/**
 * Copy downloaded skill directories into `root` and return the ids they ended up under.
 * Shared by direct installs and installs confirmed after a security review.
 */
const installSkillDirs = (
  root: string,
  skillDirs: string[],
  nameHints: InstallFolderNameHints,
  reservedIds: ReadonlySet<string> = new Set(),
): string[] => {
  const installedIds: string[] = [];
  for (const skillDir of skillDirs) {
    const folderName = resolveInstallFolderName(skillDir, nameHints);
    const { targetDir, alreadyInstalled } = resolveInstallTarget(root, folderName, skillDir, reservedIds);
    installedIds.push(path.basename(targetDir));
    if (alreadyInstalled) {
      console.log('[skills] same release of "%s" already installed at %s, skipping copy', folderName, targetDir);
      continue;
    }
    cpRecursiveSync(skillDir, targetDir);
    const normalizeResult = normalizeWindowsSkillDirectoryAttrs(targetDir);
    if (normalizeResult.success) {
      console.log('[skills] install normalization applied for "%s" at %s', folderName, targetDir);
    } else {
      console.warn('[skills] install normalization failed for "%s" at %s: %s', folderName, targetDir, normalizeResult.detail || 'unknown');
    }
  }
  return installedIds;
};

const appendEnvPath = (current: string | undefined, entries: string[]): string => {
  const delimiter = process.platform === 'win32' ? ';' : ':';
  const existing = (current || '').split(delimiter).filter(Boolean);
  const merged = [...existing];
  entries.forEach(entry => {
    if (!entry || merged.includes(entry)) return;
    merged.push(entry);
  });
  return merged.join(delimiter);
};

const listWindowsCommandPaths = (command: string): string[] => {
  if (process.platform !== 'win32') return [];

  try {
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', command], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.status !== 0) return [];
    return result.stdout
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
};

const resolveWindowsGitExecutable = (): string | null => {
  if (process.platform !== 'win32') return null;

  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || '';

  const installedCandidates = [
    path.join(programFiles, 'Git', 'cmd', 'git.exe'),
    path.join(programFiles, 'Git', 'bin', 'git.exe'),
    path.join(programFilesX86, 'Git', 'cmd', 'git.exe'),
    path.join(programFilesX86, 'Git', 'bin', 'git.exe'),
    path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'),
    path.join(localAppData, 'Programs', 'Git', 'bin', 'git.exe'),
    path.join(userProfile, 'scoop', 'apps', 'git', 'current', 'cmd', 'git.exe'),
    path.join(userProfile, 'scoop', 'apps', 'git', 'current', 'bin', 'git.exe'),
    'C:\\Git\\cmd\\git.exe',
    'C:\\Git\\bin\\git.exe',
  ];

  for (const candidate of installedCandidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const whereCandidates = listWindowsCommandPaths('where git');
  for (const candidate of whereCandidates) {
    const normalized = candidate.trim();
    if (!normalized) continue;
    if (normalized.toLowerCase().endsWith('git.exe') && fs.existsSync(normalized)) {
      return normalized;
    }
  }

  const bundledRoots = app.isPackaged
    ? [path.join(process.resourcesPath, 'mingit')]
    : [
      path.join(__dirname, '..', '..', 'resources', 'mingit'),
      path.join(process.cwd(), 'resources', 'mingit'),
    ];

  for (const root of bundledRoots) {
    const bundledCandidates = [
      path.join(root, 'cmd', 'git.exe'),
      path.join(root, 'bin', 'git.exe'),
      path.join(root, 'mingw64', 'bin', 'git.exe'),
      path.join(root, 'usr', 'bin', 'git.exe'),
    ];
    for (const candidate of bundledCandidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
};

const resolveGitCommand = async (): Promise<{ command: string; env?: NodeJS.ProcessEnv }> => {
  if (process.platform === 'darwin') {
    return { command: 'git', env: await withReadOnlyGitKeychain(process.env) };
  }
  if (process.platform !== 'win32') {
    return { command: 'git' };
  }

  const gitExe = resolveWindowsGitExecutable();
  if (!gitExe) {
    return { command: 'git' };
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  const gitDir = path.dirname(gitExe);
  const gitRoot = path.dirname(gitDir);
  const candidateDirs = [
    gitDir,
    path.join(gitRoot, 'cmd'),
    path.join(gitRoot, 'bin'),
    path.join(gitRoot, 'mingw64', 'bin'),
    path.join(gitRoot, 'usr', 'bin'),
  ].filter(dir => fs.existsSync(dir));

  env.PATH = appendEnvPath(env.PATH, candidateDirs);
  return { command: gitExe, env };
};

/**
 * On Windows, ensure a Node.js --require init script that monkey-patches
 * child_process so all descendant processes inherit windowsHide: true.
 * Returns the script path, or null on non-Windows / failure.
 */
const WINDOWS_HIDE_SCRIPT = [
  "'use strict';",
  'if (process.platform === "win32") {',
  '  const cp = require("child_process");',
  '  const hide = (o) => {',
  '    if (o == null) return { windowsHide: true };',
  '    if (typeof o !== "object") return o;',
  '    if (Object.prototype.hasOwnProperty.call(o, "windowsHide")) return o;',
  '    return { ...o, windowsHide: true };',
  '  };',
  '  for (const fn of ["spawn", "spawnSync", "exec", "execFile", "fork"]) {',
  '    const orig = cp[fn];',
  '    if (typeof orig !== "function") continue;',
  '    cp[fn] = function (...a) {',
  '      const optsIdx = fn === "exec" ? 1 : fn === "fork" || fn === "spawn" || fn === "spawnSync" || fn === "execFile" ? 2 : 1;',
  '      if (a.length > optsIdx && typeof a[optsIdx] === "object" && a[optsIdx] !== null) {',
  '        a[optsIdx] = hide(a[optsIdx]);',
  '      } else if (a.length === optsIdx) {',
  '        a.push(hide(undefined));',
  '      }',
  '      return orig.apply(this, a);',
  '    };',
  '  }',
  '}',
].join('\n');

let _windowsHideScriptPath: string | null | undefined;

const ensureWindowsHideScript = (): string | null => {
  if (process.platform !== 'win32') return null;
  if (_windowsHideScriptPath !== undefined) return _windowsHideScriptPath;
  try {
    const dir = path.join(app.getPath('userData'), 'bin');
    fs.mkdirSync(dir, { recursive: true });
    const scriptPath = path.join(dir, 'skill_windows_hide.cjs');
    const existing = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
    if (existing !== WINDOWS_HIDE_SCRIPT) {
      fs.writeFileSync(scriptPath, WINDOWS_HIDE_SCRIPT, 'utf8');
    }
    _windowsHideScriptPath = scriptPath;
    return scriptPath;
  } catch {
    _windowsHideScriptPath = null;
    return null;
  }
};

const runCommand = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv }
): Promise<void> => new Promise((resolve, reject) => {
  const child = spawn(command, args, {
    cwd: options?.cwd,
    env: options?.env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });
  child.on('error', error => reject(error));
  child.on('close', code => {
    if (code === 0) {
      resolve();
      return;
    }
    reject(new Error(stderr.trim() || `Command failed with exit code ${code}`));
  });
});

type SkillScriptRunResult = {
  success: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  error?: string;
  spawnErrorCode?: string;
};

type SkillScriptRuntimeCandidate = {
  command: string;
  args: string[];
  extraEnv?: NodeJS.ProcessEnv;
};

function getSkillScriptRuntimeCandidates(env: NodeJS.ProcessEnv): SkillScriptRuntimeCandidate[] {
  const runtime = resolveNodeRuntimeForSpawn(env);
  return [{
    command: runtime.command,
    args: runtime.args,
    extraEnv: Object.keys(runtime.env).length > 0 ? runtime.env : undefined,
  }];
}

const runScriptWithTimeout = (options: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<SkillScriptRunResult> => new Promise((resolve) => {
  const startedAt = Date.now();
  const child = spawn(options.command, options.args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let settled = false;
  let timedOut = false;
  let stdout = '';
  let stderr = '';
  let forceKillTimer: NodeJS.Timeout | null = null;

  const settle = (result: SkillScriptRunResult) => {
    if (settled) return;
    settled = true;
    resolve(result);
  };

  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    forceKillTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 2000);
  }, options.timeoutMs);

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  child.on('error', (error: NodeJS.ErrnoException) => {
    clearTimeout(timeoutTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    settle({
      success: false,
      exitCode: null,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      durationMs: Date.now() - startedAt,
      timedOut,
      error: error.message,
      spawnErrorCode: error.code,
    });
  });

  child.on('close', (exitCode) => {
    clearTimeout(timeoutTimer);
    if (forceKillTimer) clearTimeout(forceKillTimer);
    settle({
      success: !timedOut && exitCode === 0,
      exitCode,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      durationMs: Date.now() - startedAt,
      timedOut,
      error: timedOut ? `Command timed out after ${options.timeoutMs}ms` : undefined,
    });
  });
});

const cleanupPathSafely = (targetPath: string | null): void => {
  if (!targetPath) return;
  try {
    fs.rmSync(targetPath, {
      recursive: true,
      force: true,
      maxRetries: process.platform === 'win32' ? 5 : 0,
      retryDelay: process.platform === 'win32' ? 200 : 0,
    });
  } catch (error) {
    console.warn('[skills] Failed to cleanup temporary directory:', targetPath, error);
  }
};

const listSkillDirs = (root: string): string[] => {
  if (!fs.existsSync(root)) return [];
  const skillFile = path.join(root, SKILL_FILE_NAME);
  if (fs.existsSync(skillFile)) {
    return [root];
  }

  const entries = fs.readdirSync(root);
  return entries
    .map(entry => path.join(root, entry))
    .filter((entryPath) => {
      try {
        const stat = fs.lstatSync(entryPath);
        if (!stat.isDirectory() && !stat.isSymbolicLink()) {
          return false;
        }
        return fs.existsSync(path.join(entryPath, SKILL_FILE_NAME));
      } catch {
        return false;
      }
    });
};

const collectSkillDirsFromSource = (source: string): string[] => {
  const resolved = path.resolve(source);
  if (fs.existsSync(path.join(resolved, SKILL_FILE_NAME))) {
    return [resolved];
  }

  const nestedRoot = path.join(resolved, SKILLS_DIR_NAME);
  if (fs.existsSync(nestedRoot) && fs.statSync(nestedRoot).isDirectory()) {
    const nestedSkills = listSkillDirs(nestedRoot);
    if (nestedSkills.length > 0) {
      return nestedSkills;
    }
  }

  const directSkills = listSkillDirs(resolved);
  if (directSkills.length > 0) {
    return directSkills;
  }

  return collectSkillDirsRecursively(resolved);
};

const collectSkillDirsRecursively = (root: string): string[] => {
  const resolvedRoot = path.resolve(root);
  if (!fs.existsSync(resolvedRoot)) return [];

  const matchedDirs: string[] = [];
  const queue: string[] = [resolvedRoot];
  const seen = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    const normalized = path.resolve(current);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(normalized);
    } catch {
      continue;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;

    if (fs.existsSync(path.join(normalized, SKILL_FILE_NAME))) {
      matchedDirs.push(normalized);
      continue;
    }

    let entries: string[] = [];
    try {
      entries = fs.readdirSync(normalized);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry || entry === '.git' || entry === 'node_modules') continue;
      queue.push(path.join(normalized, entry));
    }
  }

  return matchedDirs;
};

const deriveRepoName = (source: string): string => {
  const cleaned = source.replace(/[#?].*$/, '');
  const base = cleaned.split('/').filter(Boolean).pop() || 'skill';
  return normalizeFolderName(base.replace(/\.git$/, ''));
};

type NormalizedGitSource = {
  repoUrl: string;
  sourceSubpath?: string;
  ref?: string;
  repoNameHint?: string;
};

type GithubRepoSource = {
  owner: string;
  repo: string;
};

const extractErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const parseGithubRepoSource = (repoUrl: string): GithubRepoSource | null => {
  const trimmed = repoUrl.trim();

  const sshMatch = trimmed.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (sshMatch) {
    return {
      owner: sshMatch[1],
      repo: sshMatch[2],
    };
  }

  try {
    const parsedUrl = new URL(trimmed);
    if (!['github.com', 'www.github.com'].includes(parsedUrl.hostname.toLowerCase())) {
      return null;
    }

    const segments = parsedUrl.pathname
      .replace(/\.git$/i, '')
      .split('/')
      .filter(Boolean);
    if (segments.length < 2) {
      return null;
    }

    return {
      owner: segments[0],
      repo: segments[1],
    };
  } catch {
    return null;
  }
};

const downloadGithubArchive = async (
  source: GithubRepoSource,
  tempRoot: string,
  ref?: string
): Promise<string> => {
  const encodedRef = ref ? encodeURIComponent(ref) : '';
  const archiveUrlCandidates: Array<{ url: string; headers: Record<string, string> }> = [];

  if (encodedRef) {
    archiveUrlCandidates.push(
      {
        url: `https://github.com/${source.owner}/${source.repo}/archive/refs/heads/${encodedRef}.zip`,
        headers: { 'User-Agent': 'LobsterAI Skill Downloader' },
      },
      {
        url: `https://github.com/${source.owner}/${source.repo}/archive/refs/tags/${encodedRef}.zip`,
        headers: { 'User-Agent': 'LobsterAI Skill Downloader' },
      },
      {
        url: `https://github.com/${source.owner}/${source.repo}/archive/${encodedRef}.zip`,
        headers: { 'User-Agent': 'LobsterAI Skill Downloader' },
      }
    );
  }

  archiveUrlCandidates.push({
    url: `https://api.github.com/repos/${source.owner}/${source.repo}/zipball${encodedRef ? `/${encodedRef}` : ''}`,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'LobsterAI Skill Downloader',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  let buffer: Buffer | null = null;
  let lastError: string | null = null;

  for (const candidate of archiveUrlCandidates) {
    try {
      const response = await session.defaultSession.fetch(candidate.url, {
        method: 'GET',
        headers: candidate.headers,
      });

      if (!response.ok) {
        const detail = (await response.text()).trim();
        lastError = `Archive download failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`;
        continue;
      }

      buffer = Buffer.from(await response.arrayBuffer());
      break;
    } catch (error) {
      lastError = extractErrorMessage(error);
    }
  }

  if (!buffer) {
    throw new Error(lastError || 'Archive download failed');
  }

  const zipPath = path.join(tempRoot, 'github-archive.zip');
  const extractRoot = path.join(tempRoot, 'github-archive');
  fs.writeFileSync(zipPath, buffer);
  fs.mkdirSync(extractRoot, { recursive: true });
  await extractZip(zipPath, { dir: extractRoot });

  const extractedDirs = fs.readdirSync(extractRoot)
    .map(entry => path.join(extractRoot, entry))
    .filter(entryPath => {
      try {
        return fs.statSync(entryPath).isDirectory();
      } catch {
        return false;
      }
    });

  if (extractedDirs.length === 1) {
    return extractedDirs[0];
  }

  return extractRoot;
};

/**
 * Check if a source string looks like an npm package spec.
 * Supports: package-name, @scope/package, package@version, @scope/package@version
 */
const isNpmPackageSpec = (source: string): boolean => {
  // Must not be a local path, URL, or GitHub shorthand (owner/repo)
  if (source.startsWith('.') || source.startsWith('/') || source.startsWith('~')) return false;
  try { new URL(source); return false; } catch { /* not a URL, good */ }

  // Scoped package: @scope/name or @scope/name@version
  if (/^@[\w-]+\/[\w.-]+(@[\w.^~>=<*-]+)?$/.test(source)) return true;
  // Unscoped package: name or name@version (must not contain '/' which would be owner/repo)
  if (/^[\w.-]+(@[\w.^~>=<*-]+)?$/.test(source) && !source.includes('/')) return true;

  return false;
};

/**
 * Parse a clawhub.ai URL and extract the skill name.
 * Supports: /skills/{owner}/{name} and /skills/{name}
 */
const parseClawhubUrl = (source: string): { name: string } | null => {
  try {
    const url = new URL(source);
    if (url.hostname !== 'clawhub.ai' && url.hostname !== 'www.clawhub.ai') return null;
    const segments = url.pathname.split('/').filter(Boolean);
    // Format: /skills/{owner}/{name}
    if (segments.length >= 3 && segments[0] === 'skills') {
      return { name: segments[2] };
    }
    // Format: /skills/{name}
    if (segments.length >= 2 && segments[0] === 'skills') {
      return { name: segments[1] };
    }
    // Format: /{owner}/{name} (no /skills/ prefix)
    if (segments.length >= 2) {
      return { name: segments[1] };
    }
    return null;
  } catch {
    return null;
  }
};

/**
 * Resolve the bundled npx-cli.js path for running npx commands
 * without requiring a system Node.js installation.
 */
const resolveNpxCliJs = (): string | null => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin', 'npx-cli.js')]
    : [
        path.join(app.getAppPath(), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
        path.join(process.cwd(), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
      ];
  return candidates.find(c => fs.existsSync(c)) || null;
};

/**
 * Download a skill from ClawHub using `npx clawhub@latest install {name}`.
 * Prefers the bundled npx (via Electron runtime) so it works in packaged
 * apps where system Node.js is not installed.
 */
const downloadClawhubSkill = async (
  skillName: string,
  targetDir: string,
  env: NodeJS.ProcessEnv
): Promise<void> => {
  fs.mkdirSync(targetDir, { recursive: true });
  const npxCliJs = resolveNpxCliJs();
  const electronPath = getElectronNodeRuntimePath();

  let command: string;
  let args: string[];
  if (npxCliJs) {
    console.log(
      `[downloadClawhubSkill] cwd="${targetDir}" skill="${skillName}" `
      + `electron="${electronPath}" npxCliJs="${npxCliJs}"`,
    );
    command = electronPath;
    args = [npxCliJs, 'clawhub@latest', 'install', skillName, '--dir', targetDir, '--no-input', '--force'];
    // Inject --require script to hide CMD windows from all descendant processes
    const hideScript = ensureWindowsHideScript();
    if (hideScript) {
      args = ['--require', hideScript, ...args];
    }
  } else {
    const npxCommand = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    console.log(
      `[downloadClawhubSkill] cwd="${targetDir}" skill="${skillName}" `
      + `bundled npx not found, falling back to system "${npxCommand}"`,
    );
    if (!hasCommand(npxCommand, env)) {
      throw new Error('npx is not available. Please install Node.js from https://nodejs.org/');
    }
    command = npxCommand;
    args = ['clawhub@latest', 'install', skillName, '--dir', targetDir, '--no-input', '--force'];
  }

  try {
    await runCommand(command, args, {
      cwd: targetDir,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    // Strip ANSI escape codes and decode URL-encoded characters
    const cleaned = raw
       
      .replace(/\x1b\[[0-9;]*m/g, '')
      .replace(/%[0-9A-Fa-f]{2}/g, (match) => {
        try { return decodeURIComponent(match); } catch { return match; }
      })
      .trim();

    if (/skill not found/i.test(cleaned)) {
      throw new Error(t('skillErrClawhubNotFound'));
    }
    throw new Error(t('skillErrClawhubDownloadFailed') + '\n' + cleaned);
  }
};

/**
 * Resolve the bundled npm-cli.js path for running npm commands.
 */
const resolveNpmCliJs = (): string | null => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [
        path.join(app.getAppPath(), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        path.join(process.cwd(), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ];
  return candidates.find(c => fs.existsSync(c)) || null;
};

/**
 * Download and extract an npm package using `npm pack`.
 * Similar to openclaw's plugin install: npm pack → extract .tgz → return path.
 */
const downloadNpmPackage = async (spec: string, tempRoot: string): Promise<string> => {
  const npmCliJs = resolveNpmCliJs();
  const electronPath = getElectronNodeRuntimePath();

  // Determine how to invoke npm
  let npmCommand: string;
  let npmArgs: string[];
  if (npmCliJs) {
    npmCommand = electronPath;
    npmArgs = [npmCliJs, 'pack', spec, '--ignore-scripts', '--json'];
  } else {
    npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    npmArgs = ['pack', spec, '--ignore-scripts', '--json'];
  }

  const packResult = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(npmCommand, npmArgs, {
      cwd: tempRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.on('error', (err) => resolve({ code: 1, stdout: '', stderr: err.message }));
  });

  if (packResult.code !== 0) {
    const detail = packResult.stderr.trim() || packResult.stdout.trim();
    throw new Error(`npm pack failed for "${spec}": ${detail}`);
  }

  // Find the .tgz file
  const tgzFiles = fs.readdirSync(tempRoot).filter(f => f.endsWith('.tgz'));
  if (tgzFiles.length === 0) {
    // Try parsing JSON output for filename
    try {
      const parsed = JSON.parse(packResult.stdout);
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        if (entry.filename && fs.existsSync(path.join(tempRoot, entry.filename))) {
          tgzFiles.push(entry.filename);
          break;
        }
      }
    } catch { /* ignore */ }
  }

  if (tgzFiles.length === 0) {
    throw new Error(`npm pack produced no .tgz archive for "${spec}"`);
  }

  // Extract .tgz (which is a gzip'd tar containing a 'package/' directory)
  const tgzPath = path.join(tempRoot, tgzFiles[0]);
  const extractDir = path.join(tempRoot, 'npm-extracted');
  fs.mkdirSync(extractDir, { recursive: true });

  // Use tar to extract (Node.js built-in zlib + tar via npm's own bundled tar)
  const tarExtract = await new Promise<{ code: number; stderr: string }>((resolve) => {
    // Use system tar (available on all platforms including Windows 10+)
    const child = spawn('tar', ['xzf', tgzPath, '-C', extractDir], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
    child.on('error', () => resolve({ code: 1, stderr: 'tar not found' }));
  });

  if (tarExtract.code !== 0) {
    throw new Error(`Failed to extract npm package: ${tarExtract.stderr}`);
  }

  // npm pack extracts to a 'package/' subdirectory
  const packageDir = path.join(extractDir, 'package');
  if (fs.existsSync(packageDir)) {
    return packageDir;
  }

  // Fallback: return first directory in extract dir
  const dirs = fs.readdirSync(extractDir)
    .map(name => path.join(extractDir, name))
    .filter(p => fs.statSync(p).isDirectory());
  return dirs[0] || extractDir;
};

/** `@scope/my-skill@1.2.0` → `my-skill` */
const deriveNpmPackageBaseName = (spec: string): string => {
  return spec.replace(/^@[^/]+\//, '').replace(/@.*$/, '');
};

const isRemoteZipUrl = (source: string): boolean => {
  try {
    const url = new URL(source);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && url.pathname.toLowerCase().endsWith('.zip');
  } catch {
    return false;
  }
};

/** `https://host/path/my-skill.zip?token=x` → `my-skill` */
const deriveZipUrlBaseName = (zipUrl: string): string => {
  let fileName: string;
  try {
    fileName = path.posix.basename(new URL(zipUrl).pathname);
  } catch {
    return '';
  }
  try {
    fileName = decodeURIComponent(fileName);
  } catch {
    // Keep the encoded form; it still sanitizes to a usable name.
  }
  return fileName.replace(/\.zip$/i, '');
};

const downloadZipUrl = async (
  zipUrl: string,
  tempRoot: string,
  expectedSha256?: string,
): Promise<string> => {
  const response = await session.defaultSession.fetch(zipUrl, {
    method: 'GET',
    headers: { 'User-Agent': 'LobsterAI Skill Downloader' },
  });

  if (!response.ok) {
    throw new Error(`Download failed (${response.status} ${response.statusText})`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (expectedSha256) {
    const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    if (actualSha256 !== expectedSha256.toLowerCase()) {
      throw new Error(`Skill archive checksum mismatch (expected ${expectedSha256}, got ${actualSha256})`);
    }
  }
  const zipPath = path.join(tempRoot, `${REMOTE_ZIP_EXTRACT_DIR}.zip`);
  const extractRoot = path.join(tempRoot, REMOTE_ZIP_EXTRACT_DIR);
  fs.writeFileSync(zipPath, buffer);
  fs.mkdirSync(extractRoot, { recursive: true });
  await extractZip(zipPath, { dir: extractRoot });

  // SKILL.md at the archive root makes the root the skill; a lone folder next to it
  // (e.g. scripts/) is part of the skill, not a wrapper to descend into.
  if (fs.existsSync(path.join(extractRoot, SKILL_FILE_NAME))) {
    return extractRoot;
  }

  const extractedDirs = fs.readdirSync(extractRoot)
    .map(entry => path.join(extractRoot, entry))
    .filter(entryPath => {
      try {
        return fs.statSync(entryPath).isDirectory();
      } catch {
        return false;
      }
    });

  if (extractedDirs.length === 1) {
    return extractedDirs[0];
  }

  return extractRoot;
};

const normalizeGithubSubpath = (value: string): string | null => {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return null;
  const segments = trimmed
    .split('/')
    .filter(Boolean)
    .map(segment => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
};

const parseGithubTreeOrBlobUrl = (source: string): NormalizedGitSource | null => {
  try {
    const parsedUrl = new URL(source);
    if (!['github.com', 'www.github.com'].includes(parsedUrl.hostname)) {
      return null;
    }

    const segments = parsedUrl.pathname.split('/').filter(Boolean);
    if (segments.length < 5) {
      return null;
    }

    const [owner, repoRaw, mode, ref, ...rest] = segments;
    if (!owner || !repoRaw || !ref || (mode !== 'tree' && mode !== 'blob')) {
      return null;
    }

    const repo = repoRaw.replace(/\.git$/i, '');
    const sourceSubpath = normalizeGithubSubpath(rest.join('/'));
    if (!repo || !sourceSubpath) {
      return null;
    }

    return {
      repoUrl: `https://github.com/${owner}/${repo}.git`,
      sourceSubpath,
      ref: decodeURIComponent(ref),
      repoNameHint: repo,
    };
  } catch {
    return null;
  }
};

export class SkillManager {
  private watchers: fs.FSWatcher[] = [];
  private notifyTimer: NodeJS.Timeout | null = null;
  private changeListeners: Array<(batch: SkillChangeBatch) => void> = [];
  private readonly watchDiagnostics = new SkillWatchDiagnostics();
  private watchSnapshot: SkillWatchSnapshot | null = null;
  private pendingInstalls = new Map<string, {
    tempDir: string;
    cleanupPath: string | null;
    root: string;
    skillDirs: string[];
    installNameHints?: InstallFolderNameHints;
    timer: NodeJS.Timeout;
    isUpgrade?: boolean;
    existingSkillDir?: string;
  }>();
  private upgradingSkillIds = new Set<string>();
  private deletingSkillIds = new Set<string>();
  private pluginSkillIds = new Set<string>();

  constructor(private getStore: () => SqliteStore) {}

  /**
   * Update the cached set of plugin-provided skill IDs (from OpenClaw plugins).
   * These skills are treated as built-in and cannot be deleted by the user.
   */
  setPluginSkillIds(ids: Set<string>): void {
    this.pluginSkillIds = ids;
  }

  getPluginSkillIds(): Set<string> {
    return this.pluginSkillIds;
  }

  getSkillsRoot(): string {
    return path.resolve(app.getPath('userData'), SKILLS_DIR_NAME);
  }

  getEmailConfigDir(): string {
    return path.resolve(app.getPath('userData'), EMAIL_SKILL_CONFIG_DIR_NAME);
  }

  getEmailAccountsFilePath(): string {
    return path.join(this.getEmailConfigDir(), 'accounts.json');
  }

  getEmailEnvFilePath(): string {
    return path.join(this.getEmailConfigDir(), '.env');
  }

  ensureSkillsRoot(): string {
    const root = this.getSkillsRoot();
    if (!fs.existsSync(root)) {
      fs.mkdirSync(root, { recursive: true });
    }
    return root;
  }

  /**
   * Migrate legacy email credentials from `<userData>/SKILLs/imap-smtp-email/`
   * into the dedicated `<userData>/email-skill/` directory before removing
   * stale bundled copies from `<userData>/SKILLs/`.
   */
  migrateLegacyEmailCredentials(): { migrated: boolean; safeToRemoveLegacyDir: boolean } {
    const legacyDir = path.join(this.getSkillsRoot(), CoreSkillId.Email);
    const targetDir = this.getEmailConfigDir();
    let migrated = false;

    for (const fileName of ['accounts.json', '.env'] as const) {
      const legacyFile = path.join(legacyDir, fileName);
      if (!fs.existsSync(legacyFile)) continue;

      const targetFile = path.join(targetDir, fileName);
      if (fs.existsSync(targetFile)) continue;

      try {
        const legacyBytes = fs.readFileSync(legacyFile);
        fs.mkdirSync(targetDir, { recursive: true });
        const tmpFile = `${targetFile}.tmp`;
        fs.writeFileSync(tmpFile, legacyBytes);
        const writtenBytes = fs.readFileSync(tmpFile);
        if (!writtenBytes.equals(legacyBytes)) {
          fs.rmSync(tmpFile, { force: true });
          console.error(`[skills] Email credential verification failed for ${fileName}; retaining legacy directory`);
          return { migrated: false, safeToRemoveLegacyDir: false };
        }
        fs.renameSync(tmpFile, targetFile);
        migrated = true;
        console.log(`[skills] Migrated legacy email credential file "${fileName}" to ${targetDir}`);
      } catch (error) {
        console.error(`[skills] Failed to migrate legacy email credential file "${fileName}":`, error);
        return { migrated: false, safeToRemoveLegacyDir: false };
      }
    }

    return { migrated, safeToRemoveLegacyDir: true };
  }

  recoverInterruptedUpgrades(): void {
    const root = this.getSkillsRoot();
    if (!fs.existsSync(root)) return;

    try {
      const entries = fs.readdirSync(root);
      for (const entry of entries) {
        if (!entry.endsWith('.upgrading')) continue;
        const backupDir = path.join(root, entry);
        const stat = fs.statSync(backupDir);
        if (!stat.isDirectory()) continue;

        const originalName = entry.replace(/\.upgrading$/, '');
        if (RETIRED_BUNDLED_SKILL_IDS.has(originalName)) continue;
        const originalDir = path.join(root, originalName);

        try {
          if (fs.existsSync(originalDir) && fs.existsSync(path.join(originalDir, SKILL_FILE_NAME))) {
            // Upgrade completed successfully, clean up backup
            console.log(`[SkillManager] cleaning up completed upgrade backup: ${entry}`);
            fs.rmSync(backupDir, { recursive: true, force: true });
          } else {
            // Upgrade was interrupted, roll back
            console.log(`[SkillManager] rolling back interrupted upgrade: ${entry} → ${originalName}`);
            if (fs.existsSync(originalDir)) {
              fs.rmSync(originalDir, { recursive: true, force: true });
            }
            fs.renameSync(backupDir, originalDir);
          }
        } catch (error) {
          console.warn(`[SkillManager] failed to recover upgrade for ${entry}:`, error);
        }
      }
    } catch (error) {
      console.warn('[SkillManager] failed to recover interrupted upgrades:', error);
    }
  }

  /**
   * Startup initialization for read-only bundled skills:
   * 1. Remove permanently retired bundled skills and their state entries.
   * 2. Migrate legacy email credentials out of `<userData>/SKILLs/imap-smtp-email/`.
   * 3. Remove stale copies of current read-only bundled skills from `<userData>/SKILLs/`
   *    so `<userData>/SKILLs/` holds only user/marketplace/kit skills.
   * 4. Heal any stale `enabled: false` state entries for always-enabled built-in skills.
   * 5. Sync Kit-managed `skin-creator` artifacts with `ai-skin-designer` installation state.
   */
  syncBundledSkillsToUserData(onlySkillId?: string): void {
    console.log('[skills] syncBundledSkillsToUserData: start (read-only bundled mode)', { packaged: app.isPackaged });
    const userRoot = this.ensureSkillsRoot();
    if (!onlySkillId) {
      removeRetiredBundledSkills(userRoot, path.join(userRoot, SKILLS_CONFIG_FILE));
      const state = this.loadSkillStateMap();
      let stateChanged = removeRetiredSkillEntries(state);
      const alwaysEnabledIds = this.listAlwaysEnabledSkillIds();
      for (const id of alwaysEnabledIds) {
        if (state[id]?.enabled === false) {
          delete state[id];
          stateChanged = true;
        }
      }
      if (stateChanged) {
        this.saveSkillStateMap(state);
      }
    }

    const emailMigration = this.migrateLegacyEmailCredentials();
    const bundledRoot = this.getBundledSkillsRoot();
    if (bundledRoot && bundledRoot !== userRoot && fs.existsSync(bundledRoot)) {
      const builtInIds = this.listBuiltInSkillIds();
      for (const id of builtInIds) {
        if (onlySkillId && onlySkillId !== id) continue;
        if (RETIRED_BUNDLED_SKILL_IDS.has(id)) continue;
        if (id === CoreSkillId.Email && !emailMigration.safeToRemoveLegacyDir) {
          console.warn('[skills] Skipping cleanup of legacy imap-smtp-email copy because credential migration did not finish');
          continue;
        }
        for (const dirName of [id, `${id}.upgrading`]) {
          const staleDir = path.join(userRoot, dirName);
          if (!fs.existsSync(staleDir)) continue;
          try {
            fs.rmSync(staleDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
            console.log(`[skills] Cleaned stale bundled copy from userData: ${staleDir}`);
          } catch (error) {
            console.warn(`[skills] Failed to clean stale bundled copy at ${staleDir}:`, error);
          }
        }
      }
    }

    if (!onlySkillId) {
      syncSkinCreatorSkillOnStartup(userRoot, this.getStore());
    }
    console.log('[skills] syncBundledSkillsToUserData: done');
  }

  listSkills(): SkillRecord[] {
    const primaryRoot = this.ensureSkillsRoot();
    const bundledRoot = this.getBundledSkillsRoot();
    const state = this.loadSkillStateMap();
    const roots = this.getSkillRoots(primaryRoot);
    const bundledDefaults = this.loadBundledSkillsConfig();
    const defaults = this.loadSkillsDefaults(roots, bundledDefaults);
    const builtInSkillIds = this.listBuiltInSkillIds();
    const alwaysEnabledIds = this.listAlwaysEnabledSkillIds();
    const store = this.getStore();
    const skillMap = new Map<string, SkillRecord>();

    // 1. User / marketplace / kit-managed skills from `<userData>/SKILLs`.
    // Reserved core built-in IDs are always served read-only from `bundledRoot`.
    if (fs.existsSync(primaryRoot)) {
      const userDirs = listSkillDirs(primaryRoot);
      userDirs.forEach(dir => {
        const skillId = path.basename(dir);
        if (builtInSkillIds.has(skillId)) return;
        if (skillId === ComputerUseSkillId.BuiltIn && !isComputerUseKitInstalled(store)) {
          return;
        }
        if (skillId === SkinPackSkillId.BuiltIn && !isSkinPackKitInstalled(store)) {
          return;
        }
        const skill = this.parseSkillDir(dir, state, defaults, this.pluginSkillIds.has(skillId), false);
        if (!skill) return;
        skillMap.set(skill.id, skill);
      });
    }

    // 2. Read-only core built-in skills from app bundle (`Resources/SKILLs`).
    if (bundledRoot && fs.existsSync(bundledRoot)) {
      const bundledDirs = listSkillDirs(bundledRoot);
      bundledDirs.forEach(dir => {
        const skillId = path.basename(dir);
        if (RETIRED_BUNDLED_SKILL_IDS.has(skillId)) return;
        if (!builtInSkillIds.has(skillId)) return;
        const skill = this.parseSkillDir(dir, state, defaults, true, alwaysEnabledIds.has(skillId));
        if (!skill) return;
        skillMap.set(skill.id, skill);
      });
    }

    const skills = Array.from(skillMap.values());

    skills.sort((a, b) => {
      const orderA = defaults[a.id]?.order ?? 999;
      const orderB = defaults[b.id]?.order ?? 999;
      if (orderA !== orderB) return orderA - orderB;
      return a.name.localeCompare(b.name);
    });
    return skills;
  }

  buildAutoRoutingPrompt(): string | null {
    const skills = this.listSkills();
    const enabled = skills.filter(s => s.enabled && s.prompt);
    if (enabled.length === 0) return null;

    const skillEntries = enabled
      .map(s => `  <skill><id>${s.id}</id><name>${s.name}</name><description>${s.description}</description><location>${s.skillPath}</location></skill>`)
      .join('\n');

    return [
      '## Skills (mandatory)',
      'Before replying: scan <available_skills> <description> entries.',
      '- If exactly one skill clearly applies: read its SKILL.md at <location> with the Read tool, then follow it.',
      '- If multiple could apply: choose the most specific one, then read/follow it.',
      '- If none clearly apply: do not read any SKILL.md.',
      '- IMPORTANT: If a description contains "Do NOT use" constraints, strictly respect them. If the user\'s request falls into a "Do NOT" category, treat that skill as non-matching — do NOT read its SKILL.md.',
      '- For the selected skill, treat <location> as the canonical SKILL.md path.',
      '- Resolve relative paths mentioned by that SKILL.md against its directory (dirname(<location>)), not the workspace root.',
      'Constraints: never read more than one skill up front; only read additional skills if the first one explicitly references them.',
      '',
      '<available_skills>',
      skillEntries,
      '</available_skills>',
    ].join('\n');
  }

  detectSkillsFromOpenClaw(report: {
    skills: Array<{
      name: string;
      description: string;
      source: string;
      bundled: boolean;
      filePath: string;
      baseDir: string;
      skillKey: string;
      disabled?: boolean;
    }>;
  }): { skills: Array<{ name: string; description: string; skillKey: string; baseDir: string; disabled?: boolean }>; error?: string } {
    try {
      const existing = this.listSkills();
      const existingIds = new Set(existing.map(s => s.id));
      const skillsRoot = this.getSkillsRoot();

      const newSkills = report.skills.filter(entry => {
        // Skip bundled skills and plugin-provided skills (e.g. moltbot/POPO plugins)
        if (entry.bundled || entry.source === 'openclaw-extra') return false;
        const normalizedBaseDir = path.resolve(entry.baseDir);
        const normalizedRoot = path.resolve(skillsRoot);
        if (normalizedBaseDir.startsWith(normalizedRoot)) return false;
        const id = entry.skillKey || path.basename(entry.baseDir);
        if (existingIds.has(id)) return false;
        return true;
      });

      return {
        skills: newSkills.map(s => ({
          name: s.name,
          description: s.description,
          skillKey: s.skillKey || path.basename(s.baseDir),
          baseDir: s.baseDir,
          disabled: s.disabled,
        })),
      };
    } catch (error) {
      return { skills: [], error: error instanceof Error ? error.message : 'Detection failed' };
    }
  }

  syncSkillsFromOpenClaw(report: {
    skills: Array<{
      name: string;
      description: string;
      source: string;
      bundled: boolean;
      filePath: string;
      baseDir: string;
      skillKey: string;
      disabled?: boolean;
    }>;
  }): { synced: string[]; error?: string } {
    try {
      const { skills } = this.detectSkillsFromOpenClaw(report);
      if (skills.length === 0) return { synced: [] };

      const root = this.ensureSkillsRoot();
      const synced: string[] = [];

      for (const entry of skills) {
        const srcDir = path.resolve(entry.baseDir);
        if (!fs.existsSync(srcDir)) continue;
        const targetDir = path.join(root, entry.skillKey);
        if (fs.existsSync(targetDir)) continue;
        cpRecursiveSync(srcDir, targetDir);
        // Respect disabled state from OpenClaw
        if (entry.disabled) {
          const state = this.loadSkillStateMap();
          state[entry.skillKey] = { enabled: false };
          this.saveSkillStateMap(state);
        }
        synced.push(entry.skillKey);
      }

      if (synced.length > 0) {
        this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.OpenClawImport));
      }
      return { synced };
    } catch (error) {
      return { synced: [], error: error instanceof Error ? error.message : 'Sync failed' };
    }
  }

  isSkillEnabled(id: string): boolean {
    if (this.isAlwaysEnabledSkillId(id)) {
      return true;
    }
    const state = this.loadSkillStateMap();
    if (state[id] !== undefined) {
      return state[id].enabled;
    }
    const skill = this.listSkills().find(item => item.id === id);
    return skill ? skill.enabled : false;
  }

  setSkillEnabled(id: string, enabled: boolean, disconnectConnector = false): SkillRecord[] {
    if (!enabled && this.isAlwaysEnabledSkillId(id)) {
      throw new Error('Built-in skills cannot be disabled');
    }
    const state = this.loadSkillStateMap();
    state[id] = nextSkillState(id, enabled, state[id], disconnectConnector);
    this.saveSkillStateMap(state);
    this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.Enabled));
    return this.listSkills();
  }

  setSkillsEnabledBatch(ids: readonly string[], enabled: boolean): SkillRecord[] {
    const cleanIds = [...new Set(ids.map(id => id.trim()).filter(Boolean))]
      .filter(id => enabled || !this.isAlwaysEnabledSkillId(id));
    if (cleanIds.length === 0) {
      return this.listSkills();
    }
    const state = this.loadSkillStateMap();
    for (const id of cleanIds) {
      state[id] = nextSkillState(id, enabled, state[id]);
    }
    this.saveSkillStateMap(state);
    this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.Enabled));
    return this.listSkills();
  }

  async deleteSkill(id: string): Promise<SkillRecord[]> {
    const root = this.ensureSkillsRoot();
    if (id !== path.basename(id)) {
      throw new Error('Invalid skill id');
    }
    if (this.isBuiltInSkillId(id)) {
      throw new Error('Built-in skills cannot be deleted');
    }
    if (this.deletingSkillIds.has(id)) {
      throw new Error(`Skill "${id}" is already being deleted`);
    }

    this.deletingSkillIds.add(id);
    try {
      return await this._performDelete(id, root);
    } finally {
      this.deletingSkillIds.delete(id);
    }
  }

  private async _performDelete(id: string, root: string): Promise<SkillRecord[]> {

    let targetDir: string | null = resolveWithin(root, id);
    if (!fs.existsSync(targetDir)) {
      const bundledRoot = this.getBundledSkillsRoot();
      if (bundledRoot && bundledRoot !== root) {
        const bundledTarget = resolveWithin(bundledRoot, id);
        targetDir = fs.existsSync(bundledTarget) ? bundledTarget : null;
      } else {
        targetDir = null;
      }
    }

    console.log('[skills] deleteSkill: id=%s, targetDir=%s, platform=%s', id, targetDir, process.platform);

    // Release directory handles held by fs.watch() before deleting;
    // on Windows, open handles prevent rmSync from removing the directory.
    this.stopWatching();
    // On Windows, watcher.close() triggers an async kernel operation to release
    // the directory handle. Yield to the event loop so the handle is fully
    // released before we attempt deletion.
    if (process.platform === 'win32') {
      await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    try {
      if (targetDir !== null) {
        let removedByFallback = false;
        const startMs = Date.now();
        try {
          await fs.promises.rm(targetDir, {
            recursive: true,
            force: true,
            maxRetries: process.platform === 'win32' ? 5 : 0,
            retryDelay: process.platform === 'win32' ? 200 : 0,
          });
        } catch (error) {
          if (!isWindowsDeletePermissionError(error)) {
            throw error;
          }
          const fallback = await tryWindowsDeleteFallbackAsync(targetDir);
          if (!fallback.success) {
            console.warn('[skills] deleteSkill: Windows fallback failed for "%s": %s', id, fallback.detail || 'unknown');
            // Last resort: remove SKILL.md so listSkillDirs won't discover this
            // directory, then rename it to a tombstone cleaned up on next startup.
            try {
              const skillMdPath = path.join(targetDir, SKILL_FILE_NAME);
              if (fs.existsSync(skillMdPath)) {
                fs.unlinkSync(skillMdPath);
              }
              const tombstone = targetDir + '.deleted.' + Date.now();
              fs.renameSync(targetDir, tombstone);
              console.warn('[skills] deleteSkill: directory renamed to tombstone "%s" as last resort', path.basename(tombstone));
              removedByFallback = true;
            } catch (renameError) {
              console.error('[skills] deleteSkill: last-resort rename also failed:', renameError);
              throw error;
            }
          } else {
            removedByFallback = true;
          }
        }
        if (removedByFallback) {
          console.warn('[skills] deleteSkill: directory removed via Windows fallback in %dms', Date.now() - startMs);
        } else {
          console.log('[skills] deleteSkill: directory removed in %dms', Date.now() - startMs);
        }
      } else {
        console.warn('[skills] deleteSkill: directory not found on disk, cleaning state only');
      }
      const state = this.loadSkillStateMap();
      delete state[id];
      this.saveSkillStateMap(state);
      this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.Delete));
      console.log('[skills] deleteSkill: completed successfully for "%s"', id);
      return this.listSkills();
    } catch (error) {
      console.error('[skills] deleteSkill: failed to remove "%s" at %s:', id, targetDir, error);
      throw error;
    } finally {
      this.startWatching();
    }
  }

  async downloadSkill(
    source: string,
    signal?: AbortSignal,
    options?: SkillDownloadOptions,
  ): Promise<{
    success: boolean;
    installedIds?: string[];
    skills?: SkillRecord[];
    error?: string;
    auditReport?: SkillSecurityReport;
    pendingInstallId?: string;
  }> {
    let cleanupPath: string | null = null;
    try {
      signal?.throwIfAborted();
      const trimmed = source.trim();
      if (!trimmed) {
        return { success: false, error: 'Missing skill source' };
      }

      console.log(`[SkillManager] downloadSkill: source="${trimmed}"`);
      const root = this.ensureSkillsRoot();
      let localSource = trimmed;
      let installNameHints: InstallFolderNameHints = { extractionRoots: [] };
      if (fs.existsSync(localSource)) {
        const stat = fs.statSync(localSource);
        if (stat.isFile()) {
          if (isZipFile(localSource)) {
            console.log('[SkillManager] downloadSkill: detected local zip file');
            const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), SkillTempDirPrefix.Zip));
            await extractZip(localSource, { dir: tempRoot });
            installNameHints = {
              extractionRoots: [tempRoot],
              sourceName: path.basename(localSource, path.extname(localSource)),
            };
            localSource = tempRoot;
            cleanupPath = tempRoot;
          } else if (path.basename(localSource) === SKILL_FILE_NAME) {
            console.log('[SkillManager] downloadSkill: detected local SKILL.md file');
            localSource = path.dirname(localSource);
          } else {
            return { success: false, error: 'Skill source must be a directory, zip file, or SKILL.md file' };
          }
        } else {
          console.log('[SkillManager] downloadSkill: detected local directory');
        }
      } else if (isRemoteZipUrl(trimmed)) {
        console.log('[SkillManager] downloadSkill: detected remote zip URL');
        const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), SkillTempDirPrefix.Zip));
        cleanupPath = tempRoot;
        localSource = await downloadZipUrl(trimmed, tempRoot, options?.expectedSha256);
        installNameHints = {
          extractionRoots: [tempRoot, path.join(tempRoot, REMOTE_ZIP_EXTRACT_DIR)],
          sourceName: deriveZipUrlBaseName(trimmed),
        };
      } else if (isNpmPackageSpec(trimmed)) {
        console.log(`[SkillManager] downloadSkill: detected npm package spec "${trimmed}"`);
        const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), SkillTempDirPrefix.Npm));
        cleanupPath = tempRoot;
        localSource = await downloadNpmPackage(trimmed, tempRoot);
        console.log(`[SkillManager] downloadSkill: npm package extracted to ${localSource}`);
        // The package root is named by the tarball layout (usually `package/`), not by the skill.
        installNameHints = {
          extractionRoots: [tempRoot, localSource],
          sourceName: deriveNpmPackageBaseName(trimmed),
        };
      } else if (parseClawhubUrl(trimmed)) {
        const clawhubParsed = parseClawhubUrl(trimmed)!;
        console.log(`[SkillManager] downloadSkill: detected ClawHub URL, skill name="${clawhubParsed.name}"`);
        const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), SkillTempDirPrefix.Clawhub));
        cleanupPath = tempRoot;
        const env = buildSkillEnv();
        await downloadClawhubSkill(clawhubParsed.name, tempRoot, env);
        localSource = tempRoot;
        installNameHints = { extractionRoots: [tempRoot], sourceName: clawhubParsed.name };
      } else {
        const normalized = this.normalizeGitSource(trimmed);
        if (!normalized) {
          return { success: false, error: t('skillErrInvalidSource') };
        }
        const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'lobsterai-skill-'));
        cleanupPath = tempRoot;
        const repoName = normalizeFolderName(normalized.repoNameHint || deriveRepoName(normalized.repoUrl));
        const clonePath = path.join(tempRoot, repoName);
        const githubSource = parseGithubRepoSource(normalized.repoUrl);
        let downloadedSourceRoot = clonePath;

        // Prefer HTTP zip download for GitHub repos (no git dependency required).
        // Fall back to git clone only for non-GitHub sources or if download fails.
        let downloaded = false;
        if (githubSource) {
          console.log(`[SkillManager] downloadSkill: trying GitHub HTTP zip download for ${githubSource.owner}/${githubSource.repo}`);
          try {
            downloadedSourceRoot = await downloadGithubArchive(githubSource, tempRoot, normalized.ref);
            downloaded = true;
            console.log(`[SkillManager] downloadSkill: GitHub HTTP download succeeded → ${downloadedSourceRoot}`);
          } catch (err) {
            console.log(`[SkillManager] downloadSkill: GitHub HTTP download failed: ${err instanceof Error ? err.message : err}, falling back to git clone`);
          }
        }

        if (!downloaded) {
          console.log(`[SkillManager] downloadSkill: using git clone for ${normalized.repoUrl}`);
          const cloneArgs = ['clone', '--depth', '1'];
          if (normalized.ref) {
            cloneArgs.push('--branch', normalized.ref);
          }
          cloneArgs.push(normalized.repoUrl, clonePath);
          const gitRuntime = await resolveGitCommand();
          try {
            await runCommand(gitRuntime.command, cloneArgs, { env: gitRuntime.env });
          } catch (error) {
            const errno = (error as NodeJS.ErrnoException | null)?.code;
            if (errno === 'ENOENT' && process.platform === 'win32') {
              throw new Error(
                'Failed to download skill. Git is not installed.'
                + ' Please install Git for Windows, or use a GitHub URL (HTTP download).'
              );
            }
            throw error;
          }
        }

        if (normalized.sourceSubpath) {
          const scopedSource = resolveWithin(downloadedSourceRoot, normalized.sourceSubpath);
          if (!fs.existsSync(scopedSource)) {
            return { success: false, error: `Path "${normalized.sourceSubpath}" not found in repository` };
          }
          const scopedStat = fs.statSync(scopedSource);
          if (scopedStat.isFile()) {
            if (path.basename(scopedSource) === SKILL_FILE_NAME) {
              localSource = path.dirname(scopedSource);
            } else {
              return { success: false, error: 'GitHub path must point to a directory or SKILL.md file' };
            }
          } else {
            localSource = scopedSource;
          }
        } else {
          localSource = downloadedSourceRoot;
        }

      }

      const skillDirs = collectSkillDirsFromSource(localSource);
      if (skillDirs.length === 0) {
        cleanupPathSafely(cleanupPath);
        cleanupPath = null;
        return { success: false, error: t('skillErrNoSkillMd') };
      }

      // Security scan before installation (skipped only for main-process-verified official marketplace packages)
      let auditReport: SkillSecurityReport | null = null;
      if (options?.skipSecurityScan === true) {
        console.log(`[SkillManager] Skipping client security scan for verified official marketplace package (${skillDirs.length} dir(s))`);
      } else {
        try {
          console.log(`[SkillManager] Starting security scan for ${skillDirs.length} skill dir(s)...`);
          const reports = await scanMultipleSkillDirs(skillDirs);
          auditReport = mergeReports(reports);
          if (auditReport) {
            console.log(`[SkillManager] Security scan complete: riskLevel=${auditReport.riskLevel}, score=${auditReport.riskScore}, findings=${auditReport.findings.length}, duration=${auditReport.scanDurationMs}ms`);
            for (const f of auditReport.findings) {
              console.log(`[SkillManager]   [${f.severity}] ${f.dimension} | ${f.ruleId} → ${f.file}${f.line ? ':' + f.line : ''}`);
            }
          }
        } catch (err) {
          console.warn('[SkillManager] Security scan failed (non-blocking):', err);
        }
      }

      // If risk detected, cache for user confirmation instead of auto-installing
      signal?.throwIfAborted();
      if (auditReport && auditReport.riskLevel !== 'safe') {
        const pendingId = crypto.randomUUID();
        console.log(`[SkillManager] Risk detected (${auditReport.riskLevel}), pending user confirmation: ${pendingId}`);
        const timer = setTimeout(() => {
          const pending = this.pendingInstalls.get(pendingId);
          if (pending) {
            cleanupPathSafely(pending.cleanupPath);
            this.pendingInstalls.delete(pendingId);
            console.log(`[SkillManager] Pending install ${pendingId} expired (TTL)`);
          }
        }, 5 * 60 * 1000);

        this.pendingInstalls.set(pendingId, {
          tempDir: localSource,
          cleanupPath,
          root,
          skillDirs,
          installNameHints,
          timer,
        });

        return {
          success: true,
          auditReport,
          pendingInstallId: pendingId,
        };
      }

      // Safe, verified official marketplace package, or scan failed — install directly
      console.log(`[SkillManager] Installing skill directly`);
      const installedIds = installSkillDirs(root, skillDirs, installNameHints, this.listBuiltInSkillIds());

      cleanupPathSafely(cleanupPath);
      cleanupPath = null;

      this.startWatching();
      this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.Install));
      return { success: true, installedIds, skills: this.listSkills() };
    } catch (error) {
      cleanupPathSafely(cleanupPath);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to download skill' };
    }
  }

  async upgradeSkill(
    skillId: string,
    downloadUrl: string,
    options?: SkillDownloadOptions,
  ): Promise<{
    success: boolean;
    skills?: SkillRecord[];
    error?: string;
    auditReport?: SkillSecurityReport;
    pendingInstallId?: string;
  }> {
    if (this.isBuiltInSkillId(skillId)) {
      return { success: false, error: 'Built-in skills cannot be upgraded from the marketplace' };
    }

    // Prevent concurrent upgrades of the same skill
    if (this.upgradingSkillIds.has(skillId)) {
      return { success: false, error: `Skill "${skillId}" is already being upgraded` };
    }

    // Find the installed skill
    const installedSkills = this.listSkills();
    const installed = installedSkills.find(s => s.id === skillId);
    if (!installed) {
      return { success: false, error: `Skill "${skillId}" is not installed` };
    }

    const existingSkillDir = path.dirname(installed.skillPath);
    if (!fs.existsSync(existingSkillDir)) {
      return { success: false, error: `Skill directory not found: ${existingSkillDir}` };
    }

    this.upgradingSkillIds.add(skillId);
    try {
      return await this.performUpgradeDownload(skillId, downloadUrl, existingSkillDir, options);
    } finally {
      this.upgradingSkillIds.delete(skillId);
    }
  }

  private async performUpgradeDownload(
    skillId: string,
    downloadUrl: string,
    existingSkillDir: string,
    options?: SkillDownloadOptions,
  ): Promise<{
    success: boolean;
    skills?: SkillRecord[];
    error?: string;
    auditReport?: SkillSecurityReport;
    pendingInstallId?: string;
  }> {
    let cleanupPath: string | null = null;
    try {
      console.log(`[SkillManager] starting upgrade for skill "${skillId}"`);
      const root = this.ensureSkillsRoot();

      // Download new version (reuse downloadSkill's download logic)
      const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'lobsterai-skill-upgrade-'));
      cleanupPath = tempRoot;

      let localSource: string;
      if (isRemoteZipUrl(downloadUrl)) {
        localSource = await downloadZipUrl(downloadUrl, tempRoot, options?.expectedSha256);
      } else {
        const normalized = this.normalizeGitSource(downloadUrl);
        if (!normalized) {
          cleanupPathSafely(cleanupPath);
          return { success: false, error: 'Invalid download URL' };
        }
        const repoName = normalizeFolderName(normalized.repoNameHint || deriveRepoName(normalized.repoUrl));
        const clonePath = path.join(tempRoot, repoName);
        const githubSource = parseGithubRepoSource(normalized.repoUrl);
        let downloadedSourceRoot = clonePath;
        let downloaded = false;

        if (githubSource) {
          try {
            downloadedSourceRoot = await downloadGithubArchive(githubSource, tempRoot, normalized.ref);
            downloaded = true;
          } catch {
            // Fall through to git clone
          }
        }

        if (!downloaded) {
          const cloneArgs = ['clone', '--depth', '1'];
          if (normalized.ref) cloneArgs.push('--branch', normalized.ref);
          cloneArgs.push(normalized.repoUrl, clonePath);
          const gitRuntime = await resolveGitCommand();
          await runCommand(gitRuntime.command, cloneArgs, { env: gitRuntime.env });
        }

        if (normalized.sourceSubpath) {
          const scopedSource = resolveWithin(downloadedSourceRoot, normalized.sourceSubpath);
          if (!fs.existsSync(scopedSource)) {
            cleanupPathSafely(cleanupPath);
            return { success: false, error: `Path "${normalized.sourceSubpath}" not found` };
          }
          localSource = fs.statSync(scopedSource).isFile() && path.basename(scopedSource) === SKILL_FILE_NAME
            ? path.dirname(scopedSource)
            : scopedSource;
        } else {
          localSource = downloadedSourceRoot;
        }
      }

      const skillDirs = collectSkillDirsFromSource(localSource);
      if (skillDirs.length === 0) {
        cleanupPathSafely(cleanupPath);
        return { success: false, error: t('skillErrNoSkillMd') };
      }

      // Find the matching skill dir for this ID
      const matchingSkillDir = skillDirs.find(d => normalizeFolderName(path.basename(d)) === skillId) || skillDirs[0];

      // Security scan (skipped only for main-process-verified official marketplace packages)
      let auditReport: SkillSecurityReport | null = null;
      if (options?.skipSecurityScan === true) {
        console.log(`[SkillManager] Skipping client security scan for verified official marketplace upgrade "${skillId}"`);
      } else {
        try {
          const reports = await scanMultipleSkillDirs([matchingSkillDir]);
          auditReport = mergeReports(reports);
        } catch (err) {
          console.warn('[SkillManager] Security scan failed (non-blocking):', err);
        }
      }

      // If risk detected, cache for user confirmation
      if (auditReport && auditReport.riskLevel !== 'safe') {
        const pendingId = crypto.randomUUID();
        console.log(`[SkillManager] Upgrade risk detected (${auditReport.riskLevel}), pending confirmation: ${pendingId}`);
        const timer = setTimeout(() => {
          const pending = this.pendingInstalls.get(pendingId);
          if (pending) {
            cleanupPathSafely(pending.cleanupPath);
            this.pendingInstalls.delete(pendingId);
          }
        }, 5 * 60 * 1000);

        this.pendingInstalls.set(pendingId, {
          tempDir: localSource,
          cleanupPath,
          root,
          skillDirs: [matchingSkillDir],
          timer,
          isUpgrade: true,
          existingSkillDir,
        });

        // Ownership of cleanupPath transferred to pendingInstalls
        cleanupPath = null;
        return { success: true, auditReport, pendingInstallId: pendingId };
      }

      // Safe — perform upgrade
      this.performSkillUpgrade(matchingSkillDir, existingSkillDir);

      cleanupPathSafely(cleanupPath);
      cleanupPath = null;

      this.startWatching();
      this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.Upgrade));
      return { success: true, skills: this.listSkills() };
    } catch (error) {
      cleanupPathSafely(cleanupPath);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to upgrade skill' };
    }
  }

  private performSkillUpgrade(newSkillDir: string, existingSkillDir: string): void {
    const upgradingDir = existingSkillDir + '.upgrading';

    // Back up user-managed config files and _meta.json
    let envBackup: Buffer | null = null;
    let accountsBackup: Buffer | null = null;
    let metaBackup: Buffer | null = null;
    const envPath = path.join(existingSkillDir, '.env');
    const accountsPath = path.join(existingSkillDir, 'accounts.json');
    const metaPath = path.join(existingSkillDir, '_meta.json');
    if (fs.existsSync(envPath)) {
      envBackup = fs.readFileSync(envPath);
    }
    if (fs.existsSync(accountsPath)) {
      accountsBackup = fs.readFileSync(accountsPath);
    }
    if (fs.existsSync(metaPath)) {
      metaBackup = fs.readFileSync(metaPath);
    }

    // Atomic rename old dir to .upgrading backup
    fs.renameSync(existingSkillDir, upgradingDir);

    try {
      // Copy new version to original path
      cpRecursiveSync(newSkillDir, existingSkillDir);

      // Restore user-managed config files and _meta.json
      if (envBackup !== null) {
        fs.writeFileSync(path.join(existingSkillDir, '.env'), envBackup);
      }
      if (accountsBackup !== null) {
        fs.writeFileSync(path.join(existingSkillDir, 'accounts.json'), accountsBackup);
      }
      if (metaBackup !== null) {
        fs.writeFileSync(path.join(existingSkillDir, '_meta.json'), metaBackup);
      }
    } catch (error) {
      // Roll back: remove partial new dir and restore backup
      console.error('[SkillManager] upgrade copy failed, rolling back:', error);
      if (fs.existsSync(existingSkillDir)) {
        fs.rmSync(existingSkillDir, { recursive: true, force: true });
      }
      fs.renameSync(upgradingDir, existingSkillDir);
      throw error;
    }

    // Remove backup
    fs.rmSync(upgradingDir, { recursive: true, force: true });
  }

  confirmPendingInstall(
    pendingId: string,
    action: SecurityReportAction
  ): { success: boolean; installedIds?: string[]; skills?: SkillRecord[]; error?: string } {
    console.log(`[SkillManager] confirmPendingInstall: id=${pendingId}, action=${action}`);
    const pending = this.pendingInstalls.get(pendingId);
    if (!pending) {
      console.warn(`[SkillManager] Pending install not found: ${pendingId}`);
      return { success: false, error: 'No pending install found' };
    }

    clearTimeout(pending.timer);
    this.pendingInstalls.delete(pendingId);

    if (action === 'cancel') {
      cleanupPathSafely(pending.cleanupPath);
      return { success: true };
    }

    // Install the skill(s)
    const installedIds: string[] = [];

    // Upgrade path: overwrite existing skill directory
    if (pending.isUpgrade && pending.existingSkillDir) {
      for (const skillDir of pending.skillDirs) {
        this.performSkillUpgrade(skillDir, pending.existingSkillDir);
        installedIds.push(path.basename(pending.existingSkillDir));
      }
    } else {
      installedIds.push(...installSkillDirs(
        pending.root,
        pending.skillDirs,
        pending.installNameHints ?? { extractionRoots: [] },
        this.listBuiltInSkillIds(),
      ));
    }

    cleanupPathSafely(pending.cleanupPath);

    // If user chose 'installDisabled', disable all newly installed skills
    if (action === 'installDisabled') {
      for (const id of installedIds) {
        try {
          this.setSkillEnabled(id, false);
        } catch {
          // Non-critical
        }
      }
    }

    this.startWatching();
    this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.ConfirmInstall));
    return { success: true, installedIds, skills: this.listSkills() };
  }

  startWatching(): void {
    this.attachWatchers();
  }

  /**
   * (Re)attaches native watchers. `baseline` is the snapshot listeners were
   * last told about; without one the current state becomes the baseline.
   */
  private attachWatchers(baseline?: SkillWatchSnapshot): void {
    this.stopWatching();
    const primaryRoot = this.ensureSkillsRoot();
    const roots = this.getSkillRoots(primaryRoot);

    // Clean up tombstone directories left by failed deletions on Windows
    if (process.platform === 'win32') {
      for (const root of roots) {
        if (!fs.existsSync(root)) continue;
        try {
          for (const entry of fs.readdirSync(root)) {
            if (/\.deleted\.\d+$/.test(entry)) {
              try {
                fs.rmSync(path.join(root, entry), { recursive: true, force: true });
                console.log('[skills] startWatching: cleaned up tombstone "%s"', entry);
              } catch { /* will retry next time */ }
            }
          }
        } catch { /* ignore scan errors */ }
      }
    }

    let snapshot: SkillWatchSnapshot;
    try {
      snapshot = baseline ?? readSkillWatchSnapshot(roots, [SKILL_FILE_NAME, SKILLS_CONFIG_FILE]);
    } catch (error) {
      console.warn('[skills] Failed to read skill watch snapshot:', error);
      return;
    }

    // Root events are candidates; the snapshot below checks actual definition changes.
    const rootWatchHandler = (event: string, filename: string | null) => {
      if (!filename) { this.scheduleNotify(SkillWatchScope.Root, event); return; }
      // Ignore hidden files/dirs and known non-skill files
      if (filename.startsWith('.')) return;
      // A directory can contain dots, and removed entries cannot be stat'ed.
      // The content snapshot filters unrelated files without guessing from extensions.
      this.scheduleNotify(SkillWatchScope.Root, event);
    };

    // Skill-directory-level watch: only react to skill definition file changes.
    const skillDirWatchHandler = (event: string, filename: string | null) => {
      if (!filename) { this.scheduleNotify(SkillWatchScope.Definition, event); return; }
      if (filename === SKILL_FILE_NAME || filename === SKILLS_CONFIG_FILE) {
        this.scheduleNotify(SkillWatchScope.Definition, event);
      }
      // Ignore cache files, data files, and any other non-definition files.
    };

    roots.forEach(root => {
      if (!fs.existsSync(root)) return;
      try {
        this.watchers.push(fs.watch(root, rootWatchHandler));
      } catch (error) {
        console.warn('[skills] Failed to watch skills root:', root, error);
      }

    });
    snapshot.directories.forEach(dir => {
      try {
        this.watchers.push(fs.watch(dir, skillDirWatchHandler));
      } catch (error) {
        console.warn('[skills] Failed to watch skill directory:', dir, error);
      }
    });
    this.watchSnapshot = snapshot;
    // Native watchers start asynchronously (FSEvents on macOS), and a change made
    // before they deliver is never reported. Comparing once more after they have
    // started catches it.
    this.scheduleCompare();
  }

  stopWatching(): void {
    this.watchDiagnostics.clear();
    this.watchers.forEach(watcher => watcher.close());
    this.watchers = [];
    this.watchSnapshot = null;
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
  }

  handleWorkingDirectoryChange(): void {
    this.startWatching();
    this.notifySkillsChanged(createSkillChangeBatch(SkillChangeSource.WorkingDirectory));
  }

  private scheduleNotify(scope: SkillWatchScope, event: string): void {
    this.watchDiagnostics.record(scope, event);
    this.scheduleCompare();
  }

  /** Compares skill definitions with the last snapshot once changes settle. */
  private scheduleCompare(): void {
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
    }
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const batch = this.watchDiagnostics.take();
      try {
        const snapshot = readSkillWatchSnapshot(this.getSkillRoots(), [SKILL_FILE_NAME, SKILLS_CONFIG_FILE]);
        if (snapshot.readError) throw snapshot.readError;
        const previous = this.watchSnapshot;
        // Reattaching keeps this snapshot as the baseline, so a change made while the
        // new watchers start is still a difference at the comparison that follows.
        if (snapshot.watchFingerprint !== previous?.watchFingerprint) this.attachWatchers(snapshot);
        else this.watchSnapshot = snapshot;
        if (snapshot.contentFingerprint !== previous?.contentFingerprint) this.notifySkillsChanged(batch);
      } catch (error) {
        // Retain the last readable snapshot; a transient read failure is not a deletion.
        console.warn('[skills] Failed to compare skill definitions:', error);
      }
    }, WATCH_DEBOUNCE_MS);
  }

  private notifySkillsChanged(batch: SkillChangeBatch): void {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('skills:changed');
      }
    });
    // Notify external listeners (e.g. OpenClaw AGENTS.md sync)
    for (const listener of this.changeListeners) {
      try {
        listener(batch);
      } catch (error) {
        console.warn('[skills] onSkillsChanged listener error:', error);
      }
    }
  }

  onSkillsChanged(listener: (batch: SkillChangeBatch) => void): () => void {
    this.changeListeners.push(listener);
    return () => {
      this.changeListeners = this.changeListeners.filter(l => l !== listener);
    };
  }

  private parseSkillDir(
    dir: string,
    state: SkillStateMap,
    defaults: Record<string, SkillDefaultConfig>,
    isBuiltIn: boolean,
    alwaysEnabled: boolean,
  ): SkillRecord | null {
    const skillFile = path.join(dir, SKILL_FILE_NAME);
    if (!fs.existsSync(skillFile)) return null;
    try {
      const raw = fs.readFileSync(skillFile, 'utf8');
      const { frontmatter, content, invalidFrontmatter } = parseFrontmatter(raw, skillFile);
      const name = (String(frontmatter.name || '') || path.basename(dir)).trim() || path.basename(dir);
      const description = (String(frontmatter.description || '') || extractDescription(content) || name).trim();
      const isOfficial = isTruthy(frontmatter.official) || isTruthy(frontmatter.isOfficial);
      const disableModelInvocation = parseFrontmatterBoolean(frontmatter['disable-model-invocation']) === true;
      const userInvocable = parseFrontmatterBoolean(frontmatter['user-invocable']) !== false;
      const modelInvocable = !disableModelInvocation;
      const meta = frontmatter.metadata as Record<string, unknown> | undefined;
      const v = frontmatter.version ?? meta?.version;
      const version = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
      const updatedAt = fs.statSync(skillFile).mtimeMs;
      const id = path.basename(dir);
      const prompt = content.trim();
      const defaultEnabled = defaults[id]?.enabled ?? true;
      const canDisable = !alwaysEnabled;
      const enabled = alwaysEnabled ? true : (state[id]?.enabled ?? defaultEnabled);
      const loadIssue = resolveSkillLoadIssue(frontmatter, invalidFrontmatter);
      return {
        id,
        name,
        description,
        enabled,
        ...(isCliConnectorId(id) && { connectorInstalled: enabled || state[id]?.connectorInstalled === true }),
        isOfficial,
        isBuiltIn,
        canDisable,
        modelInvocable,
        userInvocable,
        updatedAt,
        prompt,
        skillPath: skillFile,
        version,
        loadIssue,
      };
    } catch (error) {
      console.warn('[skills] Failed to parse skill:', dir, error);
      return null;
    }
  }

  private loadBundledSkillsConfig(): Record<string, SkillDefaultConfig> | null {
    const builtInRoot = this.getBundledSkillsRoot();
    if (!builtInRoot || !fs.existsSync(builtInRoot)) {
      return null;
    }
    try {
      const configPath = path.join(builtInRoot, SKILLS_CONFIG_FILE);
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<SkillsConfig>;
        if (parsed?.defaults && typeof parsed.defaults === 'object' && !Array.isArray(parsed.defaults)) {
          return parsed.defaults;
        }
      }
    } catch (error) {
      console.warn('[skills] Failed to parse skills.config.json for built-in skill list:', error);
    }
    return null;
  }

  listBuiltInSkillIds(): Set<string> {
    const builtInRoot = this.getBundledSkillsRoot();
    if (!builtInRoot || !fs.existsSync(builtInRoot)) {
      return new Set();
    }
    const bundledDefaults = this.loadBundledSkillsConfig();
    if (bundledDefaults) {
      return new Set(Object.keys(bundledDefaults).filter(id => !RETIRED_BUNDLED_SKILL_IDS.has(id)));
    }
    return new Set(
      listSkillDirs(builtInRoot)
        .map(dir => path.basename(dir))
        .filter(id => !RETIRED_BUNDLED_SKILL_IDS.has(id)),
    );
  }

  listAlwaysEnabledSkillIds(): Set<string> {
    const bundledDefaults = this.loadBundledSkillsConfig();
    if (!bundledDefaults) {
      return new Set();
    }
    const ids = new Set<string>();
    for (const [id, entry] of Object.entries(bundledDefaults)) {
      if (!RETIRED_BUNDLED_SKILL_IDS.has(id) && entry?.alwaysEnabled === true) {
        ids.add(id);
      }
    }
    return ids;
  }

  isAlwaysEnabledSkillId(id: string): boolean {
    return this.listAlwaysEnabledSkillIds().has(id);
  }

  private isBuiltInSkillId(id: string): boolean {
    return this.listBuiltInSkillIds().has(id) || this.pluginSkillIds.has(id);
  }

  private loadSkillStateMap(): SkillStateMap {
    const store = this.getStore();
    const raw = store.get(SKILL_STATE_KEY) as SkillStateMap | SkillRecord[] | undefined;
    if (Array.isArray(raw)) {
      const migrated: SkillStateMap = {};
      raw.forEach(skill => {
        migrated[skill.id] = { enabled: skill.enabled };
      });
      store.set(SKILL_STATE_KEY, migrated);
      return migrated;
    }
    return raw ?? {};
  }

  private saveSkillStateMap(map: SkillStateMap): void {
    this.getStore().set(SKILL_STATE_KEY, map);
  }

  private loadSkillsDefaults(
    roots: string[],
    bundledDefaults?: Record<string, SkillDefaultConfig> | null,
  ): Record<string, SkillDefaultConfig> {
    const merged: Record<string, SkillDefaultConfig> = {};

    // Load from roots in reverse order so higher priority roots override lower ones
    // roots[0] is user directory (legacy defaults for soft-removed skills), roots[1] is app-bundled
    const reversedRoots = [...roots].reverse();

    for (const root of reversedRoots) {
      const configPath = path.join(root, SKILLS_CONFIG_FILE);
      if (!fs.existsSync(configPath)) continue;

      try {
        const raw = fs.readFileSync(configPath, 'utf8');
        const config = JSON.parse(raw) as SkillsConfig;
        if (config.defaults && typeof config.defaults === 'object') {
          for (const [id, settings] of Object.entries(config.defaults)) {
            merged[id] = { ...merged[id], ...settings };
          }
        }
      } catch (error) {
        console.warn('[skills] Failed to load skills config:', configPath, error);
      }
    }

    // Current bundled defaults always take precedence for core built-in metadata (e.g. alwaysEnabled, order).
    if (bundledDefaults) {
      for (const [id, settings] of Object.entries(bundledDefaults)) {
        merged[id] = { ...merged[id], ...settings };
      }
    }

    return merged;
  }

  private getSkillRoots(primaryRoot?: string): string[] {
    const resolvedPrimary = primaryRoot ?? this.getSkillsRoot();
    const roots: string[] = [resolvedPrimary];

    const appRoot = this.getBundledSkillsRoot();
    if (appRoot !== resolvedPrimary && fs.existsSync(appRoot)) {
      roots.push(appRoot);
    }
    return roots;
  }

  getBundledSkillsRoot(): string {
    if (app.isPackaged) {
      // In production, bundled SKILLs should be in Resources/SKILLs.
      const resourcesRoot = path.resolve(process.resourcesPath, SKILLS_DIR_NAME);
      if (fs.existsSync(resourcesRoot)) {
        return resourcesRoot;
      }

      // Fallback for older packages where SKILLs are inside app.asar.
      return path.resolve(app.getAppPath(), SKILLS_DIR_NAME);
    }

    // In development, use the project root (parent of dist-electron).
    // __dirname is dist-electron/, so we need to go up one level to get to project root
    const projectRoot = path.resolve(__dirname, '..');
    return path.resolve(projectRoot, SKILLS_DIR_NAME);
  }

  private resolveSkillConfigDir(skillId: string): string {
    if (skillId === CoreSkillId.Email) {
      this.migrateLegacyEmailCredentials();
      const emailConfigDir = this.getEmailConfigDir();
      const legacyDir = path.join(this.getSkillsRoot(), CoreSkillId.Email);
      const hasManagedConfig = fs.existsSync(path.join(emailConfigDir, 'accounts.json'))
        || fs.existsSync(path.join(emailConfigDir, '.env'));
      const hasLegacyConfig = fs.existsSync(path.join(legacyDir, 'accounts.json'))
        || fs.existsSync(path.join(legacyDir, '.env'));
      if (!hasManagedConfig && hasLegacyConfig) {
        return legacyDir;
      }
      return emailConfigDir;
    }
    return this.resolveSkillDir(skillId);
  }

  getSkillConfig(skillId: string): { success: boolean; config?: Record<string, string>; error?: string } {
    try {
      const configDir = this.resolveSkillConfigDir(skillId);
      const envPath = path.join(configDir, '.env');
      if (!fs.existsSync(envPath)) {
        return { success: true, config: {} };
      }
      const raw = fs.readFileSync(envPath, 'utf8');
      const config: Record<string, string> = {};
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx < 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let value = trimmed.slice(eqIdx + 1).trim();
        // Strip surrounding quotes added by setSkillConfig / manual edits.
        // Double-quoted values may contain escape sequences (\", \\) that need reversal.
        // Single-quoted values are taken literally (no escape processing), matching dotenv behavior.
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        } else if (value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        }
        config[key] = value;
      }
      return { success: true, config };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to read skill config' };
    }
  }

  getEmailAccountsConfig(skillId: string): { success: boolean; config?: EmailSkillAccountsConfig; error?: string } {
    try {
      const configDir = this.resolveSkillConfigDir(skillId);
      const accountsPath = path.join(configDir, 'accounts.json');
      if (fs.existsSync(accountsPath)) {
        const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8')) as Partial<EmailSkillAccountsConfig>;
        const config = this.normalizeEmailAccountsConfig(parsed);
        console.debug('[skills] Loaded email accounts config', {
          skillId,
          source: 'accounts.json',
          accountCount: config.accounts.length,
          enabledAccountCount: config.accounts.filter(account => account.enabled).length,
          defaultAccountId: config.defaultAccountId,
        });
        return { success: true, config };
      }

      const legacy = this.getSkillConfig(skillId);
      if (!legacy.success) {
        return { success: false, error: legacy.error };
      }
      const config = this.migrateLegacyEmailConfig(legacy.config ?? {});
      console.debug('[skills] Loaded email accounts config', {
        skillId,
        source: '.env',
        accountCount: config.accounts.length,
        enabledAccountCount: config.accounts.filter(account => account.enabled).length,
        defaultAccountId: config.defaultAccountId,
      });
      return { success: true, config };
    } catch (error) {
      console.warn('[skills] Failed to read email accounts config', {
        skillId,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read email accounts config',
      };
    }
  }

  hasEnabledEmailAccount(): boolean {
    const result = this.getEmailAccountsConfig(CoreSkillId.Email);
    if (!result.success || !result.config) return false;
    return result.config.accounts.some(account => account.enabled && Boolean(account.email?.trim()));
  }

  setEmailAccountsConfig(skillId: string, config: EmailSkillAccountsConfig): { success: boolean; error?: string } {
    try {
      const configDir = skillId === CoreSkillId.Email
        ? this.getEmailConfigDir()
        : this.resolveSkillDir(skillId);
      fs.mkdirSync(configDir, { recursive: true });
      const normalized = this.normalizeEmailAccountsConfig(config);
      const accountsPath = path.join(configDir, 'accounts.json');
      const tmpPath = `${accountsPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
      fs.renameSync(tmpPath, accountsPath);
      console.log('[skills] Saved email accounts config', {
        skillId,
        accountCount: normalized.accounts.length,
        enabledAccountCount: normalized.accounts.filter(account => account.enabled).length,
        defaultAccountId: normalized.defaultAccountId,
      });
      return { success: true };
    } catch (error) {
      console.warn('[skills] Failed to write email accounts config', {
        skillId,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to write email accounts config',
      };
    }
  }

  async testEmailAccountConnectivity(
    skillId: string,
    account: EmailSkillAccountConfig
  ): Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }> {
    return this.testEmailConnectivity(skillId, {
      ...this.buildLegacyEnvFromEmailAccount(account),
      EMAIL_CONFIG_MODE: 'env',
    });
  }

  private normalizeEmailAccountsConfig(config: Partial<EmailSkillAccountsConfig>): EmailSkillAccountsConfig {
    const usedIds = new Set<string>();
    const accounts = Array.isArray(config.accounts)
      ? config.accounts.map((account, index) => {
          const normalized = this.normalizeEmailAccount(account, index);
          const baseId = normalized.id;
          let id = baseId;
          let suffix = 2;
          while (usedIds.has(id)) {
            id = `${baseId}-${suffix}`;
            suffix += 1;
          }
          usedIds.add(id);
          return { ...normalized, id };
        })
      : [];
    const enabledDefault = accounts.find(account => account.id === config.defaultAccountId && account.enabled);
    const fallbackDefault = accounts.find(account => account.enabled) ?? accounts[0];
    return {
      version: 1,
      defaultAccountId: enabledDefault?.id ?? fallbackDefault?.id ?? '',
      accounts,
    };
  }

  private normalizeEmailAccount(
    account: Partial<EmailSkillAccountConfig>,
    index: number
  ): EmailSkillAccountConfig {
    const email = (account.email ?? '').trim();
    const id = this.slugifyEmailAccountId(account.id || email, `account-${index + 1}`);
    return {
      id,
      name: (account.name ?? (email ? email.split('@')[0] : id)).trim() || id,
      enabled: account.enabled !== false,
      provider: account.provider ?? '',
      email,
      password: account.password ?? '',
      imapHost: account.imapHost ?? '',
      imapPort: this.normalizePort(account.imapPort, 993),
      imapTls: account.imapTls ?? true,
      imapRejectUnauthorized: account.imapRejectUnauthorized ?? true,
      smtpHost: account.smtpHost ?? '',
      smtpPort: this.normalizePort(account.smtpPort, 587),
      smtpSecure: account.smtpSecure ?? false,
      smtpRejectUnauthorized: account.smtpRejectUnauthorized ?? true,
      smtpFrom: account.smtpFrom ?? email,
      mailbox: account.mailbox ?? 'INBOX',
      requireSendConfirmation: account.requireSendConfirmation ?? true,
    };
  }

  private migrateLegacyEmailConfig(config: Record<string, string>): EmailSkillAccountsConfig {
    const email = (config.IMAP_USER || config.SMTP_USER || config.SMTP_FROM || '').trim();
    if (!email && !config.IMAP_HOST && !config.SMTP_HOST) {
      return { version: 1, defaultAccountId: '', accounts: [] };
    }

    const account = this.normalizeEmailAccount({
      id: 'default',
      name: email ? email.split('@')[0] : 'Default',
      enabled: Boolean(email && (config.IMAP_PASS || config.SMTP_PASS)),
      provider: '',
      email,
      password: config.IMAP_PASS || config.SMTP_PASS || '',
      imapHost: config.IMAP_HOST || '',
      imapPort: this.normalizePort(config.IMAP_PORT, 993),
      imapTls: config.IMAP_TLS !== 'false',
      imapRejectUnauthorized: config.IMAP_REJECT_UNAUTHORIZED !== 'false',
      smtpHost: config.SMTP_HOST || '',
      smtpPort: this.normalizePort(config.SMTP_PORT, 587),
      smtpSecure: config.SMTP_SECURE === 'true',
      smtpRejectUnauthorized: config.SMTP_REJECT_UNAUTHORIZED !== 'false',
      smtpFrom: config.SMTP_FROM || config.SMTP_USER || email,
      mailbox: config.IMAP_MAILBOX || 'INBOX',
      requireSendConfirmation: config.EMAIL_REQUIRE_SEND_CONFIRMATION !== 'false',
    }, 0);

    return { version: 1, defaultAccountId: account.enabled ? account.id : '', accounts: [account] };
  }

  private buildLegacyEnvFromEmailAccount(account: EmailSkillAccountConfig): Record<string, string> {
    return {
      IMAP_HOST: account.imapHost ?? '',
      IMAP_PORT: String(account.imapPort ?? 993),
      IMAP_USER: account.email,
      IMAP_PASS: account.password ?? '',
      IMAP_TLS: String(account.imapTls ?? true),
      IMAP_REJECT_UNAUTHORIZED: String(account.imapRejectUnauthorized ?? true),
      IMAP_MAILBOX: account.mailbox || 'INBOX',
      SMTP_HOST: account.smtpHost ?? '',
      SMTP_PORT: String(account.smtpPort ?? 587),
      SMTP_SECURE: String(account.smtpSecure ?? false),
      SMTP_USER: account.email,
      SMTP_PASS: account.password ?? '',
      SMTP_FROM: account.smtpFrom || account.email,
      SMTP_REJECT_UNAUTHORIZED: String(account.smtpRejectUnauthorized ?? true),
      EMAIL_REQUIRE_SEND_CONFIRMATION: String(account.requireSendConfirmation ?? true),
    };
  }

  private normalizePort(value: unknown, fallback: number): number {
    const parsed = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private slugifyEmailAccountId(value: string | undefined, fallback: string): string {
    const normalized = (value ?? '')
      .trim()
      .toLowerCase()
      .replace(/@.+$/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return normalized || fallback;
  }

  setSkillConfig(skillId: string, config: Record<string, string>): { success: boolean; error?: string } {
    try {
      const configDir = skillId === CoreSkillId.Email
        ? this.getEmailConfigDir()
        : this.resolveSkillDir(skillId);
      fs.mkdirSync(configDir, { recursive: true });
      const envPath = path.join(configDir, '.env');
      const lines = Object.entries(config)
        .filter(([key]) => key.trim())
        .map(([key, value]) => {
          // Wrap value in double quotes if it contains characters that dotenv
          // would misinterpret (e.g. # treated as inline comment, or spaces)
          if (value.includes('#') || value.includes(' ') || value.includes('"') || value.includes("'")) {
            // Escape any existing double quotes inside the value
            const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            return `${key}="${escaped}"`;
          }
          return `${key}=${value}`;
        });
      fs.writeFileSync(envPath, lines.join('\n') + '\n', 'utf8');
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to write skill config' };
    }
  }

  private repairSkillFromBundled(skillId: string, skillPath: string): boolean {
    if (!app.isPackaged) return false;

    const bundledRoot = this.getBundledSkillsRoot();
    if (!bundledRoot || !fs.existsSync(bundledRoot)) {
      return false;
    }

    const bundledPath = path.join(bundledRoot, skillId);
    if (!fs.existsSync(bundledPath) || bundledPath === skillPath) {
      return false;
    }

    // Check if bundled version has node_modules
    const bundledNodeModules = path.join(bundledPath, 'node_modules');
    if (!fs.existsSync(bundledNodeModules)) {
      console.log(`[skills] Bundled ${skillId} does not have node_modules, skipping repair`);
      return false;
    }

    try {
      console.log(`[skills] Repairing ${skillId} from bundled resources...`);
      fs.cpSync(bundledPath, skillPath, {
        recursive: true,
        dereference: true,
        force: true,
        errorOnExist: false,
      });
      console.log(`[skills] Repaired ${skillId} from bundled resources`);
      return true;
    } catch (error) {
      console.warn(`[skills] Failed to repair ${skillId} from bundled resources:`, error);
      return false;
    }
  }

  private ensureSkillDependencies(skillDir: string): { success: boolean; error?: string } {
    const nodeModulesPath = path.join(skillDir, 'node_modules');
    const packageJsonPath = path.join(skillDir, 'package.json');
    const skillId = path.basename(skillDir);

    console.log(`[skills] Checking dependencies for ${skillId}...`);
    console.log(`[skills]   node_modules exists: ${fs.existsSync(nodeModulesPath)}`);
    console.log(`[skills]   package.json exists: ${fs.existsSync(packageJsonPath)}`);
    console.log(`[skills]   skillDir: ${skillDir}`);

    // If node_modules exists, assume dependencies are installed
    if (fs.existsSync(nodeModulesPath)) {
      console.log(`[skills] Dependencies already installed for ${skillId}`);
      return { success: true };
    }

    // If no package.json, nothing to install
    if (!fs.existsSync(packageJsonPath)) {
      console.log(`[skills] No package.json found for ${skillId}, skipping install`);
      return { success: true };
    }

    // Try to repair from bundled resources first (works without npm)
    if (this.repairSkillFromBundled(skillId, skillDir)) {
      if (fs.existsSync(nodeModulesPath)) {
        console.log(`[skills] Dependencies restored from bundled resources for ${skillId}`);
        return { success: true };
      }
    }

    // Build environment with user's shell PATH (crucial for packaged apps)
    const env = buildSkillEnv() as NodeJS.ProcessEnv;
    const pathKeys = Object.keys(env).filter(k => k.toLowerCase() === 'path');
    console.log(`[skills]   PATH keys in env: ${JSON.stringify(pathKeys)}`);
    console.log(`[skills]   PATH (first 300 chars): ${env.PATH?.substring(0, 300)}`);

    // Check if npm is available
    const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    if (!hasCommand(npmCommand, env) && !hasCommand('npm', env)) {
      const errorMsg = 'npm is not available and skill cannot be repaired from bundled resources. Please install Node.js from https://nodejs.org/';
      console.error(`[skills] ${errorMsg}`);
      return { success: false, error: errorMsg };
    }

    console.log(`[skills] npm is available`);

    // Try to install dependencies
    console.log(`[skills] Installing dependencies for ${skillId}...`);
    console.log(`[skills]   Working directory: ${skillDir}`);

    try {
      // On Windows, use shell: true so cmd.exe resolves npm.cmd correctly
      const isWin = process.platform === 'win32';
      const result = spawnSync('npm', ['install'], {
        cwd: skillDir,
        encoding: 'utf-8',
        stdio: 'pipe',
        timeout: 120000, // 2 minute timeout
        env,
        shell: isWin,
      });

      console.log(`[skills] npm install exit code: ${result.status}`);
      if (result.stdout) {
        console.log(`[skills] npm install stdout: ${result.stdout.substring(0, 500)}`);
      }
      if (result.stderr) {
        console.log(`[skills] npm install stderr: ${result.stderr.substring(0, 500)}`);
      }

      if (result.status !== 0) {
        const errorMsg = result.stderr || result.stdout || 'npm install failed';
        console.error(`[skills] Failed to install dependencies for ${skillId}:`, errorMsg);
        return { success: false, error: `Failed to install dependencies: ${errorMsg}` };
      }

      // Verify node_modules was created
      if (!fs.existsSync(nodeModulesPath)) {
        const errorMsg = 'npm install appeared to succeed but node_modules was not created';
        console.error(`[skills] ${errorMsg}`);
        return { success: false, error: errorMsg };
      }

      console.log(`[skills] Dependencies installed successfully for ${skillId}`);
      return { success: true };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.error(`[skills] Error installing dependencies for ${skillId}:`, errorMsg);
      return { success: false, error: `Failed to install dependencies: ${errorMsg}` };
    }
  }

  async testEmailConnectivity(
    skillId: string,
    config: Record<string, string>
  ): Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }> {
    try {
      const skillDir = this.resolveSkillDir(skillId);

      // Ensure dependencies are installed before running scripts
      const depsResult = this.ensureSkillDependencies(skillDir);
      if (!depsResult.success) {
        console.error('[email-connectivity] Dependency install failed:', depsResult.error);
        return { success: false, error: depsResult.error };
      }

      const imapScript = path.join(skillDir, 'scripts', 'imap.js');
      const smtpScript = path.join(skillDir, 'scripts', 'smtp.js');
      if (!fs.existsSync(imapScript) || !fs.existsSync(smtpScript)) {
        console.error('[email-connectivity] Scripts not found:', { imapScript, smtpScript });
        return { success: false, error: 'Email connectivity scripts not found' };
      }

      const safeConfig = buildSafeEmailConnectivityConfigForLog(config);
      console.log('[email-connectivity] Testing with config:', JSON.stringify(safeConfig, null, 2));

      const envOverrides = Object.fromEntries(
        Object.entries(config ?? {})
          .filter(([key]) => key.trim())
          .map(([key, value]) => [key, String(value ?? '')])
      );

      console.log('[email-connectivity] Running IMAP test (list-mailboxes)...');
      const imapResult = await this.runSkillScriptWithEnv(
        skillDir,
        imapScript,
        ['list-mailboxes'],
        envOverrides,
        20000
      );
      console.log('[email-connectivity] IMAP result:', JSON.stringify({
        success: imapResult.success,
        exitCode: imapResult.exitCode,
        timedOut: imapResult.timedOut,
        durationMs: imapResult.durationMs,
        stdout: imapResult.stdout?.slice(0, 500),
        stderr: imapResult.stderr?.slice(0, 500),
        error: imapResult.error,
        spawnErrorCode: imapResult.spawnErrorCode,
      }, null, 2));

      console.log('[email-connectivity] Running SMTP test (verify)...');
      const smtpResult = await this.runSkillScriptWithEnv(
        skillDir,
        smtpScript,
        ['verify'],
        envOverrides,
        20000
      );
      console.log('[email-connectivity] SMTP result:', JSON.stringify({
        success: smtpResult.success,
        exitCode: smtpResult.exitCode,
        timedOut: smtpResult.timedOut,
        durationMs: smtpResult.durationMs,
        stdout: smtpResult.stdout?.slice(0, 500),
        stderr: smtpResult.stderr?.slice(0, 500),
        error: smtpResult.error,
        spawnErrorCode: smtpResult.spawnErrorCode,
      }, null, 2));

      const checks: EmailConnectivityCheck[] = [
        this.buildEmailConnectivityCheck('imap_connection', imapResult),
        this.buildEmailConnectivityCheck('smtp_connection', smtpResult),
      ];
      const verdict: EmailConnectivityVerdict = checks.every(check => check.level === 'pass') ? 'pass' : 'fail';

      console.log('[email-connectivity] Final verdict:', verdict, 'checks:', JSON.stringify(checks, null, 2));

      return {
        success: true,
        result: {
          testedAt: Date.now(),
          verdict,
          checks,
        },
      };
    } catch (error) {
      console.error('[email-connectivity] Unexpected error:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to test email connectivity',
      };
    }
  }

  private resolveSkillDir(skillId: string): string {
    const skills = this.listSkills();
    const skill = skills.find(s => s.id === skillId);
    if (!skill) {
      throw new Error('Skill not found');
    }
    return path.dirname(skill.skillPath);
  }

  private getScriptRuntimeCandidates(env: NodeJS.ProcessEnv): SkillScriptRuntimeCandidate[] {
    return getSkillScriptRuntimeCandidates(env);
  }

  private async runSkillScriptWithEnv(
    skillDir: string,
    scriptPath: string,
    scriptArgs: string[],
    envOverrides: Record<string, string>,
    timeoutMs: number
  ): Promise<SkillScriptRunResult> {
    let lastResult: SkillScriptRunResult | null = null;

    // Build base environment with user's shell PATH and managed email config paths
    const baseEnv = buildSkillEnv();
    baseEnv.EMAIL_ACCOUNTS_PATH = this.getEmailAccountsFilePath();
    baseEnv.EMAIL_ENV_PATH = this.getEmailEnvFilePath();

    for (const runtime of this.getScriptRuntimeCandidates(baseEnv as NodeJS.ProcessEnv)) {
      const env: NodeJS.ProcessEnv = {
        ...baseEnv,
        ...runtime.extraEnv,
        ...envOverrides,
      };
      const result = await runScriptWithTimeout({
        command: runtime.command,
        args: [...runtime.args, scriptPath, ...scriptArgs],
        cwd: skillDir,
        env,
        timeoutMs,
      });
      lastResult = result;

      if (result.spawnErrorCode === 'ENOENT') {
        continue;
      }
      return result;
    }

    return lastResult ?? {
      success: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      durationMs: 0,
      timedOut: false,
      error: 'Failed to run skill script',
    };
  }

  private parseScriptMessage(stdout: string): string | null {
    if (!stdout) {
      return null;
    }
    try {
      const parsed = JSON.parse(stdout);
      if (parsed && typeof parsed === 'object' && typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim();
      }
      return null;
    } catch {
      return null;
    }
  }

  private getLastOutputLine(text: string): string {
    return text
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .slice(-1)[0] || '';
  }

  private buildEmailConnectivityCheck(
    code: EmailConnectivityCheckCode,
    result: SkillScriptRunResult
  ): EmailConnectivityCheck {
    const label = code === 'imap_connection' ? 'IMAP' : 'SMTP';

    if (result.success) {
      const parsedMessage = this.parseScriptMessage(result.stdout);
      return {
        code,
        level: 'pass',
        message: parsedMessage || `${label} connection successful`,
        durationMs: result.durationMs,
      };
    }

    const message = result.timedOut
      ? `${label} connectivity check timed out`
      : result.error
        || this.getLastOutputLine(result.stderr)
        || `${label} connection failed`;

    return {
      code,
      level: 'fail',
      message,
      durationMs: result.durationMs,
    };
  }

  private normalizeGitSource(source: string): NormalizedGitSource | null {
    const githubTreeOrBlob = parseGithubTreeOrBlobUrl(source);
    if (githubTreeOrBlob) {
      return githubTreeOrBlob;
    }

    if (/^[\w.-]+\/[\w.-]+$/.test(source)) {
      return {
        repoUrl: `https://github.com/${source}.git`,
      };
    }
    if (source.startsWith('http://') || source.startsWith('https://') || source.startsWith('git@')) {
      return {
        repoUrl: source,
      };
    }
    if (source.endsWith('.git')) {
      return {
        repoUrl: source,
      };
    }
    return null;
  }
}

export const __skillManagerTestUtils = {
  parseFrontmatter,
  resolveSkillLoadIssue,
  isTruthy,
  extractDescription,
  parseClawhubUrl,
  isWindowsDeletePermissionError,
  getSkillScriptRuntimeCandidates,
  SkillTempDirPrefix,
  resolveInstallFolderName,
  resolveInstallTarget,
  deriveNpmPackageBaseName,
  deriveZipUrlBaseName,
};
