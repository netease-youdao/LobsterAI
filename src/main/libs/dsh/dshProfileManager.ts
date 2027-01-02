// Pure helpers for preparing LobsterAI's App-Owned DSH Profile and built-in
// `dsh` CLI shim. Keeps user-installed DSH bundles and `cordis.patch.yml`
// intact across LobsterAI upgrades (no Electron imports; fully unit-testable).

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import {
  DSH_BASE_BUNDLE_NAME,
  DSH_CHANNELS_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DSH_PROFILE_NAME,
  DSH_WEB_APP_BUNDLE_NAME,
} from '../../../shared/dshEngine/hostConstants';
import {
  buildDshLauncherSource,
  buildDshPackageManager,
  DSH_LAUNCHER_DIR_NAME,
  DSH_LAUNCHER_FILENAME,
  DSH_NODE_EXEC_ARGV,
  DSH_PNPM_PACKAGE_RELPATH,
  DSH_RUNTIME_ENTRY_RELPATH,
  parseDshPnpmBinRelPath,
} from '../dshRuntime';
import { removeTreeNoFollowSync } from '../removeTreeNoFollow';
import { assertProfileDirectory, ProfileFile, profileFileStat, withProfileWriterLocks, writeProfileFile } from './dshProfileFiles';

/** Tools the host supplies for bundled pnpm lifecycle scripts and Git-sourced plugins. */
export interface DshNodeToolchain {
  electronPath?: string;
  /** Directory with node/npm/npx shims, or null when unavailable. */
  nodeShimDir?: string | null;
  /** Bundled npm bin directory the Windows npm/npx shims resolve through. */
  npmBinDir?: string | null;
  /** Bundled Git cmd directory for Git-sourced plugins on Windows. */
  gitBinDir?: string | null;
}

export interface PrepareDshLaunchEntryOptions {
  runtimeDir: string;
  dshHomeDir: string;
  electronPath: string;
  toolchain?: DshNodeToolchain | null;
  baseEnv?: NodeJS.ProcessEnv;
}

export interface PreparedDshLaunchEntry {
  entryPath: string;
  usesBundledPnpm: boolean;
  pnpmEntry: string | null;
}

const ISOLATED_DSH_STRIPPED_ENV_PATTERNS: readonly RegExp[] = [
  /^dsh_/i,
  /^deepseek_(?:api_key|base_url|search_base_url)$/i,
  /^pnpm_home$/i,
  /^(?:npm|pnpm)_config_(?:store_dir|cache|cache_dir|userconfig|globalconfig)$/i,
];

/**
 * Returns true if an inherited environment variable could leak state, credentials,
 * or package-manager configuration from a co-installed official `dsh` or global pnpm.
 */
export function shouldStripDshInheritedEnvKey(key: string): boolean {
  return ISOLATED_DSH_STRIPPED_ENV_PATTERNS.some((pattern) => pattern.test(key));
}

/**
 * Build the base isolated environment shared by LobsterAI's embedded DSH host
 * process and `dsh plugin` child commands.
 */
export function buildIsolatedDshBaseEnv(params: {
  baseEnv?: NodeJS.ProcessEnv;
  dshHomeDir: string;
  skipElectronRunAsNode?: boolean;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(params.baseEnv ?? process.env)) {
    if (shouldStripDshInheritedEnvKey(key)) continue;
    env[key] = value;
  }

  const pnpmStoreDir = path.join(params.dshHomeDir, 'cache', 'pnpm-store');
  const pnpmCacheDir = path.join(params.dshHomeDir, 'cache', 'pnpm-cache');
  const npmCacheDir = path.join(params.dshHomeDir, 'cache', 'npm-cache');

  env.DSH_HOME = params.dshHomeDir;
  env.DSH_AGENTS_HOME = path.join(params.dshHomeDir, 'agents-home');
  env.DSH_TELEMETRY_DISABLED = '1';
  env.pnpm_config_store_dir = pnpmStoreDir;
  env.pnpm_config_cache_dir = pnpmCacheDir;
  env.npm_config_store_dir = pnpmStoreDir;
  env.npm_config_cache = npmCacheDir;

  if (!params.skipElectronRunAsNode) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

function resolveAsarUnpackedPath(targetPath: string): string | null {
  const pattern = /([\\/])app\.asar(?=[\\/]|$)/u;
  if (!pattern.test(targetPath)) return null;
  return targetPath.replace(pattern, '$1app.asar.unpacked');
}

/**
 * Locate the bundled pnpm entry script inside `<runtimeDir>/package-manager/pnpm`.
 * When `<runtimeDir>` lives inside `app.asar`, prefers the sibling
 * `app.asar.unpacked` copy on real disk so pnpm's native addons and helper
 * executables run outside the virtual archive.
 * Returns null if the runtime was built without a bundled pnpm package.
 */
export function resolveBundledPnpmEntry(runtimeDir: string): string | null {
  let resolvedRuntimeDir = runtimeDir;
  try {
    resolvedRuntimeDir = fs.realpathSync(runtimeDir);
  } catch {
    // Keep original path when runtimeDir does not exist yet.
  }

  const candidateRoots: string[] = [];
  const unpackedRuntimeDir = resolveAsarUnpackedPath(resolvedRuntimeDir);
  if (unpackedRuntimeDir) {
    candidateRoots.push(unpackedRuntimeDir);
  }
  candidateRoots.push(resolvedRuntimeDir);

  for (const root of candidateRoots) {
    const packageRoot = path.join(root, ...DSH_PNPM_PACKAGE_RELPATH.split('/'));
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8');
    } catch {
      continue;
    }
    const binRelPath = parseDshPnpmBinRelPath(raw);
    if (!binRelPath) {
      console.warn(`[DSH] Bundled pnpm at ${packageRoot} declares no usable bin entry`);
      continue;
    }
    const entry = path.join(packageRoot, ...binRelPath.split('/'));
    if (fs.existsSync(entry)) {
      return entry;
    }
  }
  return null;
}

/**
 * Generate `<dshHomeDir>/dsh-launcher/launch.mjs` that imports `runCli` from
 * `<runtimeDir>/lib/bin.js` and wires the runtime's bundled pnpm via
 * `runCli({ packageManager })`. Falls back to the direct `lib/bin.js` entry
 * only when the runtime does not bundle pnpm or writing the launcher fails.
 */
export function prepareDshLaunchEntry(options: PrepareDshLaunchEntryOptions): PreparedDshLaunchEntry {
  const runtimeEntryPath = path.join(options.runtimeDir, ...DSH_RUNTIME_ENTRY_RELPATH.split('/'));
  const pnpmEntry = resolveBundledPnpmEntry(options.runtimeDir);
  if (!pnpmEntry) {
    return {
      entryPath: runtimeEntryPath,
      usesBundledPnpm: false,
      pnpmEntry: null,
    };
  }

  const canonicalEntryPath =
    process.platform === 'win32'
      ? safeRealpathNative(runtimeEntryPath)
      : path.resolve(runtimeEntryPath);
  const canonicalPnpmEntry =
    process.platform === 'win32'
      ? safeRealpathNative(pnpmEntry)
      : path.resolve(pnpmEntry);

  const packageManager = buildDshPackageManager({
    electronPath: options.toolchain?.electronPath ?? options.electronPath,
    pnpmEntry: canonicalPnpmEntry,
    nodeShimDir: options.toolchain?.nodeShimDir ?? null,
    npmBinDir: options.toolchain?.npmBinDir ?? null,
    gitBinDir: options.toolchain?.gitBinDir ?? null,
    baseEnv: options.baseEnv ?? process.env,
    delimiter: path.delimiter,
  });

  const launcherDir = path.join(options.dshHomeDir, DSH_LAUNCHER_DIR_NAME);
  const launcherPath = path.join(launcherDir, DSH_LAUNCHER_FILENAME);
  try {
    fs.mkdirSync(launcherDir, { recursive: true, mode: 0o700 });
    writeProfileFile(
      launcherPath,
      buildDshLauncherSource(pathToFileURL(canonicalEntryPath).href, packageManager),
    );
    return {
      entryPath: launcherPath,
      usesBundledPnpm: true,
      pnpmEntry: canonicalPnpmEntry,
    };
  } catch (error) {
    console.error('[DSH] Could not write bundled-pnpm launcher; falling back to direct runtime entry', error);
    return {
      entryPath: runtimeEntryPath,
      usesBundledPnpm: false,
      pnpmEntry: null,
    };
  }
}

export function resolveLobsterDshProfileDir(dshHomeDir: string): string {
  return path.join(dshHomeDir, 'profiles', DSH_PROFILE_NAME);
}

export interface DshProfileManifest {
  name: string;
  private: boolean;
  type?: string;
  dependencies?: Record<string, string>;
  dsh?: {
    profile?: {
      bundles?: string[];
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface EnsureAppOwnedProfileOptions {
  /** Directory of LobsterAI's App-Owned Profile (e.g. `<userData>/dsh-profile`). */
  profileDir: string;
  /** Absolute path to the bundled `@lobsterai/dsh-bundle` directory. */
  hostBundleDir: string;
  /** Optional absolute path to `@lobsterai/dsh-channels` when enabled. */
  channelsBundleDir?: string | null;
}

export interface EnsureAppOwnedProfileResult {
  manifestPath: string;
  patchPath: string;
  bundles: string[];
  preservedUserBundles: string[];
}

export interface EnsureDshLauncherOptions {
  dshHomeDir: string;
  runtimeDir: string;
  executablePath: string;
  toolchain?: DshNodeToolchain | null;
  baseEnv?: NodeJS.ProcessEnv;
  delimiter?: string;
  platform?: NodeJS.Platform;
}

export interface WriteDshCliShimOptions {
  binDir: string;
  electronPath: string;
  /** Prepared launcher or runtime entry path. Optional when `runtimeDir` or `launcherPath` is provided. */
  runtimeEntryPath?: string;
  /** Explicit pre-generated launcher path. */
  launcherPath?: string | null;
  /** When provided, generates `<dshHomeDir>/dsh-launcher/launch.mjs` for bundled pnpm. */
  runtimeDir?: string | null;
  toolchain?: DshNodeToolchain | null;
  baseEnv?: NodeJS.ProcessEnv;
  profileDir: string;
  dshHomeDir: string;
  platform?: NodeJS.Platform;
}

/**
 * Returns isolated pnpm/npm store and cache environment variables pinned under
 * `<dshHomeDir>/cache/`. pnpm 11 reads `pnpm_config_*` (ignoring `npm_config_*`),
 * while older tools read `npm_config_*`, so both families are populated.
 */
export function buildIsolatedPnpmCacheEnv(
  dshHomeDir: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const pnpmStoreDir = pathImpl.join(dshHomeDir, 'cache', 'pnpm-store');
  const pnpmCacheDir = pathImpl.join(dshHomeDir, 'cache', 'pnpm-cache');
  const npmCacheDir = pathImpl.join(dshHomeDir, 'cache', 'npm-cache');
  return {
    pnpm_config_store_dir: pnpmStoreDir,
    pnpm_config_cache_dir: pnpmCacheDir,
    npm_config_store_dir: pnpmStoreDir,
    npm_config_cache: npmCacheDir,
  };
}

export function resolveDshLauncherPath(dshHomeDir: string): string {
  return path.join(dshHomeDir, DSH_LAUNCHER_DIR_NAME, DSH_LAUNCHER_FILENAME);
}

/**
 * Writes `<dshHomeDir>/dsh-launcher/launch.mjs` wiring DSH's `runCli` with the
 * runtime's bundled pnpm so plugin operations succeed with no global `pnpm` on
 * `PATH`. Falls back to `<runtimeDir>/lib/bin.js` if pnpm is not bundled.
 */
export function ensureDshLauncher(options: EnsureDshLauncherOptions): string {
  let resolvedRuntimeDir = options.runtimeDir;
  try {
    resolvedRuntimeDir = fs.realpathSync(options.runtimeDir);
  } catch {
    // Fall back to provided path.
  }
  const runtimeEntryPath = path.join(resolvedRuntimeDir, ...DSH_RUNTIME_ENTRY_RELPATH.split('/'));
  const pnpmEntry = resolveBundledPnpmEntry(resolvedRuntimeDir);
  if (!pnpmEntry) {
    return runtimeEntryPath;
  }

  const packageManager = buildDshPackageManager({
    electronPath: options.toolchain?.electronPath ?? options.executablePath,
    pnpmEntry,
    nodeShimDir: options.toolchain?.nodeShimDir ?? null,
    npmBinDir: options.toolchain?.npmBinDir ?? null,
    gitBinDir: options.toolchain?.gitBinDir ?? null,
    baseEnv: options.baseEnv ?? process.env,
    delimiter: options.delimiter ?? path.delimiter,
  });
  Object.assign(packageManager.env, buildIsolatedPnpmCacheEnv(options.dshHomeDir, options.platform));

  const launcherPath = resolveDshLauncherPath(options.dshHomeDir);
  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  writeProfileFile(
    launcherPath,
    buildDshLauncherSource(pathToFileURL(runtimeEntryPath).href, packageManager),
  );
  return launcherPath;
}

const PROFILE_PNPM_WORKSPACE = [
  'packages:',
  '  - .',
  '',
  'nodeLinker: hoisted',
  'autoInstallPeers: false',
  '',
].join('\n');

const CORE_MANAGED_BUNDLES = [
  DSH_BASE_BUNDLE_NAME,
  DSH_WEB_APP_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
] as const;

const ALL_MANAGED_BUNDLE_NAMES = new Set<string>([
  ...CORE_MANAGED_BUNDLES,
  DSH_CHANNELS_BUNDLE_NAME,
]);

function fromFileSpecifier(specifier: string): string | null {
  if (!specifier.startsWith('file:')) return null;
  if (specifier.startsWith('file://')) {
    try {
      return fileURLToPath(specifier);
    } catch {
      return null;
    }
  }
  const raw = specifier.slice('file:'.length).trim();
  return raw.length > 0 ? raw : null;
}

/**
 * Pure merge of LobsterAI's required bundle stack with any existing profile
 * manifest. Always keeps core bundles first in deterministic order while
 * preserving every user-installed third-party or official optional bundle and
 * its dependency specifier across app upgrades.
 *
 * Also prunes any legacy app-seeded `file:` plugin entry (recorded in
 * `dsh.seededPlugins`) whose target directory no longer exists on disk so DSH
 * never fails to resolve a dangling local plugin link.
 */
export function mergeAppOwnedProfileManifest(
  existing: Record<string, unknown> | null,
  options: {
    hostBundleDir: string;
    channelsBundleDir?: string | null;
    isSeededFileTargetMissing?: (localPath: string) => boolean;
  }
): {
  manifest: DshProfileManifest;
  bundles: string[];
  preservedUserBundles: string[];
  prunedSeededPlugins: string[];
} {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const existingDsh = isRecord(base.dsh) ? base.dsh : {};
  const existingProfile = isRecord(existingDsh.profile) ? existingDsh.profile : {};
  const existingBundles = Array.isArray(existingProfile.bundles)
    ? existingProfile.bundles.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const existingSeeded = Array.isArray(existingDsh.seededPlugins)
    ? existingDsh.seededPlugins.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const seededSet = new Set<string>(existingSeeded);

  const existingDeps = isRecord(base.dependencies)
    ? Object.fromEntries(
      Object.entries(base.dependencies).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
    : {};

  const dependencies: Record<string, string> = {
    ...existingDeps,
    [DSH_HOST_BUNDLE_NAME]: toFileSpecifier(options.hostBundleDir),
  };
  if (options.channelsBundleDir) {
    dependencies[DSH_CHANNELS_BUNDLE_NAME] = toFileSpecifier(options.channelsBundleDir);
  } else {
    delete dependencies[DSH_CHANNELS_BUNDLE_NAME];
  }

  const prunedSet = new Set<string>();
  const prunedSeededPlugins: string[] = [];
  if (options.isSeededFileTargetMissing && seededSet.size > 0) {
    for (const pluginName of [...seededSet]) {
      if (ALL_MANAGED_BUNDLE_NAMES.has(pluginName)) continue;
      const spec = dependencies[pluginName];
      const localPath = typeof spec === 'string' ? fromFileSpecifier(spec) : null;
      if (localPath && options.isSeededFileTargetMissing(localPath)) {
        prunedSet.add(pluginName);
        prunedSeededPlugins.push(pluginName);
        delete dependencies[pluginName];
        seededSet.delete(pluginName);
      }
    }
  }

  const preservedUserBundles: string[] = [];
  const seen = new Set<string>();
  for (const name of existingBundles) {
    if (ALL_MANAGED_BUNDLE_NAMES.has(name) || prunedSet.has(name) || seen.has(name)) continue;
    seen.add(name);
    preservedUserBundles.push(name);
  }

  const managedBundles: string[] = [...CORE_MANAGED_BUNDLES];
  if (options.channelsBundleDir) {
    managedBundles.push(DSH_CHANNELS_BUNDLE_NAME);
  }
  const bundles = [...managedBundles, ...preservedUserBundles];

  const nextDsh: NonNullable<DshProfileManifest['dsh']> = {
    ...existingDsh,
    profile: {
      ...existingProfile,
      bundles,
    },
  };
  if (seededSet.size > 0) {
    nextDsh.seededPlugins = [...seededSet];
  } else {
    delete nextDsh.seededPlugins;
  }

  const manifest: DshProfileManifest = {
    ...base,
    name: typeof base.name === 'string' && base.name.trim() ? base.name : 'lobsterai-dsh-profile',
    private: true,
    type: 'module',
    dependencies,
    dsh: nextDsh,
  };

  return { manifest, bundles, preservedUserBundles, prunedSeededPlugins };
}

/**
 * Ensure the app-owned manifest and links. Recovery runs with the Host stopped,
 * so callers refreshing links on a live profile must never replace broken JSON.
 * DSH treats an absent user patch as an empty list, including on first edit.
 */
export function ensureAppOwnedProfile(options: EnsureAppOwnedProfileOptions): EnsureAppOwnedProfileResult {
  const { profileDir } = options;
  // DSH registers linked roots using native realpath, then matches ESM importers
  // by exact prefix. Persist that same spelling in both file: specs and links.
  // Leave missing targets to checkBundle so an unavailable IM copy can still be detached.
  const hostBundleDir = safeRealpathNative(options.hostBundleDir);
  const channelsBundleDir = options.channelsBundleDir ? safeRealpathNative(options.channelsBundleDir) : null;
  assertProfileDirectory(path.dirname(profileDir));
  assertProfileDirectory(profileDir);
  assertProfileDirectory(path.join(profileDir, 'node_modules'));
  assertProfileDirectory(path.join(profileDir, 'node_modules', '@lobsterai'));
  // DSH writes this generated loader root on every boot.
  profileFileStat(path.join(profileDir, ProfileFile.Root));
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });

  const manifestPath = path.join(profileDir, ProfileFile.Manifest);
  let existing: Record<string, unknown> | null = null;
  const original = profileFileStat(manifestPath);
  const existingText = original ? fs.readFileSync(manifestPath, 'utf8') : null;
  if (existingText !== null) {
    const parsed: unknown = JSON.parse(existingText);
    if (!isRecord(parsed)) throw new Error('Expected a DSH profile manifest object');
    existing = parsed;
  }

  const { manifest, bundles, preservedUserBundles, prunedSeededPlugins } = mergeAppOwnedProfileManifest(existing, {
    hostBundleDir,
    channelsBundleDir,
    isSeededFileTargetMissing: (localPath) => !fs.existsSync(localPath),
  });

  const nextManifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  if (existingText !== nextManifestText) {
    withProfileWriterLocks([manifestPath], () => writeProfileFile(manifestPath, nextManifestText, original ?? null));
  }

  const patchPath = path.join(profileDir, ProfileFile.Patch);

  // Matches dsh-app-boot's `initProfile`: pnpm >= 10 reads `nodeLinker` and
  // `autoInstallPeers` from `pnpm-workspace.yaml` (not `.npmrc`). Without
  // `autoInstallPeers: false`, `pnpm add` tries to fetch `@deepseek-ai/*`
  // runtime peers from the public npm registry and fails with 404. Never
  // overwrite an existing file so user `allowBuilds` approvals survive upgrades.
  const pnpmWorkspacePath = path.join(profileDir, ProfileFile.Workspace);
  if (!fs.existsSync(pnpmWorkspacePath)) {
    writeProfileFile(pnpmWorkspacePath, PROFILE_PNPM_WORKSPACE, null);
  }

  // Link LobsterAI-managed local bundles into `<profileDir>/node_modules/` so
  // `dsh-app-boot` resolves them immediately without invoking pnpm or network.
  ensureScopedBundleLink(profileDir, DSH_HOST_BUNDLE_NAME, hostBundleDir);
  ensureScopedBundleLink(profileDir, DSH_CHANNELS_BUNDLE_NAME, channelsBundleDir);

  for (const prunedName of prunedSeededPlugins) {
    removeTreeNoFollowSync(resolveNodeModulesTarget(profileDir, prunedName));
  }

  return { manifestPath, patchPath, bundles, preservedUserBundles };
}

/** DSH also creates cordis.yml (the empty loader root) on first boot.
 * Keep any profile containing a user patch, a new module or other data. */
export function isDisposableBaseProfile(dir: string): boolean {
  const generated = new Set<string>([ProfileFile.Manifest, ProfileFile.Workspace, ProfileFile.Root, 'node_modules']);
  if (fs.readdirSync(dir).some(name => !generated.has(name))) return false;
  const modules = path.join(dir, 'node_modules');
  const scope = path.join(modules, '@lobsterai');
  assertProfileDirectory(modules);
  assertProfileDirectory(scope);
  if (fs.existsSync(modules) && fs.readdirSync(modules).some(name => name !== path.basename(scope))) return false;
  return !fs.existsSync(scope) || fs.readdirSync(scope).every(name =>
    ALL_MANAGED_BUNDLE_NAMES.has('@lobsterai/' + name) && fs.lstatSync(path.join(scope, name)).isSymbolicLink());
}

/**
 * Generates a lightweight `dsh` CLI shim under `<dshHomeDir>/bin/` so power
 * users and community tutorials can invoke `dsh plugin add ...`, `dsh --dump-config`,
 * `dsh headless`, or `dsh acp` directly against LobsterAI's isolated runtime
 * and bundled pnpm launcher without inheriting official `dsh` environment state.
 */
export function writeDshCliShim(options: WriteDshCliShimOptions): string {
  const platform = options.platform ?? process.platform;
  const launchEntryPath =
    options.launcherPath
    || (options.runtimeDir
      ? prepareDshLaunchEntry({
          runtimeDir: options.runtimeDir,
          dshHomeDir: options.dshHomeDir,
          electronPath: options.electronPath,
          toolchain: options.toolchain,
          baseEnv: options.baseEnv,
        }).entryPath
      : options.runtimeEntryPath);
  if (!launchEntryPath) {
    throw new Error('writeDshCliShim requires launcherPath, runtimeEntryPath, or runtimeDir');
  }

  fs.mkdirSync(options.binDir, { recursive: true });
  const execFlags = DSH_NODE_EXEC_ARGV.join(' ');
  const pathImpl = platform === 'win32' ? path.win32 : path.posix;
  const agentsHomeDir = pathImpl.join(options.dshHomeDir, 'agents-home');
  const cacheEnv = buildIsolatedPnpmCacheEnv(options.dshHomeDir, platform);

  if (platform === 'win32') {
    const shimPath = path.join(options.binDir, 'dsh.cmd');
    const launchCmd = `"${options.electronPath}" ${execFlags} "${launchEntryPath}"`;
    const content = [
      '@echo off',
      'setlocal EnableExtensions',
      'for /f "delims==" %%V in (\'set DSH_ 2^>nul\') do set "%%V="',
      'set "DEEPSEEK_API_KEY="',
      'set "DEEPSEEK_BASE_URL="',
      'set "DEEPSEEK_SEARCH_BASE_URL="',
      'set "PNPM_HOME="',
      'set "pnpm_config_store_dir="',
      'set "pnpm_config_cache_dir="',
      'set "pnpm_config_userconfig="',
      'set "pnpm_config_globalconfig="',
      'set "npm_config_userconfig="',
      'set "npm_config_globalconfig="',
      'set "npm_config_store_dir="',
      'set "npm_config_cache="',
      'set ELECTRON_RUN_AS_NODE=1',
      `set "DSH_HOME=${options.dshHomeDir}"`,
      `set "DSH_AGENTS_HOME=${agentsHomeDir}"`,
      'set "DSH_TELEMETRY_DISABLED=1"',
      `set "pnpm_config_store_dir=${cacheEnv.pnpm_config_store_dir}"`,
      `set "pnpm_config_cache_dir=${cacheEnv.pnpm_config_cache_dir}"`,
      `set "npm_config_store_dir=${cacheEnv.npm_config_store_dir}"`,
      `set "npm_config_cache=${cacheEnv.npm_config_cache}"`,
      `set "LOBSTERAI_DSH_PROFILE_DIR=${options.profileDir}"`,
      'set "_DSH_HAS_PROFILE=0"',
      'set "_DSH_IS_HELP=0"',
      'call :scan_args %*',
      'if "%~1"=="" goto :run_default_profile',
      'if /i "%~1"=="plugin" goto :handle_plugin',
      'if "%_DSH_HAS_PROFILE%"=="1" goto :run_passthrough',
      'if "%~1"=="-V" goto :run_passthrough',
      'if "%~1"=="--version" goto :run_passthrough',
      'if "%~1"=="-h" goto :run_passthrough',
      'if "%~1"=="--help" goto :run_passthrough',
      'set "_DSH_FIRST=%~1"',
      'if "%_DSH_FIRST:~0,1%"=="-" goto :run_default_profile',
      'goto :run_passthrough',
      '',
      ':handle_plugin',
      'if "%_DSH_HAS_PROFILE%"=="1" goto :run_passthrough',
      'if "%_DSH_IS_HELP%"=="1" goto :run_passthrough',
      'shift',
      'set "_DSH_REST="',
      ':collect_rest',
      'if "%~1"=="" goto :run_plugin_default',
      'set "_DSH_REST=%_DSH_REST% %1"',
      'shift',
      'goto :collect_rest',
      '',
      ':run_plugin_default',
      `${launchCmd} plugin --profile ${DSH_PROFILE_NAME}%_DSH_REST%`,
      'exit /b %ERRORLEVEL%',
      '',
      ':run_default_profile',
      `${launchCmd} --profile ${DSH_PROFILE_NAME} %*`,
      'exit /b %ERRORLEVEL%',
      '',
      ':run_passthrough',
      `${launchCmd} %*`,
      'exit /b %ERRORLEVEL%',
      '',
      ':scan_args',
      'if "%~1"=="" goto :eof',
      'if /i "%~1"=="--profile" set "_DSH_HAS_PROFILE=1"',
      'set "_DSH_ARG=%~1"',
      'if /i "%_DSH_ARG:~0,10%"=="--profile=" set "_DSH_HAS_PROFILE=1"',
      'if "%~1"=="-h" set "_DSH_IS_HELP=1"',
      'if "%~1"=="--help" set "_DSH_IS_HELP=1"',
      'shift',
      'goto :scan_args',
      '',
    ].join('\r\n');
    writeProfileFile(shimPath, content);
    return shimPath;
  }

  const shimPath = path.join(options.binDir, 'dsh');
  const launchCmdPosix = `${shellQuotePosix(options.electronPath)} ${execFlags} ${shellQuotePosix(launchEntryPath)}`;
  const profileNamePosix = shellQuotePosix(DSH_PROFILE_NAME);
  const content = [
    '#!/bin/sh',
    'set -e',
    '_dsh_old_ifs="$IFS"',
    'IFS="',
    '"',
    'set -f',
    'for _dsh_line in $(export -p 2>/dev/null || true); do',
    '  _dsh_entry="${_dsh_line#export }"',
    '  _dsh_entry="${_dsh_entry#-x }"',
    '  case "$_dsh_entry" in',
    '    [Dd][Ss][Hh]_*=*)',
    '      _dsh_var="${_dsh_entry%%=*}"',
    '      unset "$_dsh_var" 2>/dev/null || true',
    '      ;;',
    '  esac',
    'done',
    'set +f',
    'IFS="$_dsh_old_ifs"',
    'unset _dsh_old_ifs _dsh_line _dsh_entry _dsh_var DEEPSEEK_API_KEY DEEPSEEK_BASE_URL DEEPSEEK_SEARCH_BASE_URL PNPM_HOME pnpm_config_store_dir pnpm_config_cache_dir pnpm_config_userconfig pnpm_config_globalconfig PNPM_CONFIG_STORE_DIR PNPM_CONFIG_CACHE_DIR PNPM_CONFIG_USERCONFIG PNPM_CONFIG_GLOBALCONFIG npm_config_userconfig npm_config_globalconfig NPM_CONFIG_USERCONFIG NPM_CONFIG_GLOBALCONFIG NPM_CONFIG_STORE_DIR NPM_CONFIG_CACHE',
    'export ELECTRON_RUN_AS_NODE=1',
    `export DSH_HOME=${shellQuotePosix(options.dshHomeDir)}`,
    `export DSH_AGENTS_HOME=${shellQuotePosix(agentsHomeDir)}`,
    'export DSH_TELEMETRY_DISABLED=1',
    `export pnpm_config_store_dir=${shellQuotePosix(cacheEnv.pnpm_config_store_dir)}`,
    `export pnpm_config_cache_dir=${shellQuotePosix(cacheEnv.pnpm_config_cache_dir)}`,
    `export npm_config_store_dir=${shellQuotePosix(cacheEnv.npm_config_store_dir)}`,
    `export npm_config_cache=${shellQuotePosix(cacheEnv.npm_config_cache)}`,
    `export LOBSTERAI_DSH_PROFILE_DIR=${shellQuotePosix(options.profileDir)}`,
    '_dsh_has_profile=0',
    'for _dsh_arg in "$@"; do',
    '  case "$_dsh_arg" in',
    '    --profile|--profile=*)',
    '      _dsh_has_profile=1',
    '      break',
    '      ;;',
    '  esac',
    'done',
    'if [ "$#" -eq 0 ]; then',
    `  exec ${launchCmdPosix} --profile ${profileNamePosix}`,
    'elif [ "$1" = "plugin" ]; then',
    '  if [ "$_dsh_has_profile" -eq 1 ]; then',
    `    exec ${launchCmdPosix} "$@"`,
    '  fi',
    '  _dsh_is_help=0',
    '  for _dsh_arg in "$@"; do',
    '    case "$_dsh_arg" in',
    '      -h|--help)',
    '        _dsh_is_help=1',
    '        break',
    '        ;;',
    '    esac',
    '  done',
    '  if [ "$_dsh_is_help" -eq 1 ]; then',
    `    exec ${launchCmdPosix} "$@"`,
    '  fi',
    '  shift',
    `  exec ${launchCmdPosix} plugin --profile ${profileNamePosix} "$@"`,
    'elif [ "$_dsh_has_profile" -eq 1 ]; then',
    `  exec ${launchCmdPosix} "$@"`,
    'else',
    '  case "$1" in',
    '    -V|--version|-h|--help)',
    `      exec ${launchCmdPosix} "$@"`,
    '      ;;',
    '    -*)',
    `      exec ${launchCmdPosix} --profile ${profileNamePosix} "$@"`,
    '      ;;',
    '    *)',
    `      exec ${launchCmdPosix} "$@"`,
    '      ;;',
    '  esac',
    'fi',
    '',
  ].join('\n');
  writeProfileFile(shimPath, content);
  try {
    fs.chmodSync(shimPath, 0o755);
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
  return shimPath;
}

function toFileSpecifier(dirPath: string): string {
  const resolved = path.resolve(dirPath).replace(/\\/g, '/');
  return `file:${resolved}`;
}

function resolveNodeModulesTarget(profileDir: string, packageName: string): string {
  return path.join(profileDir, 'node_modules', ...packageName.split('/'));
}

function ensureScopedBundleLink(profileDir: string, packageName: string, targetDir?: string | null): void {
  const linkPath = resolveNodeModulesTarget(profileDir, packageName);
  if (!targetDir) {
    removeTreeNoFollowSync(linkPath);
    return;
  }
  const existing = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    const currentTarget = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
    // path.relative ignores case on Windows and would keep an old mis-cased junction.
    if (currentTarget === targetDir) return;
  }
  if (existing) removeTreeNoFollowSync(linkPath);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function shellQuotePosix(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function safeRealpathNative(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}
